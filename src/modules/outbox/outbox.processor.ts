import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import { outbox } from '../../db/schema.js';
import { logger } from '../../shared/utils/logger.js';
import { writeTuples } from '../authz/fga.js';

const MAX_ATTEMPTS = 10;
const tupleSchema = z.object({ user: z.string(), relation: z.string(), object: z.string() });
const tuplesPayload = z.object({ writes: z.array(tupleSchema), deletes: z.array(tupleSchema) });

const handlers: Record<string, (payload: unknown) => Promise<void>> = {
  'authz.tuples': async (payload) => {
    const p = tuplesPayload.parse(payload);
    await writeTuples(p.writes, p.deletes);
  },
};

/**
 * Traite un lot de messages en attente. `FOR UPDATE SKIP LOCKED` permet plusieurs workers sans doublon.
 * Retourne le nombre de messages traités avec succès.
 */
export async function processOutboxBatch(db: Db, limit = 50): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(outbox)
      .where(and(eq(outbox.status, 'pending'), lte(outbox.availableAt, new Date())))
      .orderBy(asc(outbox.id))
      .limit(limit)
      .for('update', { skipLocked: true });

    let ok = 0;
    for (const row of rows) {
      const handler = handlers[row.topic];
      try {
        if (!handler) throw new Error(`Sujet inconnu : ${row.topic}`);
        await handler(row.payload);
        await tx.update(outbox).set({ status: 'done', processedAt: new Date(), lastError: null }).where(eq(outbox.id, row.id));
        ok++;
      } catch (err) {
        const attempts = row.attempts + 1;
        const failed = attempts >= MAX_ATTEMPTS;
        // Reprise exponentielle plafonnée à 1 h
        const delaySec = Math.min(2 ** attempts * 5, 3600);
        await tx
          .update(outbox)
          .set({
            attempts,
            status: failed ? 'failed' : 'pending',
            lastError: String((err as Error)?.message ?? err).slice(0, 2000),
            availableAt: sql`now() + ${`${delaySec} seconds`}::interval`,
          })
          .where(eq(outbox.id, row.id));
        logger[failed ? 'error' : 'warn']({ err, outboxId: row.id, attempts }, 'Échec du traitement outbox');
      }
    }
    return ok;
  });
}
