import { FgaApiError, FgaApiValidationError } from '@openfga/sdk';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { z, ZodError } from 'zod';
import type { Db, DbOrTx } from '../../db/client.js';
import { outbox } from '../../db/schema.js';
import { logger } from '../../shared/utils/logger.js';
import { normalizeTuples, tupleKey, writeTuples, type Tuple } from '../authz/fga.js';

/** Essais d'un message refusé pour son contenu, avant l'échec définitif. */
const MAX_ATTEMPTS = 10;
/** Durée d'une passe : l'arrêt du worker et son témoin de santé ne doivent pas attendre tout un lot. */
const PASSE_MAX_MS = 30_000;
/** Un seul worker applique les droits à la fois : deux écritures simultanées pourraient arriver dans le désordre. */
const VERROU_PASSE = 'wisal.outbox.passe';

const tupleSchema = z.object({ user: z.string(), relation: z.string(), object: z.string() });
export const tuplesPayload = z.object({ writes: z.array(tupleSchema), deletes: z.array(tupleSchema) });

class SujetInconnu extends Error {}
/** Arrêt du worker demandé pendant un message : il reste en attente, repris au démarrage (les écritures sont idempotentes). */
class ArretDemande extends Error {}

/**
 * Droits de `tuples` changés aussi par un message plus récent. L'ordre des numéros est celui des validations pour un même
 * droit (verrou pris par `enqueueTuples`) : le plus grand numéro porte donc le dernier état voulu, quel que soit son statut.
 */
export async function tuplesDepasses(tx: DbOrTx, id: number, tuples: Tuple[]): Promise<(t: Tuple) => boolean> {
  if (!tuples.length) return () => false;
  // `@>` passe par l'index GIN du contenu : le coût dépend des messages qui citent ces droits, plus de tout ce qui attend derrière. Avant, un
  // arriéré (longue panne d'OpenFGA) coûtait le carré de sa taille. Une branche par droit, valeurs écrites dans la requête et `offset 0` :
  // sans cela, PostgreSQL parcourt les numéros suivants un par un
  const branches = tuples.map((t) => {
    const cite = (champ: 'writes' | 'deletes') => sql`${outbox.payload} @> ${JSON.stringify({ [champ]: [{ user: t.user, relation: t.relation, object: t.object }] })}::jsonb`;
    return sql`select ${tupleKey(t)}::text as cle where exists (select 1 from (select ${outbox.id} as id from ${outbox} where (${cite('writes')} or ${cite('deletes')}) and ${outbox.topic} = 'authz.tuples' offset 0) as m where m.id > ${id})`;
  });
  const { rows } = await tx.execute<{ cle: string }>(sql.join(branches, sql` union all `));
  const depasses = new Set(rows.map((r) => r.cle));
  return (t) => depasses.has(tupleKey(t));
}

type Message = typeof outbox.$inferSelect;

/**
 * Applique des droits et rend le refus rencontré, s'il y en a un. OpenFGA refuse la requête entière pour un seul droit invalide : elle est
 * coupée en deux, retraits d'abord, jusqu'à l'isoler. Un droit invalide sur cent coûte une quinzaine d'appels au lieu de cent (T2), et
 * ne garde ni un accès ouvert (F3), ni un accès valide fermé (S4).
 */
async function appliquer(octrois: Tuple[], retraits: Tuple[], arreter: () => boolean): Promise<unknown> {
  if (arreter()) throw new ArretDemande();
  try {
    await writeTuples(octrois, retraits);
    return undefined;
  } catch (err) {
    if (!refuse(err)) throw err;
    const n = octrois.length + retraits.length;
    if (n < 2) return err;
    const milieu = Math.floor(n / 2);
    const surOctrois = Math.max(0, milieu - retraits.length);
    const avant = await appliquer(octrois.slice(0, surOctrois), retraits.slice(0, milieu), arreter);
    return (await appliquer(octrois.slice(surOctrois), retraits.slice(milieu), arreter)) ?? avant;
  }
}

/** Chaque traitement ignore ce qu'un message plus récent a déjà remplacé : une reprise ne ramène jamais un ancien état. */
const handlers: Record<string, (tx: DbOrTx, m: Message, arreter: () => boolean) => Promise<void>> = {
  'authz.tuples': async (tx, m, arreter) => {
    const p = tuplesPayload.parse(m.payload);
    const { writes, deletes } = normalizeTuples(p.writes, p.deletes);
    const depasse = await tuplesDepasses(tx, m.id, [...writes, ...deletes]);
    const [octrois, retraits] = [writes.filter((t) => !depasse(t)), deletes.filter((t) => !depasse(t))];
    // Le message reste en échec tant qu'il contient un droit refusé ; les autres sont appliqués
    const refus = await appliquer(octrois, retraits, arreter);
    if (refus) throw refus;
  },
};

/** Vrai si le message lui-même est refusé ; faux pour une panne ou une configuration à corriger (réseau, délai, clé, 429, 5xx…). */
function refuse(err: unknown): boolean {
  if (err instanceof ZodError || err instanceof SujetInconnu) return true;
  if (err instanceof FgaApiValidationError) return !/model_not_found|store_id/.test(String(err.apiErrorCode ?? ''));
  return err instanceof FgaApiError && err.statusCode === 413;
}

type Issue = 'vide' | 'fait' | 'refuse' | 'panne';

/** Un message par transaction : une erreur ou un arrêt ne remet pas en cause les précédents. */
async function traiterSuivant(db: Db, arreter: () => boolean): Promise<Issue> {
  return db.transaction(async (tx): Promise<Issue> => {
    const verrou = await tx.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended(${VERROU_PASSE}, 0)) as ok`);
    if (!verrou.rows[0]?.ok) return 'vide';
    const [m] = await tx
      .select()
      .from(outbox)
      .where(and(eq(outbox.status, 'pending'), lte(outbox.availableAt, sql`now()`)))
      .orderBy(asc(outbox.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!m) return 'vide';
    try {
      const handler = handlers[m.topic];
      if (!handler) throw new SujetInconnu(`Sujet inconnu : ${m.topic}`);
      await handler(tx, m, arreter);
    } catch (err) {
      if (err instanceof ArretDemande) return 'vide';
      const definitif = refuse(err);
      const attempts = m.attempts + (definitif ? 1 : 0);
      const outages = m.outages + (definitif ? 0 : 1);
      const failed = definitif && attempts >= MAX_ATTEMPTS;
      // Message refusé : reprises espacées jusqu'à une heure, puis échec définitif. Panne : jamais d'abandon, au plus cinq minutes
      const delaySec = definitif ? Math.min(2 ** attempts * 5, 3600) : Math.min(2 ** Math.min(outages, 10) * 5, 300);
      await tx
        .update(outbox)
        .set({
          attempts,
          outages,
          status: failed ? 'failed' : 'pending',
          lastError: String((err as Error)?.message ?? err).slice(0, 2000),
          availableAt: sql`now() + ${`${delaySec} seconds`}::interval`,
        })
        .where(eq(outbox.id, m.id));
      logger[failed ? 'error' : 'warn']({ err, outboxId: m.id, attempts, outages }, 'Échec du traitement outbox');
      return definitif ? 'refuse' : 'panne';
    }
    await tx.update(outbox).set({ status: 'done', processedAt: new Date(), lastError: null }).where(eq(outbox.id, m.id));
    return 'fait';
  });
}

/**
 * Traite les messages en attente, dans l'ordre. Un message refusé n'arrête pas les suivants ; une panne d'OpenFGA arrête la
 * passe (les suivants échoueraient aussi). Retourne le nombre de messages traités avec succès.
 */
export async function processOutboxBatch(db: Db, limit = 50, arreter: () => boolean = () => false): Promise<number> {
  const fin = Date.now() + PASSE_MAX_MS;
  let ok = 0;
  for (let i = 0; i < limit && Date.now() < fin && !arreter(); i++) {
    const issue = await traiterSuivant(db, arreter);
    if (issue === 'fait') ok++;
    if (issue === 'vide' || issue === 'panne') break;
  }
  return ok;
}
