import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/client.js';

/** Migration 0066 : l'accueil et les menus livrés changent ; ce que l'équipe a modifié, ou prépare en brouillon, ne bouge pas. */
const lire = (f: string) => readFile(path.resolve('drizzle', f), 'utf8');
const json = (s: string) => /\$wisal\$(.*?)\$wisal\$/s.exec(s)![1]!;
let client: PoolClient;
beforeEach(async () => {
  client = await pool.connect();
  await client.query('BEGIN');
  await client.query("DELETE FROM cms_pages WHERE slug = 'accueil'; DELETE FROM cms_menus");
});
afterEach(async () => {
  await client.query('ROLLBACK');
  client.release();
});

const migrer = async () => {
  for (const s of (await lire('0066_navigation_par_besoin.sql')).split('--> statement-breakpoint')) await client.query(s);
};
const annuler = async () => {
  const s = await lire('rollback/0066_navigation_par_besoin.down.sql');
  await client.query(s.slice(s.indexOf('INSERT INTO'), s.indexOf('DELETE FROM drizzle')));
};
const ancien = async () => {
  const s = await lire('0066_navigation_par_besoin.sql');
  return { accueil: json(s.slice(s.indexOf('WHERE "type" = \'page\''))), menu: json(s.slice(s.indexOf("'header'"))) };
};
const page = async (blocks: string, draft: string | null = null) =>
  (await client.query<{ id: string }>("INSERT INTO cms_pages (type, slug, locale, title, blocks, draft, version, status) VALUES ('page', 'accueil', 'fr', 'Accueil', $1, $2, 4, 'published') RETURNING id", [blocks, draft])).rows[0]!.id;
const etat = async (id: string) => {
  const { rows: [p] } = await client.query<{ version: number; titre: string }>("SELECT version, blocks->0->>'title' AS titre FROM cms_pages WHERE id = $1", [id]);
  const { rows: v } = await client.query<{ version: number }>('SELECT version FROM cms_page_versions WHERE page_id = $1', [id]);
  return { ...p!, versions: v.map((x) => x.version) };
};

describe('migration 0066 : navigation par besoin', () => {
  it('accueil et menu livrés : remplacés, version gardée ; le retour arrière les remet', async () => {
    const { accueil, menu } = await ancien();
    const id = await page(accueil);
    await client.query("INSERT INTO cms_menus (key, items) VALUES ('header', $1)", [menu]);
    await migrer();
    expect(await etat(id)).toEqual({ version: 5, titre: 'Un projet de cabinet, un seul endroit pour avancer.', versions: [5] });
    expect((await client.query("SELECT 1 FROM cms_menus WHERE key = 'header'")).rowCount).toBe(0);
    await annuler();
    expect((await etat(id)).titre).toBe('Tout le dentaire, connecté.');
    expect((await client.query("SELECT 1 FROM cms_menus WHERE key = 'header' AND items = $1::jsonb", [menu])).rowCount).toBe(1);
  });

  it('accueil modifié, ou livré avec un brouillon en cours : rien ne change, aucune version ajoutée', async () => {
    const { accueil } = await ancien();
    for (const [blocks, draft] of [[JSON.stringify([{ type: 'hero', title: 'Texte de l’équipe' }]), null], [accueil, '{"title":"Brouillon"}']] as const) {
      const id = await page(blocks, draft);
      await migrer();
      expect(await etat(id)).toMatchObject({ version: 4, versions: [] });
      await client.query('DELETE FROM cms_pages WHERE id = $1', [id]);
    }
  });
});
