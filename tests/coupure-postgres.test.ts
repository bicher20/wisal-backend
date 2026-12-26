import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '../src/db/client.js';
import { attendre, jusqua } from './tools/processus.js';

/**
 * PostgreSQL coupe une connexion pendant une transaction (redémarrage, réseau) : ni l'API ni le worker ne s'arrêtent (F1).
 * Sans écouteur sur la connexion, Node lèverait une erreur que personne n'attrape, et le processus sortirait.
 */
const nonAttrapees: unknown[] = [];
const noter = (e: unknown) => void nonAttrapees.push(e);
const autres = process.listeners('uncaughtException');
beforeAll(() => {
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', noter);
});
afterAll(() => {
  process.off('uncaughtException', noter);
  for (const f of autres) process.on('uncaughtException', f);
});

const couper = (pid: number) => pool.query('select pg_terminate_backend($1)', [pid]);

it('connexions sans compilation à la volée (JIT), réglage du serveur inchangé', async () => {
  const { rows } = await pool.query("select setting, source, boot_val from pg_settings where name = 'jit'");
  expect(rows).toEqual([{ setting: 'off', source: 'client', boot_val: 'on' }]);
});

describe('connexion coupée pendant une transaction', () => {
  it.each([
    ['entre deux requêtes', false],
    ['pendant une requête', true],
  ])('%s : transaction refusée, connexion retirée, la suivante fonctionne', async (_nom, enCours) => {
    await db.execute(sql`create table if not exists test_coupure (n int)`);
    let pid = 0;
    const transaction = db.transaction(async (tx) => {
      pid = Number((await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0]!.pid);
      await tx.execute(sql`insert into test_coupure values (1)`);
      if (enCours) {
        setTimeout(() => void couper(pid), 200);
        await tx.execute(sql`select pg_sleep(20)`);
      } else {
        await couper(pid);
        await attendre(300);
        await tx.execute(sql`select 1`);
      }
    });
    await expect(transaction).rejects.toThrow();
    await jusqua('connexion fermée', async () => (await pool.query('select 1 from pg_stat_activity where pid = $1', [pid])).rowCount === 0, 5000, 50);
    // Plusieurs requêtes : aucune ne reçoit la connexion coupée
    for (let i = 0; i < 12; i++) expect((await db.execute(sql`select pg_backend_pid() as pid`)).rows[0]!.pid).not.toBe(pid);
    expect((await db.execute(sql`select * from test_coupure`)).rows).toEqual([]);
    await db.execute(sql`drop table test_coupure`);
    expect(nonAttrapees).toEqual([]);
  });
});
