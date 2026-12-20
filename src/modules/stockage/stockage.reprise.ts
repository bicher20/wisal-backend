/**
 * Reprise des fichiers existants (stockage léger) : script idempotent et relançable (scripts/stockage-reprise.ts).
 * Un fichier n'est retraité que si une règle actuelle n'est pas respectée ; un second passage ne change donc rien.
 * - Photos (*-lg.webp) : plus grand côté au-dessus du réglage → réduites ; métadonnées EXIF/XMP/ICC → retirées SANS
 *   réencodage (suppression des blocs du conteneur WebP) ; vignette (*-sm.webp) absente → régénérée depuis la grande taille
 *   (restauration d'une sauvegarde qui exclut les vignettes).
 * - Documents d'avant le stockage léger (stored_bytes vide) : optimisés comme un nouvel envoi (PDF, scans, 3D), puis
 *   marqués traités ; documents identiques (même empreinte) regroupés sur un seul fichier.
 * Les originaux ne sont jamais perdus en cas d'échec : écriture atomique, ancien fichier effacé seulement après la mise à jour.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, isNull, sql } from 'drizzle-orm';
import sharp from 'sharp';
import type { Db } from '../../db/client.js';
import { documents } from '../../db/schema.js';
import { LocalStorageDriver } from '../../shared/storage/storage.js';
import { logger } from '../../shared/utils/logger.js';
import { optimizeDocument } from '../documents/optimize.js';
import { getSetting } from '../settings/settings.service.js';
import { encodeVariants } from '../uploads/images.js';

const META_CHUNKS = new Set(['EXIF', 'XMP ', 'ICCP']);

/** Retire les blocs EXIF, XMP et ICC d'un WebP sans toucher à l'image (aucune perte). Null si rien à retirer. */
export function stripWebpMetadata(buf: Buffer): Buffer | null {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const kept: Buffer[] = [];
  let removed = false;
  let i = 12;
  while (i + 8 <= buf.length) {
    const id = buf.toString('latin1', i, i + 4);
    const size = buf.readUInt32LE(i + 4);
    const end = Math.min(buf.length, i + 8 + size + (size % 2));
    if (META_CHUNKS.has(id)) removed = true;
    else kept.push(buf.subarray(i, end));
    i = end;
  }
  if (!removed) return null;
  const body = Buffer.concat(kept.map((c) => (c.toString('latin1', 0, 4) === 'VP8X' ? Buffer.concat([c.subarray(0, 8), Buffer.from([c[8]! & ~(0x20 | 0x08 | 0x04)]), c.subarray(9)]) : c)));
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

async function listFiles(dir: string, base: string, out: string[]) {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await listFiles(full, base, out);
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
}

export type RepriseReport = {
  images: { scanned: number; resized: number; stripped: number; thumbsRebuilt: number; bytesBefore: number; bytesAfter: number };
  documents: { scanned: number; optimized: number; deduplicated: number; bytesBefore: number; bytesAfter: number };
  changes: number;
};

export async function reprise(db: Db, opts: { root: string; apply: boolean }): Promise<RepriseReport> {
  // Pilote dédié à la racine donnée (en production : STORAGE_LOCAL_ROOT, la même que l'API)
  const storage = new LocalStorageDriver(opts.root);
  const imgOpts = await getSetting(db, 'storage.images');
  const docOpts = await getSetting(db, 'storage.documents');
  const rep: RepriseReport = {
    images: { scanned: 0, resized: 0, stripped: 0, thumbsRebuilt: 0, bytesBefore: 0, bytesAfter: 0 },
    documents: { scanned: 0, optimized: 0, deduplicated: 0, bytesBefore: 0, bytesAfter: 0 },
    changes: 0,
  };

  // ---------------------------------------------------------------- Photos publiques
  const pub = path.join(opts.root, 'public');
  const all: string[] = [];
  await listFiles(pub, pub, all);
  const present = new Set(all);
  for (const rel of all.filter((f) => f.endsWith('-lg.webp'))) {
    const key = rel.slice(0, -'-lg.webp'.length);
    const buf = await readFile(path.join(pub, rel));
    rep.images.scanned++;
    rep.images.bytesBefore += buf.length;
    let large: Buffer = buf;
    try {
      const meta = await sharp(buf).metadata();
      const tooBig = Math.max(meta.width ?? 0, meta.height ?? 0) > imgOpts.maxPx;
      if (tooBig) {
        const v = await encodeVariants(sharp(buf), imgOpts);
        large = v.large;
        rep.images.resized++;
        if (opts.apply) {
          await storage.put('public', `${key}-lg.webp`, v.large, 'image/webp');
          await storage.put('public', `${key}-sm.webp`, v.small, 'image/webp');
        }
      } else {
        const stripped = stripWebpMetadata(buf);
        if (stripped) {
          large = stripped;
          rep.images.stripped++;
          if (opts.apply) await storage.put('public', `${key}-lg.webp`, stripped, 'image/webp');
        }
        if (!present.has(`${key}-sm.webp`)) {
          rep.images.thumbsRebuilt++;
          if (opts.apply) await storage.put('public', `${key}-sm.webp`, (await encodeVariants(sharp(buf), imgOpts)).small, 'image/webp');
        }
      }
    } catch (err) {
      logger.warn({ err, key }, 'Reprise : photo illisible, laissée telle quelle');
    }
    rep.images.bytesAfter += large.length;
  }
  rep.changes += rep.images.resized + rep.images.stripped + rep.images.thumbsRebuilt;

  // ---------------------------------------------------------------- Documents d'avant le stockage léger
  const legacy = await db.select().from(documents).where(isNull(documents.storedBytes));
  const seen = new Set<string>();
  for (const d of legacy) {
    if (seen.has(d.storageKey)) continue; // fichier partagé : traité une fois pour toutes ses lignes
    seen.add(d.storageKey);
    rep.documents.scanned++;
    rep.documents.bytesBefore += d.sizeBytes;
    if (!(await storage.exists('private', d.storageKey))) {
      rep.documents.bytesAfter += d.sizeBytes;
      continue;
    }
    const chunks: Buffer[] = [];
    for await (const c of await storage.get('private', d.storageKey)) chunks.push(c as Buffer);
    const original = Buffer.concat(chunks);
    const ext = d.storageKey.split('.').pop()!;
    const opt = await optimizeDocument(original, ext, docOpts);
    rep.documents.bytesAfter += opt.data.length;
    if (opt.changed) rep.documents.optimized++;
    rep.changes++; // ligne marquée traitée (stored_bytes renseigné), même sans gain
    if (!opts.apply) continue;
    if (!opt.changed) {
      await db.update(documents).set({ storedBytes: d.sizeBytes, originalBytes: d.sizeBytes }).where(eq(documents.storageKey, d.storageKey));
      continue;
    }
    const newKey = opt.encoding === 'br' ? `${d.storageKey}.br` : d.storageKey;
    await storage.put('private', newKey, opt.data, d.mime);
    await db
      .update(documents)
      .set({ storageKey: newKey, encoding: opt.encoding, storedBytes: opt.data.length, originalBytes: original.length, sizeBytes: opt.encoding === 'br' ? original.length : opt.data.length })
      .where(eq(documents.storageKey, d.storageKey));
    if (newKey !== d.storageKey) await storage.delete('private', d.storageKey);
  }

  // ---------------------------------------------------------------- Doublons : même fichier stocké plusieurs fois
  if (docOpts.dedupe) {
    const groups = await db.execute<{ sha256: string; mime: string; keys: string[] }>(sql`
      select sha256, mime, array_agg(distinct storage_key order by storage_key) as keys from documents
      group by sha256, mime having count(distinct storage_key) > 1`);
    for (const g of groups.rows) {
      let keep: string | undefined;
      for (const k of g.keys) if (!keep && (await storage.exists('private', k))) keep = k;
      if (!keep) continue;
      const drop = g.keys.filter((k) => k !== keep);
      rep.documents.deduplicated += drop.length;
      rep.changes += drop.length;
      if (!opts.apply) continue;
      const [ref] = await db.select().from(documents).where(eq(documents.storageKey, keep)).limit(1);
      for (const k of drop) {
        const [old] = await db.select({ b: documents.storedBytes }).from(documents).where(eq(documents.storageKey, k)).limit(1);
        rep.documents.bytesAfter -= old?.b ?? 0;
        await db
          .update(documents)
          .set({ storageKey: keep, encoding: ref!.encoding, storedBytes: ref!.storedBytes, sizeBytes: ref!.sizeBytes })
          .where(and(eq(documents.storageKey, k), eq(documents.sha256, g.sha256)));
      }
      for (const k of drop) await storage.delete('private', k);
    }
  }
  return rep;
}
