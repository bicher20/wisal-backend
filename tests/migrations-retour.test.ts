import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db, pool } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';

/** Retour arrière des migrations : ni oubli silencieux au redémarrage, ni script lancé hors de son cas (A08-3). */
const DIR = path.resolve('drizzle/rollback');
const journal = async () => (JSON.parse(await readFile(path.resolve('drizzle/meta/_journal.json'), 'utf8')) as { entries: { idx: number; when: number; tag: string }[] }).entries;
const count = async () => Number((await db.execute<{ n: string }>(sql`select count(*) as n from drizzle.__drizzle_migrations`)).rows[0]!.n);

/** Script tel que psql l'exécuterait : variables `:'when_0050'` remplacées par la date du journal. */
async function script(file: string) {
  const entries = await journal();
  return (await readFile(path.join(DIR, file), 'utf8')).replace(/:'when_(\d{4})'/g, (_m, n: string) => `'${entries[Number(n)]!.when}'`);
}

describe('journal des migrations', () => {
  it('une migration ancienne retirée du journal arrête la mise à jour avec un message clair', async () => {
    await expect(runMigrations()).resolves.toBeUndefined();
    const old = (await journal()).find((e) => e.tag === '0050_audit_append_only')!;
    const { rows } = await db.execute<{ hash: string }>(sql`delete from drizzle.__drizzle_migrations where created_at = ${old.when} returning hash`);
    expect(rows).toHaveLength(1);
    try {
      await expect(runMigrations()).rejects.toThrow(/Journal des migrations incomplet : 0050_audit_append_only/);
    } finally {
      await db.execute(sql`insert into drizzle.__drizzle_migrations (hash, created_at) values (${rows[0]!.hash}, ${old.when})`);
    }
    await expect(runMigrations()).resolves.toBeUndefined();
  });
});

describe('scripts de retour arrière', () => {
  it('chacun refuse de s’exécuter si une migration plus récente est appliquée, et retire toutes ses lignes du journal', async () => {
    const files = (await readdir(DIR)).filter((f) => f.endsWith('.down.sql'));
    expect(files.length).toBeGreaterThanOrEqual(5);
    // Une migration plus récente que toutes les autres : aucun script n'est dans son cas
    const later = Math.max(...(await journal()).map((e) => e.when)) + 1;
    await db.execute(sql`insert into drizzle.__drizzle_migrations (hash, created_at) values ('plus-recente', ${later})`);
    const before = await count();
    try {
    for (const file of files) {
      const [from, to] = /^(\d{4})(?:-(\d{4}))?_/.exec(file)!.slice(1).map((n) => (n ? Number(n) : undefined));
      const text = await readFile(path.join(DIR, file), 'utf8');
      const forget = /DELETE FROM drizzle\.__drizzle_migrations[^;]*;/.exec(text)?.[0] ?? '';
      for (let n = from!; n <= (to ?? from!); n++) expect(forget, `${file} doit retirer ${n} du journal`).toContain(`:'when_${String(n).padStart(4, '0')}'`);
      const client = await pool.connect();
      try {
        await expect(client.query(await script(file)), file).rejects.toThrow(/Retour arrière refusé/);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    expect(await count()).toBe(before);
    } finally {
      await db.execute(sql`delete from drizzle.__drizzle_migrations where hash = 'plus-recente'`);
    }
  });

  it('0060, dernière appliquée : tout est retiré, sauf si une annonce attend une décision', async () => {
    const body = (await script('0060_accords_invitations.down.sql')).replace(/^(BEGIN|COMMIT);$/gm, '');
    const when = (await journal())[60]!.when;
    const client = await pool.connect();
    const reste = async () =>
      (await client.query("select table_name || '.' || column_name as c from information_schema.columns where table_schema = 'public' and (table_name in ('partners', 'lead_consents', 'consent_texts', 'organization_invitations') or column_name in ('held_at', 'held_organization_id', 'revoked_at', 'prequalified_at', 'contact_notice_at', 'contact_notice_version', 'revision')) and table_name not in ('sessions', 'trusted_devices')")).rows.length;
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM drizzle.__drizzle_migrations WHERE created_at > $1', [when]);
      expect(await reste()).toBeGreaterThan(30);
      await client.query(body);
      expect(await reste()).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('s’exécute quand sa migration est la dernière (0050, annulé ensuite)', async () => {
    const entry = (await journal())[50]!;
    const body = (await script('0050_audit_append_only.down.sql')).replace(/^(BEGIN|COMMIT);$/gm, '');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM drizzle.__drizzle_migrations WHERE created_at > $1', [entry.when]);
      await client.query(body);
      const left = await client.query('SELECT max(created_at) AS m FROM drizzle.__drizzle_migrations');
      expect(Number(left.rows[0].m)).toBeLessThan(entry.when);
      expect((await client.query("SELECT 1 FROM pg_trigger WHERE tgname = 'audit_logs_append_only'")).rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
