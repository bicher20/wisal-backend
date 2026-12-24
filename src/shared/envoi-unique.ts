import type { Request, RequestHandler, Response } from 'express';
import { and, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db as racine, type Db } from '../db/client.js';
import { idempotencyKeys } from '../db/schema.js';
import { contexte, type Courante, type Suite } from './envoi-contexte.js';
import { AppError } from './utils/AppError.js';
import { hashToken } from './utils/crypto.js';
import { logger } from './utils/logger.js';

/**
 * Clé d'envoi (en-tête `Idempotency-Key`, pratique de Stripe ; décision du 24/12/2026). L'écran crée une clé par geste et la garde
 * pour ses nouveaux essais. Même compte, même route, même clé :
 *  - même contenu : la première réponse, sans rien refaire (en-tête `Idempotent-Replayed: true`) ;
 *  - autre contenu : 422 ; premier envoi encore en cours : 409.
 * La clé et l'effet sont dans UNE transaction : un arrêt laisse les deux, ou aucun. Un refus (4xx, 5xx) ne garde pas la clé.
 * Reste après la validation : la mise en file. Un e-mail dont le contenu est au journal est repris (emails.reprise.ts). Un code ou un lien
 * personnel n'est jamais gardé : tant qu'il n'est pas parti, un second envoi de la même clé refait le geste (B8-3).
 * Aucun appel réseau dans la transaction : les droits se contrôlent avant (B8-1).
 */
export const ENTETE_CLE = 'Idempotency-Key';
export const ENTETE_REJOUE = 'Idempotent-Replayed';
const FORMAT = /^[A-Za-z0-9_-]{16,128}$/;
/** Description de l'en-tête dans le contrat d'API. */
export const enteteCle = z.object({ [ENTETE_CLE]: z.string().regex(FORMAT).optional() });
const DUREE_MS = 24 * 3600_000;
/** Au-delà, un envoi « en cours de fin » est tenu pour interrompu : l'API borne chaque suite à quelques secondes. */
const FIN_MAX_MS = 60_000;

/** À placer après `requireAuth` et `validate`, sur chaque route qui appelle `envoiUnique` (lu aussi par le contrat d'API). */
export const cleEnvoi: RequestHandler = (req, _res, next) => {
  const cle = req.get(ENTETE_CLE);
  if (cle !== undefined && !FORMAT.test(cle)) return next(AppError.badRequest('IDEMPOTENCY_KEY_INVALID', 'Clé d’envoi invalide : 16 à 128 lettres, chiffres, tirets ou soulignés.'));
  req.cleEnvoi = cle ?? null;
  next();
};

export type Reponse = { status: number; body?: unknown };

/** Une réponse gardée 24 heures ne contient jamais de secret : refusée à l'écriture, donc vue au premier essai de la route. */
function sansSecret(v: unknown): void {
  if (!v || typeof v !== 'object') return;
  for (const [nom, x] of Object.entries(v)) {
    if (/token|secret|password|passwd|otp|authorization|cookie/i.test(nom)) throw new Error(`Réponse non gardable : champ « ${nom} »`);
    sansSecret(x);
  }
}

function rendre(res: Response, r: Reponse): void {
  if (r.body === undefined || r.body === null) res.status(r.status).end();
  else res.status(r.status).json(r.body);
}

/** Écrit et répond, une seule fois par clé d'envoi. Sans clé (ancien site, ancien admin) : comme avant. `faire` n'écrit qu'avec la base reçue. */
export async function envoiUnique(req: Request, res: Response, faire: (db: Db) => Promise<Reponse>): Promise<void> {
  if (req.cleEnvoi === undefined) throw new Error('Route sans le middleware cleEnvoi');
  if (req.cleEnvoi === null) return rendre(res, await faire(racine));

  const id = { userId: req.auth!.userId, route: `${req.method} ${req.baseUrl}${(req.route as { path: string }).path}`, key: req.cleEnvoi };
  const ligne = and(eq(idempotencyKeys.userId, id.userId), eq(idempotencyKeys.route, id.route), eq(idempotencyKeys.key, id.key));
  const contentHash = hashToken(`envoi:${JSON.stringify([req.params, req.validatedQuery ?? null, req.body ?? null])}`);
  const suites: Suite[] = [];

  const enCours = () => {
    res.set('Retry-After', '1');
    return AppError.conflict('IDEMPOTENCY_IN_PROGRESS', 'Cet envoi est déjà en cours. Patientez quelques secondes.');
  };
  const { reponse, rejouee, creeLe } = await racine.transaction(async (tx) => {
    // Verrou rendu par PostgreSQL à la fin de la transaction, même si l'API s'arrête : jamais de clé « en cours » oubliée
    const { rows } = await tx.execute<{ libre: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended(${`wisal.envoi:${id.userId}:${id.route}:${id.key}`}, 0)) as libre`);
    if (!rows[0]!.libre) throw enCours();
    const [avant] = await tx.select().from(idempotencyKeys).where(ligne);
    if (avant && avant.createdAt.getTime() > Date.now() - DUREE_MS) {
      if (avant.contentHash !== contentHash) throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Cet envoi a déjà été fait avec un autre contenu. Vérifiez le résultat, puis recommencez.');
      if (avant.state === 'done') return { reponse: { status: avant.status, body: avant.response }, rejouee: true };
      if (avant.state === 'finishing' && avant.createdAt.getTime() > Date.now() - FIN_MAX_MS) throw enCours();
    }
    if (avant) await tx.delete(idempotencyKeys).where(ligne);
    const c: Courante = { tx, suites, ouverte: true, reprise: avant !== undefined && avant.state !== 'done' };
    let r: Reponse;
    try {
      r = await contexte.run(c, () => faire(tx as unknown as Db));
    } finally {
      c.ouverte = false;
    }
    const body: unknown = r.body === undefined ? null : JSON.parse(JSON.stringify(r.body));
    sansSecret(body);
    const creeLe = new Date();
    await tx.insert(idempotencyKeys).values({ ...id, contentHash, status: r.status, response: body, createdAt: creeLe, state: suites.some((s) => s.echec !== 'journal') ? 'finishing' : 'done' });
    return { reponse: { status: r.status, body }, rejouee: false, creeLe };
  });

  if (rejouee) {
    res.locals.envoiRejoue = true;
    res.set(ENTETE_REJOUE, 'true');
  }
  let echec: unknown;
  let aRefaire = false;
  for (const s of suites) {
    try {
      await s.faire(racine);
    } catch (err) {
      logger.error({ err, route: id.route }, 'Suite d’un envoi à clé');
      if (s.echec !== 'journal') aRefaire = true;
      if (s.echec === 'obligatoire') echec ??= err;
    }
  }
  if (creeLe && suites.some((s) => s.echec !== 'journal')) {
    // Non écrit (base coupée à cet instant) : reste « en cours de fin », donc refait au plus tôt une minute après, jamais annoncé fait
    await racine.update(idempotencyKeys).set({ state: aRefaire ? 'failed' : 'done' }).where(and(ligne, eq(idempotencyKeys.createdAt, creeLe))).catch((err: unknown) => logger.error({ err, route: id.route }, 'Fin d’un envoi à clé non enregistrée'));
  }
  if (echec) throw echec;
  rendre(res, reponse);
}

/** Clés de plus de 24 heures, effacées chaque heure par le worker. Une clé échue pas encore effacée ne compte déjà plus. */
export async function purgerClesEnvoi(db: Db, now = new Date()): Promise<number> {
  return (await db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, new Date(now.getTime() - DUREE_MS))).returning({ key: idempotencyKeys.key })).length;
}
