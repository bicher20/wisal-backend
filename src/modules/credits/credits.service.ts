import { randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { redis } from '../../shared/jobs/redis.js';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/AppError.js';
import type { Db, DbOrTx } from '../../db/client.js';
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
  input: { userId: string; amount: number; reason: Reason; referenceId?: string; note?: string; channel?: string; createdById?: string },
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
      channel: input.channel ?? null,
      createdById: input.createdById ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: creditTransactions.id });
  return inserted.length > 0;
}

/**
 * Dépense de crédits, sans jamais passer en négatif : la ligne du compte est verrouillée pendant
 * le contrôle du solde (deux dépenses simultanées ne peuvent pas dépasser le solde).
 */
export async function spendCredits(db: DbOrTx, input: { userId: string; amount: number; referenceId: string; note?: string }): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select id from users where id = ${input.userId} for update`);
    const balance = await getBalance(tx, input.userId);
    if (balance < input.amount) throw new AppError(402, 'INSUFFICIENT_CREDITS', 'Crédits insuffisants. Contactez l’équipe Wisal pour en obtenir.');
    const inserted = await addCredits(tx, { userId: input.userId, amount: -input.amount, reason: 'spend', referenceId: input.referenceId, note: input.note });
    if (!inserted) throw AppError.conflict('ALREADY_SPENT', 'Déjà débloqué.');
    return balance - input.amount;
  });
}

/** Crédits déjà dépensés pour cette référence ; null si aucun débit n'a eu lieu. */
export async function spentOn(db: DbOrTx, userId: string, referenceId: string): Promise<number | null> {
  const [t] = await db.select({ amount: creditTransactions.amount }).from(creditTransactions).where(and(eq(creditTransactions.userId, userId), eq(creditTransactions.reason, 'spend'), eq(creditTransactions.referenceId, referenceId)));
  return t ? -t.amount : null;
}

/**
 * Attribution ou retrait par l'équipe : même verrou que `spendCredits`, pour qu'un retrait et une dépense simultanés ne
 * rendent jamais le solde négatif. Renvoie le nouveau solde.
 */
export async function adjustCredits(db: Db, input: Parameters<typeof addCredits>[1]): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select id from users where id = ${input.userId} for update`);
    const next = (await getBalance(tx, input.userId)) + input.amount;
    if (input.amount < 0 && next < 0) throw AppError.badRequest('NEGATIVE_BALANCE', 'Le solde ne peut pas devenir négatif.');
    await addCredits(tx, input);
    return next;
  });
}

/** Au-delà, un Redis figé est traité comme une panne (même délai que les limites de tentatives). */
const LOCK_REDIS_TIMEOUT_MS = 500;
async function bounded<T>(command: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Redis : pas de réponse en ${LOCK_REDIS_TIMEOUT_MS} ms`)), LOCK_REDIS_TIMEOUT_MS);
  });
  return Promise.race([command, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Une seule demande de crédits à la fois par compte : les envois simultanés sont départagés par un verrou Redis court.
 * Pas de verrou en base ici : la création du lead ouvre ses propres transactions (elle s'attendrait elle-même).
 * Redis en panne ou figé : on garde le contrôle en base de l'appelant plutôt que de bloquer la demande.
 */
export async function withCreditRequestLock<T>(userId: string, fn: () => Promise<T>): Promise<T | null> {
  const key = `credits:request:${userId}`;
  const token = randomUUID();
  const got = await bounded(redis.set(key, token, 'PX', 30_000, 'NX')).catch((err: unknown) => {
    logger.warn({ err }, 'Verrou de demande de crédits indisponible');
    return 'OK';
  });
  if (got !== 'OK') return null;
  try {
    return await fn();
  } finally {
    // Libéré seulement par son détenteur (le délai a pu expirer entre-temps)
    // rien-en-dur: script Redis (technique, jamais affiché)
    await bounded(redis.eval(`if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`, 1, key, token)).catch(() => undefined);
  }
}

export async function ledger(db: DbOrTx, userId: string, limit = 100) {
  return db
    .select({ id: creditTransactions.id, amount: creditTransactions.amount, reason: creditTransactions.reason, note: creditTransactions.note, channel: creditTransactions.channel, createdAt: creditTransactions.createdAt })
    .from(creditTransactions)
    .where(eq(creditTransactions.userId, userId))
    .orderBy(desc(creditTransactions.createdAt))
    .limit(limit);
}
