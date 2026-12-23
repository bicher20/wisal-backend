/**
 * Reprise des fichiers existants (stockage léger) : script idempotent et relançable (scripts/stockage-reprise.ts).
 * Un fichier n'est retraité que si une règle actuelle n'est pas respectée ; un second passage ne change donc rien.
 * - Photos (*-lg.webp) : plus grand côté au-dessus du réglage → réduites, avec leurs variantes et leur ligne en base ; une
 *   ligne dont la largeur ne correspond plus au fichier (passage interrompu) est réparée ; métadonnées EXIF/XMP/ICC → retirées SANS
 *   réencodage (suppression des blocs du conteneur WebP) ; vignette (*-sm.webp) absente → régénérée depuis la grande taille
 *   (restauration d'une sauvegarde qui exclut les vignettes).
 * - Documents d'avant le stockage léger (stored_bytes vide) : optimisés comme un nouvel envoi (PDF, scans, 3D), puis
 *   marqués traités ; documents identiques (même empreinte) regroupés sur un seul fichier.
 * Les originaux ne sont jamais perdus en cas d'échec : écriture atomique, ancien fichier effacé seulement après la mise à jour.
 */
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, isNull, sql } from 'drizzle-orm';
import sharp from 'sharp';
import type { Db } from '../../db/client.js';
import { documents, labProfilePhotos, listingPhotos, mediaAssets, productPhotos, proPhotos, supplyProductImages } from '../../db/schema.js';
import { LocalStorageDriver } from '../../shared/storage/storage.js';
import { logger } from '../../shared/utils/logger.js';
import { stripWebpMetadata } from '../../shared/utils/metadonnees-image.js';
import { pourFichiersLibres, verrouillerFichier } from '../documents/documents.service.js';
import { optimizeDocument, type Optimized } from '../documents/optimize.js';
import { getSetting } from '../settings/settings.service.js';
import { encodeVariants, putImage, variantFileKeys } from '../uploads/images.js';

export { stripWebpMetadata };

async function listFiles(dir: string, base: string, out: string[]) {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await listFiles(full, base, out);
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
}

/** Ligne en base d'une photo : table, dimensions et variantes annoncées au site. */
type LignePhoto = { width: number | null; variants?: { widths: number[]; avif: boolean } | null; table: 'variantes' | 'simple' };

const TABLES_SIMPLES = [productPhotos, proPhotos, labProfilePhotos, supplyProductImages] as const;

async function lignePhoto(db: Db, key: string): Promise<LignePhoto | null> {
  const [l] = await db.select({ width: listingPhotos.width, variants: listingPhotos.variants }).from(listingPhotos).where(eq(listingPhotos.storageKey, key)).limit(1);
  if (l) return { ...l, table: 'variantes' };
  const [m] = await db.select({ width: mediaAssets.width, variants: mediaAssets.variants }).from(mediaAssets).where(eq(mediaAssets.key, key)).limit(1);
  if (m) return { ...m, table: 'variantes' };
  for (const t of TABLES_SIMPLES) {
    const [r] = await db.select({ width: t.width }).from(t).where(eq(t.storageKey, key)).limit(1);
    if (r) return { ...r, table: 'simple' };
  }
  return null;
}

async function majLignePhoto(db: Db, key: string, v: { width: number; height: number; variants: { widths: number[]; avif: boolean } | null; bytes: number }) {
  const dims = { width: v.width, height: v.height };
  await db.update(listingPhotos).set({ ...dims, variants: v.variants }).where(eq(listingPhotos.storageKey, key));
  // Version augmentée : l'adresse change, les caches d'un an ne gardent pas l'ancien fichier
  await db.update(mediaAssets).set({ ...dims, variants: v.variants, bytes: v.bytes, version: sql`${mediaAssets.version} + 1` }).where(eq(mediaAssets.key, key));
  for (const t of TABLES_SIMPLES) await db.update(t).set(dims).where(eq(t.storageKey, key));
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

  /** Efface les fichiers que plus aucun document ne cite, sous le verrou de chacun (A11-16) : l'API peut être en marche. */
  const effacerLibres = (keys: string[]) => pourFichiersLibres(db, keys, (k) => storage.delete('private', k));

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
      const ligne = await lignePhoto(db, key);
      // Passage précédent interrompu entre les fichiers et la base : tout est refait à partir de la grande taille
      const decalee = ligne !== null && ligne.width !== null && ligne.width !== meta.width;
      if (tooBig || decalee) {
        const v = await encodeVariants(sharp(buf), imgOpts, { widths: Boolean(ligne?.variants) });
        large = v.large;
        rep.images.resized++;
        if (opts.apply) {
          await putImage(storage, key, v);
          await majLignePhoto(db, key, { width: v.width, height: v.height, variants: ligne?.variants ? v.variantInfo : null, bytes: v.large.length });
          // Variantes de l'ancienne taille, plus annoncées par la base
          const ecrits = new Set(v.variants.map((x) => `${key}${x.file}`));
          for (const k of variantFileKeys(key)) if (!ecrits.has(k)) await storage.delete('public', k);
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
    let opt: Optimized;
    try {
      opt = await optimizeDocument(original, ext, docOpts);
    } catch (err) {
      logger.warn({ err, documentId: d.id }, 'Reprise : image illisible, laissée telle quelle');
      rep.documents.bytesAfter += original.length;
      continue;
    }
    rep.documents.bytesAfter += opt.data.length;
    if (opt.changed) rep.documents.optimized++;
    rep.changes++; // ligne marquée traitée (stored_bytes renseigné), même sans gain
    if (!opts.apply) continue;
    if (!opt.changed) {
      // Taille réelle du fichier, pas celle de la ligne : elle a pu rester fausse après une interruption de l'ancien script
      const poids = d.encoding === 'br' ? { storedBytes: original.length } : { storedBytes: original.length, sizeBytes: original.length };
      await db.update(documents).set({ ...poids, originalBytes: d.sizeBytes }).where(eq(documents.storageKey, d.storageKey));
      continue;
    }
    // Nouvelle clé, puis base, puis ancien fichier : une interruption laisse toujours la ligne et son fichier d'accord
    // (le fichier en trop éventuel est repris par le ménage des orphelins)
    const newKey = `${d.storageKey.slice(0, d.storageKey.lastIndexOf('/') + 1)}${randomUUID()}.${ext}${opt.encoding === 'br' ? '.br' : ''}`;
    await storage.put('private', newKey, opt.data, d.mime);
    await db
      .update(documents)
      .set({ storageKey: newKey, encoding: opt.encoding, storedBytes: opt.data.length, originalBytes: original.length, sizeBytes: opt.encoding === 'br' ? original.length : opt.data.length })
      .where(eq(documents.storageKey, d.storageKey));
    // Sous le verrou du fichier : gardé si un envoi identique vient de s'y rattacher, ou si la ligne a disparu entre-temps
    await effacerLibres([d.storageKey, newKey]);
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
      if (!ref) continue;
      for (const k of drop) {
        const [old] = await db.select({ b: documents.storedBytes }).from(documents).where(eq(documents.storageKey, k)).limit(1);
        rep.documents.bytesAfter -= old?.b ?? 0;
        await db.transaction(async (tx) => {
          await verrouillerFichier(tx, keep);
          if (!(await storage.exists('private', keep))) return; // fichier commun effacé entre-temps : la copie reste
          await tx
            .update(documents)
            .set({ storageKey: keep, encoding: ref.encoding, storedBytes: ref.storedBytes, sizeBytes: ref.sizeBytes })
            .where(and(eq(documents.storageKey, k), eq(documents.sha256, g.sha256)));
        });
      }
      await effacerLibres(drop);
    }
  }
  return rep;
}
