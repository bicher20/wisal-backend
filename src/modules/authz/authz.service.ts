import { sql } from 'drizzle-orm';
import type { RequestHandler } from 'express';
import type { DbOrTx } from '../../db/client.js';
import { outbox } from '../../db/schema.js';
import { isTest } from '../../config/env.js';
import { transactionEnvoi } from '../../shared/envoi-contexte.js';
import { AppError, indisponible } from '../../shared/utils/AppError.js';
import { db } from '../../db/client.js';
import { getSetting } from '../settings/settings.service.js';
import { logger } from '../../shared/utils/logger.js';
import { requestContext } from '../../shared/utils/requestContext.js';
import { lireFga, lots, MAX_TUPLES, normalizeTuples, tupleKey, type Tuple } from './fga.js';

export const PLATFORM = 'platform:wisal';
export const userRef = (id: string) => `user:${id}`;
export const orgRef = (id: string) => `organization:${id}`;

/**
 * Dans une écriture à clé d'envoi, un droit se contrôle AVANT la transaction : OpenFGA figé, elle garderait sa connexion et dix envois
 * bloqueraient toute l'API (B8-1). La transaction relit seulement ce qui est en base (accès, statut). Vu en test ; journalisé en production.
 */
function horsEnvoi(): void {
  if (!transactionEnvoi()) return;
  const err = new Error('Droit contrôlé dans la transaction d’une écriture à clé d’envoi');
  if (isTest) throw err;
  logger.error({ err }, 'À corriger : contrôler le droit avant envoiUnique');
}

/**
 * Point d'entrée unique des contrôles de droits.
 * Refus par défaut : si OpenFGA ne répond pas, 503 (et l'incident est journalisé). Jamais 403 ni 404 : la personne croirait avoir perdu ses
 * droits. Page publique qui montre seulement plus à l'équipe : `peut`.
 */
export async function check(userId: string, relation: string, object: string): Promise<boolean> {
  horsEnvoi();
  if (await staffWithoutMfa(userId)) return false;
  try {
    const res = await lireFga((c, options) => c.check({ user: userRef(userId), relation, object }, options));
    return res.allowed === true;
  } catch (err) {
    logger.error({ err, relation, object }, 'OpenFGA indisponible : accès refusé par défaut');
    throw indisponible();
  }
}

/** Même contrôle pour une page lisible par tous : droits non vérifiables, elle est servie comme à un visiteur. */
export const peut = (userId: string, relation: string, object: string): Promise<boolean> => check(userId, relation, object).catch(() => false);

/** Liste les objets d'un type sur lesquels l'utilisateur a une relation (filtrer une liste). */
export async function listObjects(userId: string, relation: string, type: string): Promise<string[]> {
  horsEnvoi();
  if (await staffWithoutMfa(userId)) return [];
  try {
    return (await lireFga((c, options) => c.listObjects({ user: userRef(userId), relation, type }, options))).objects ?? [];
  } catch (err) {
    logger.error({ err, relation, type }, 'OpenFGA indisponible : liste refusée');
    throw indisponible();
  }
}

/**
 * Membre de l'équipe connecté sans double authentification (si elle est exigée) : aucun droit accordé par OpenFGA,
 * quelle que soit la route (admin, data room, pièces de financement, annonces…). Hors requête (worker), pas de restriction.
 */
async function staffWithoutMfa(userId: string): Promise<boolean> {
  const ctx = requestContext.getStore();
  if (!ctx || ctx.userId !== userId || ctx.kind !== 'staff' || ctx.mfa) return false;
  return getSetting(db, 'security.staffMfaRequired');
}

/**
 * Inscrit des changements de droits dans l'outbox, DANS la transaction de l'objet métier.
 * Le worker les applique à OpenFGA avec reprise sur erreur : la base et OpenFGA ne divergent pas.
 *
 * Verrou par droit, pris AVANT l'attribution du numéro et gardé jusqu'à la validation : deux transactions qui changent le même
 * droit s'attendent, donc l'ordre des numéros est celui des validations et le worker peut retenir le plus grand
 * (outbox.processor.ts). Les droits différents ne s'attendent pas ; l'ordre de prise est fixe dans un même appel.
 */
export async function enqueueTuples(
  tx: DbOrTx,
  change: { writes?: Tuple[]; deletes?: Tuple[] },
): Promise<void> {
  const { writes, deletes } = normalizeTuples(change.writes ?? [], change.deletes ?? []);
  const keys = [...writes, ...deletes].map(tupleKey);
  // Un message par requête possible d'OpenFGA (100 droits) ; en une seule tant que cela tient, pour un changement d'un bloc
  const messages = keys.length <= MAX_TUPLES ? [{ writes, deletes }] : [...lots(deletes).map((d) => ({ writes: [] as Tuple[], deletes: d })), ...lots(writes).map((w) => ({ writes: w, deletes: [] as Tuple[] }))];
  await tx.execute(sql`
    with verrous as materialized (
      select pg_advisory_xact_lock(h.cle)
      from (select distinct hashtextextended(k, 0) as cle from jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb) as k order by cle) h
    )
    insert into ${outbox} (topic, payload)
    select 'authz.tuples', m.payload from (select count(*) from verrous) v, jsonb_array_elements(${JSON.stringify(messages)}::jsonb) with ordinality as m(payload, rang) order by m.rang`);
}

/** Droit exigé par un middleware `requireRelation`, lu par le générateur du contrat d'API (scripts/api-contrat.ts). */
const droits = new WeakMap<object, string>();
export const droitDe = (middleware: object): string | undefined => droits.get(middleware);

/** Middleware : exige une relation sur un objet (ex. requireRelation('can_moderate', () => PLATFORM)). */
export function requireRelation(
  relation: string,
  object: (req: Parameters<RequestHandler>[0]) => string,
): RequestHandler {
  const middleware: RequestHandler = async (req, _res, next) => {
    if (!req.auth) return next(AppError.unauthorized());
    const target = object(req);
    // Espace équipe Wisal : double authentification obligatoire
    if (target === PLATFORM && req.auth.kind === 'staff' && !req.auth.mfa && (await getSetting(db, 'security.staffMfaRequired'))) {
      return next(new AppError(403, 'MFA_REQUIRED', 'Activez la double authentification pour accéder à l’espace équipe.'));
    }
    const allowed = await check(req.auth.userId, relation, target);
    if (!allowed) return next(AppError.forbidden());
    next();
  };
  droits.set(middleware, relation);
  return middleware;
}
