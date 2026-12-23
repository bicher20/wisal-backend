import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { logger } from '../shared/utils/logger.js';
import type { Db } from './client.js';

type Entry = { tag: string; when: number };

/**
 * Contrôle du journal des migrations avant de les appliquer (A08-3). Drizzle ne compare que la date de la dernière migration
 * appliquée : une migration plus ancienne, retirée du journal par un retour arrière partiel, ne serait jamais rejouée et le
 * démarrage dirait pourtant « OK ». Ici, il s'arrête et nomme les migrations absentes.
 * Des lignes en plus (image de l'API plus ancienne que la base) restent acceptées. Un fichier modifié après son application
 * est seulement signalé : la base ne permet pas de savoir si la différence compte.
 */
export async function verifierJournalMigrations(db: Db, folder: string): Promise<void> {
  const [table] = (await db.execute<{ t: string | null }>(sql`select to_regclass('drizzle.__drizzle_migrations')::text as t`)).rows;
  if (!table?.t) return;
  const rows = (await db.execute<{ hash: string; created_at: string }>(sql`select hash, created_at from drizzle.__drizzle_migrations`)).rows;
  if (!rows.length) return;
  const hashes = new Map(rows.map((r) => [Number(r.created_at), r.hash]));
  const last = Math.max(...hashes.keys());
  const { entries } = JSON.parse(await readFile(path.join(folder, 'meta/_journal.json'), 'utf8')) as { entries: Entry[] };
  const due = entries.filter((e) => e.when <= last);
  const missing = due.filter((e) => !hashes.has(e.when)).map((e) => e.tag);
  if (missing.length)
    throw new Error(`Journal des migrations incomplet : ${missing.join(', ')} absente(s) alors qu’une migration plus récente est appliquée. Elles ne seraient jamais rejouées et le schéma ne correspondrait pas au code. Restaurez une sauvegarde complète (docs/09-deploiement.md), ou remettez le schéma puis ces lignes du journal à la main.`);

  const changed: string[] = [];
  for (const e of due) {
    const text = await readFile(path.join(folder, `${e.tag}.sql`), 'utf8');
    // Fins de ligne Windows ou Unix : même migration
    const lf = text.replace(/\r\n/g, '\n');
    const known = [lf, lf.replace(/\n/g, '\r\n')].map((t) => createHash('sha256').update(t).digest('hex'));
    if (!known.includes(hashes.get(e.when)!)) changed.push(e.tag);
  }
  if (changed.length) logger.warn({ migrations: changed }, 'Migrations modifiées depuis leur application : vérifier que le schéma correspond au code');
}
