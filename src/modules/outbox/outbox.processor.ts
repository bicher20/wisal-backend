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

/**
 * Droits de `tuples` changés aussi par un message plus récent. L'ordre des numéros est celui des validations pour un même
 * droit (verrou pris par `enqueueTuples`) : le plus grand numéro porte donc le dernier état voulu, quel que soit son statut.
 */
export async function tuplesDepasses(tx: DbOrTx, id: number, tuples: Tuple[]): Promise<(t: Tuple) => boolean> {
  if (!tuples.length) return () => false;
  const liste = (champ: string) => sql`case when jsonb_typeof(${outbox.payload}->${champ}::text) = 'array' then ${outbox.payload}->${champ}::text else '[]'::jsonb end`;
  const { rows } = await tx.execute<{ cle: string }>(sql`
    select distinct c.cle
    from ${outbox}
    cross join lateral jsonb_array_elements(${liste('writes')} || ${liste('deletes')}) as t(v)
    cross join lateral (select concat(t.v->>'user', '|', t.v->>'relation', '|', t.v->>'object') as cle) c
    where ${outbox.id} > ${id} and ${outbox.topic} = 'authz.tuples'
      and c.cle in (select jsonb_array_elements_text(${JSON.stringify(tuples.map(tupleKey))}::jsonb))`);
  const depasses = new Set(rows.map((r) => r.cle));
  return (t) => depasses.has(tupleKey(t));
}

type Message = typeof outbox.$inferSelect;

/** Chaque traitement ignore ce qu'un message plus récent a déjà remplacé : une reprise ne ramène jamais un ancien état. */
const handlers: Record<string, (tx: DbOrTx, m: Message) => Promise<void>> = {
  'authz.tuples': async (tx, m) => {
    const p = tuplesPayload.parse(m.payload);
    const { writes, deletes } = normalizeTuples(p.writes, p.deletes);
    const depasse = await tuplesDepasses(tx, m.id, [...writes, ...deletes]);
    const [octrois, retraits] = [writes.filter((t) => !depasse(t)), deletes.filter((t) => !depasse(t))];
    try {
      await writeTuples(octrois, retraits);
    } catch (err) {
      // Requête refusée en entier pour un seul droit : chacun est appliqué à part, les retraits d'abord. Un droit invalide ne
      // garde donc ni un accès ouvert (F3), ni un accès valide fermé (S4) ; le message reste en échec tant qu'il en contient un
      if (!refuse(err) || octrois.length + retraits.length < 2) throw err;
      let refus: unknown;
      for (const [w, d] of [...retraits.map((t) => [[], [t]] as const), ...octrois.map((t) => [[t], []] as const)]) {
        try {
          await writeTuples([...w], [...d]);
        } catch (e) {
          if (!refuse(e)) throw e;
          refus ??= e;
        }
      }
      if (refus) throw refus;
    }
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
async function traiterSuivant(db: Db): Promise<Issue> {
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
      await handler(tx, m);
    } catch (err) {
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
    const issue = await traiterSuivant(db);
    if (issue === 'fait') ok++;
    if (issue === 'vide' || issue === 'panne') break;
  }
  return ok;
}
