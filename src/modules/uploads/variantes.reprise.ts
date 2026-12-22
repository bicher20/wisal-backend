/**
 * Variantes de largeur des photos déjà stockées (L-IMG-VARIANTES, 22/12/2026) : script idempotent lancé à la demande
 * (scripts/images-variantes.ts), jamais automatiquement en production.
 *
 * Cible : photos d'annonces (listing_photos) et images de la médiathèque (media_assets) dont `variants` est vide (null).
 * Pour chacune : la grande taille <clé>-lg.webp est relue, les variantes manquantes (-w480/-w960/-w1600 en WebP et AVIF,
 * -lg.avif) sont écrites, puis la colonne `variants` est renseignée. Une ligne déjà renseignée n'est jamais retraitée :
 * un second passage ne change rien. Si l'écriture s'interrompt, la ligne reste à null et sera reprise au passage suivant
 * (les fichiers déjà écrits sont simplement réécrits). Les fichiers -lg.webp et -sm.webp ne sont jamais modifiés.
 * Source : la grande taille WebP (l'original n'est jamais conservé) ; les variantes sont plus petites, la perte est
 * invisible à ces tailles. À lancer hors des heures d'envoi : un remplacement de média pendant le passage pourrait
 * voir ses variantes réécrites depuis l'ancienne image (relancer alors le remplacement).
 */
import { and, eq, isNull } from 'drizzle-orm';
import sharp from 'sharp';
import type { Db } from '../../db/client.js';
import { listingPhotos, mediaAssets } from '../../db/schema.js';
import type { StorageDriver } from '../../shared/storage/storage.js';
import { logger } from '../../shared/utils/logger.js';
import { getSetting } from '../settings/settings.service.js';
import { encodeWidthVariants, type VariantInfo } from './images.js';

export type VariantesReport = {
  listingPhotos: { pending: number; done: number; missing: number; failed: number };
  media: { pending: number; done: number; missing: number; failed: number };
  /** Octets écrits (variantes) ; en simulation, estimés en encodant sans écrire. */
  bytesWritten: number;
};

async function readAll(store: StorageDriver, key: string): Promise<Buffer | null> {
  if (!(await store.exists('public', key))) return null;
  const chunks: Buffer[] = [];
  for await (const c of await store.get('public', key)) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** Variantes d'une photo depuis sa grande taille ; null si le fichier manque. */
async function variantsFromLarge(store: StorageDriver, key: string, quality: number, apply: boolean) {
  const buf = await readAll(store, `${key}-lg.webp`);
  if (!buf) return null;
  const raw = await sharp(buf, { failOn: 'error' }).raw().toBuffer({ resolveWithObject: true });
  const v = await encodeWidthVariants(raw, quality);
  if (apply) for (const x of v.variants) await store.put('public', `${key}${x.file}`, x.data, `image/${x.format}`);
  return { info: v.variantInfo, bytes: v.variants.reduce((s, x) => s + x.data.length, 0) };
}

/**
 * `apply` faux : simulation (rien n'est écrit, ni fichier ni base). `limit` : nombre maximal de photos traitées par
 * catégorie (passages progressifs sur un gros stockage).
 */
export async function repriseVariantes(db: Db, store: StorageDriver, opts: { apply: boolean; limit?: number | undefined }): Promise<VariantesReport> {
  const { quality } = await getSetting(db, 'storage.images');
  const rep: VariantesReport = { listingPhotos: { pending: 0, done: 0, missing: 0, failed: 0 }, media: { pending: 0, done: 0, missing: 0, failed: 0 }, bytesWritten: 0 };
  const limit = opts.limit ?? Number.MAX_SAFE_INTEGER;

  const run = async (rows: { id: string; key: string }[], counters: VariantesReport['media'], save: (id: string, info: VariantInfo) => Promise<void>) => {
    counters.pending = rows.length;
    for (const r of rows.slice(0, limit)) {
      try {
        const v = await variantsFromLarge(store, r.key, quality, opts.apply);
        if (!v) {
          counters.missing++;
          continue;
        }
        if (opts.apply) await save(r.id, v.info);
        rep.bytesWritten += v.bytes;
        counters.done++;
      } catch (err) {
        counters.failed++;
        logger.warn({ err, key: r.key }, 'Variantes : photo illisible, laissée telle quelle');
      }
    }
  };

  const photos = await db.select({ id: listingPhotos.id, key: listingPhotos.storageKey }).from(listingPhotos).where(isNull(listingPhotos.variants));
  await run(photos, rep.listingPhotos, async (id, info) => {
    await db.update(listingPhotos).set({ variants: info }).where(and(eq(listingPhotos.id, id), isNull(listingPhotos.variants)));
  });
  const media = await db.select({ id: mediaAssets.id, key: mediaAssets.key }).from(mediaAssets).where(and(eq(mediaAssets.kind, 'image'), isNull(mediaAssets.variants)));
  await run(media, rep.media, async (id, info) => {
    await db.update(mediaAssets).set({ variants: info }).where(and(eq(mediaAssets.id, id), isNull(mediaAssets.variants)));
  });
  return rep;
}
