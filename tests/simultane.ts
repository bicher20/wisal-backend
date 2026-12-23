import { sql } from 'drizzle-orm';
import { db, type DbOrTx } from '../src/db/client.js';

/** `first` reste non validée jusqu'à ce que `second` attende un verrou (seconde connexion), puis les deux se terminent. */
export async function during<T>(first: (tx: DbOrTx) => Promise<unknown>, second: () => PromiseLike<T>): Promise<T> {
  let result: Promise<T> | undefined;
  await db.transaction(async (tx) => {
    await first(tx);
    result = Promise.resolve(second());
    for (let i = 0; i < 400; i++) {
      const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      if (rows[0]!.n > 0) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('la seconde demande n’a jamais attendu la première');
  });
  return result!;
}
