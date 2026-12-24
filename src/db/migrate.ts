import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from './client.js';
import { refuserFautives } from './durcissement.js';
import { verifierJournalMigrations } from './migrations.controle.js';

/** Applique les migrations versionnées (dossier drizzle/). Lancé avant chaque démarrage en production. */
export async function runMigrations(): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/db → ../../drizzle ; dist/src/db → ../../../drizzle
  const candidates = [path.resolve(here, '../../drizzle'), path.resolve(here, '../../../drizzle')];
  const { existsSync } = await import('node:fs');
  const folder = candidates.find((p) => existsSync(path.join(p, 'meta/_journal.json')));
  if (!folder) throw new Error('Dossier des migrations introuvable');
  await verifierJournalMigrations(db, folder);
  await refuserFautives(db);
  await migrate(db, { migrationsFolder: folder });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations()
    .then(() => pool.end())
    .catch(async (err) => {
      process.stderr.write(`Échec des migrations : ${err}\n`);
      await pool.end();
      process.exit(1);
    });
}
