import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { getSetting } from '../settings/settings.service.js';
import { QUARANTINE_DIR } from './stockage.lifecycle.js';

/**
 * Espace occupé (admin → Paramètres → Stockage, #39) : par dossier (rubrique) et par zone, gain de l'optimisation des
 * documents, quarantaine. Mesuré sur le disque à la demande (mis en cache 10 minutes : le parcours coûte sur un gros stockage).
 */
export const adminStockageRouter = Router();
adminStockageRouter.use(requireAuth, requireRelation('can_manage_settings', () => PLATFORM));

type Usage = { zone: string; folder: string; files: number; bytes: number };
let cache: { at: number; value: unknown } | null = null;

async function walk(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const r = await walk(full);
      files += r.files;
      bytes += r.bytes;
    } else if (e.isFile()) {
      files++;
      bytes += (await stat(full)).size;
    }
  }
  return { files, bytes };
}

export async function storageUsage() {
  const root = path.resolve(env.STORAGE_LOCAL_ROOT);
  const folders: Usage[] = [];
  for (const zone of ['public', 'private', QUARANTINE_DIR]) {
    for (const e of await readdir(path.join(root, zone), { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory()) continue;
      folders.push({ zone, folder: e.name, ...(await walk(path.join(root, zone, e.name))) });
    }
  }
  const [docs] = (
    await db.execute<{ n: number; original: string | null; stored: string | null; shared: number }>(sql`
      select count(*)::int as n, sum(coalesce(original_bytes, size_bytes))::bigint as original,
        (select sum(b)::bigint from (select distinct on (storage_key) coalesce(stored_bytes, size_bytes) as b from documents) s) as stored,
        (count(*) - count(distinct storage_key))::int as shared
      from documents`)
  ).rows;
  const total = (zone: string) => folders.filter((f) => f.zone === zone).reduce((s, f) => s + f.bytes, 0);
  return {
    measuredAt: new Date().toISOString(),
    totals: { public: total('public'), private: total('private'), quarantine: total(QUARANTINE_DIR) },
    folders: folders.sort((a, b) => b.bytes - a.bytes),
    documents: { count: docs?.n ?? 0, originalBytes: Number(docs?.original ?? 0), storedBytes: Number(docs?.stored ?? 0), sharedFiles: docs?.shared ?? 0 },
  };
}

adminStockageRouter.get('/usage', async (req, res) => {
  if (!cache || Date.now() - cache.at > 10 * 60_000 || req.query.refresh === '1') cache = { at: Date.now(), value: await storageUsage() };
  res.json(cache.value);
});

/** Limites d'envoi publiques (Mo) : le site affiche et vérifie les mêmes limites que l'API (réglées dans l'admin). */
export const publicUploadsRouter = Router();
publicUploadsRouter.get('/limits', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json(await getSetting(db, 'storage.limits'));
});
