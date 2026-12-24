import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from './client.js';
import { refuserFautives } from './durcissement.js';
import { logger } from '../shared/utils/logger.js';
import { verifierJournalMigrations } from './migrations.controle.js';

/** Attentes entre deux essais (ms) quand une autre transaction tient un verrou : environ une minute et demie en tout, délais compris. */
const ATTENTES = [2000, 5000, 10_000, 15_000, 20_000];
/** Verrou non obtenu dans le délai (55P03) ou interblocage (40P01) : PostgreSQL a tout annulé, la relance repart de zéro sans risque. */
const verrouRefuse = (err: unknown): boolean => {
  for (let e = err, i = 0; e instanceof Error && i < 4; e = e.cause, i++) if (['55P03', '40P01'].includes(String((e as { code?: unknown }).code))) return true;
  return false;
};

/**
 * Applique les migrations versionnées (dossier drizzle/). Lancé avant chaque démarrage en production. Toutes celles en attente sont dans UNE
 * transaction : le délai de verrou posé par la 0061 vaut jusqu'à sa fin, et un échec ne laisse rien d'appliqué à moitié.
 */
export async function runMigrations(attentes = ATTENTES): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/db → ../../drizzle ; dist/src/db → ../../../drizzle
  const candidates = [path.resolve(here, '../../drizzle'), path.resolve(here, '../../../drizzle')];
  const { existsSync } = await import('node:fs');
  const folder = candidates.find((p) => existsSync(path.join(p, 'meta/_journal.json')));
  if (!folder) throw new Error('Dossier des migrations introuvable');
  await verifierJournalMigrations(db, folder);
  await refuserFautives(db);
  for (let essai = 0; ; essai++) {
    try {
      return await migrate(db, { migrationsFolder: folder });
    } catch (err) {
      const attente = attentes[essai];
      if (!verrouRefuse(err)) throw err;
      if (attente === undefined) throw new Error('Migrations non appliquées, rien n’a été modifié : une autre transaction garde un verrou (sauvegarde, export, requête longue). Relancez une fois qu’elle est finie.', { cause: err });
      logger.warn({ err, essai: essai + 1, attenteMs: attente }, 'Migrations : verrou occupé, tout est annulé, nouvel essai');
      await new Promise((r) => setTimeout(r, attente));
    }
  }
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
