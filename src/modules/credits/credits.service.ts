import { eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { creditTransactions } from '../../db/schema.js';

type Reason = (typeof creditTransactions.$inferInsert)['reason'];

export async function getBalance(db: DbOrTx, userId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${creditTransactions.amount}), 0)` })
    .from(creditTransactions)
    .where(eq(creditTransactions.userId, userId));
  return Number(row?.total ?? 0);
}

/**
 * Ajoute une ligne au grand livre. Avec `referenceId`, l'opération est idempotente :
 * rejouer le même événement ne crédite pas deux fois.
 */
export async function addCredits(
  db: DbOrTx,
  input: { userId: string; amount: number; reason: Reason; referenceId?: string; note?: string; createdById?: string },
): Promise<boolean> {
  if (input.amount === 0) return false;
  const inserted = await db
    .insert(creditTransactions)
    .values({
      userId: input.userId,
      amount: input.amount,
      reason: input.reason,
      referenceId: input.referenceId ?? null,
      note: input.note ?? null,
      createdById: input.createdById ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: creditTransactions.id });
  return inserted.length > 0;
}
