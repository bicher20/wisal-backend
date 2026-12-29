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

  it('0061 derrière une transaction longue : elle rend ses verrous après 5 s, réessaie, et finit (B8-7)', async () => {
    await pool.query(await script('0071_qualifie_sans_contact.down.sql'));
    await pool.query(await script('0070_ux_navigation.down.sql'));
    await pool.query(await script('0069_delai_rappel_accueil.down.sql'));
    await pool.query(await script('0068_origine_images.down.sql'));
    await pool.query(await script('0067_projet_etats.down.sql'));
    await pool.query(await script('0066_navigation_par_besoin.down.sql'));
    await pool.query(await script('0065_projet_cabinet.down.sql'));
    await pool.query(await script('0064_accord_repreneur.down.sql'));
    await pool.query(await script('0063_accueil_par_projet.down.sql'));
    await pool.query(await script('0062_index_structure_ville.down.sql')); // de la plus récente à la 0061
    await pool.query(await script('0061_durcissement_envois.down.sql'));
    const bloquant = await pool.connect();
    let fini = false;
    try {
      await bloquant.query('BEGIN');
      await bloquant.query('SELECT count(*) FROM listings');
      const migration = runMigrations([1000, 1000, 1000, 1000]).then(() => (fini = true));
      migration.catch(() => undefined);
      await new Promise((r) => setTimeout(r, 2500));
      // Le journal des e-mails, déjà verrouillé par la migration, se relit sans attendre la fin de l'autre transaction
      const debut = Date.now();
      await Promise.race([pool.query('SELECT count(*) FROM email_deliveries'), new Promise((_ok, ko) => setTimeout(() => ko(new Error('journal des e-mails bloqué')), 12_000))]);
      expect(Date.now() - debut).toBeLessThan(12_000);
      expect(fini).toBe(false);
      await bloquant.query('COMMIT');
      await migration;
    } finally {
      await bloquant.query('ROLLBACK');
      bloquant.release();
      await runMigrations();
    }
    expect((await pool.query("select to_regclass('idempotency_keys')::text as t")).rows[0].t).toBe('idempotency_keys');
    expect((await pool.query("select to_regclass('listings_ville_idx')::text as v, to_regclass('memberships_organization_idx')::text as m")).rows[0]).toEqual({ v: 'listings_ville_idx', m: 'memberships_organization_idx' });
    expect((await pool.query('show lock_timeout')).rows[0].lock_timeout).toBe('0');
  });

  it('0061, dernière appliquée : schéma d’avant, puis rejouable ; refusé si une structure renommée a deux partenaires', async () => {
    const body = (await script('0061_durcissement_envois.down.sql')).replace(/^(BEGIN|COMMIT);$/gm, '');
    const entry = (await journal())[61]!;
    const client = await pool.connect();
    const etat = async () =>
      (await client.query("select (select count(*)::int from pg_constraint where conname like '%\\_ck' and conrelid::regclass::text in ('listings', 'payments', 'credit_pack_orders', 'supply_flash_sales', 'supply_promo_codes')) as ck, to_regclass('idempotency_keys')::text as cles, (select count(*)::int from information_schema.columns where table_name = 'email_deliveries' and column_name = 'user_id') as compte, to_regclass('partners_organization_uq')::text as ancien, to_regclass('partners_organization_active_uq')::text as nouveau")).rows[0];
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM drizzle.__drizzle_migrations WHERE created_at > $1', [entry.when]);
      const apres = await etat();
      expect(apres).toEqual({ ck: 12, cles: 'idempotency_keys', compte: 1, ancien: null, nouveau: 'partners_organization_active_uq' });
      await client.query('SAVEPOINT essai');
      const { rows } = await client.query<{ id: string }>("insert into organizations (type, name) values ('agency', 'Studio B') returning id");
      await client.query("insert into partners (name, organization_id, rubrics, active) values ('Studio A', $1, '{}', false), ('Studio B', $1, '{}', true)", [rows[0]!.id]);
      await expect(client.query(body)).rejects.toThrow(/Retour arrière refusé : une structure renommée/);
      await client.query('ROLLBACK TO SAVEPOINT essai');
      await client.query(body);
      expect(await etat()).toEqual({ ck: 0, cles: null, compte: 0, ancien: 'partners_organization_uq', nouveau: null });
      // La migration se rejoue après le retour
      for (const s of (await readFile(path.resolve('drizzle/0061_durcissement_envois.sql'), 'utf8')).split('--> statement-breakpoint')) await client.query(s);
      expect(await etat()).toEqual(apres);
    } finally {
      await client.query('ROLLBACK');
      client.release();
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
