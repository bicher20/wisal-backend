import { readFile } from 'node:fs/promises';
import { db, pool } from '../src/db/client.js';
import { refreshCache } from '../src/modules/taxonomy/taxonomy.service.js';

/** Vocabulaire et taxonomie par défaut (les migrations 0033 et 0035 rejouées sur une même connexion). */
export async function seedVocabulary() {
  const client = await pool.connect();
  try {
    for (const file of ['drizzle/0033_tags_reprise.sql', 'drizzle/0035_taxonomy_reprise.sql']) {
      const statements = (await readFile(file, 'utf8')).split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      await client.query('begin');
      for (const st of statements) await client.query(st.replace(/^CREATE FUNCTION/gm, 'CREATE OR REPLACE FUNCTION'));
      await client.query('commit');
    }
  } finally {
    client.release();
  }
  await refreshCache(db);
}

