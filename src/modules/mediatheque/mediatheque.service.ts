import { randomUUID } from 'node:crypto';
import { and, desc, eq, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { cmsPages, mediaAssets, settings } from '../../db/schema.js';
import { cmsTags, requestSiteRevalidation } from '../../shared/revalidate.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { imageFileKeys, processImage, publicVariants, putImage, variantFileKeys } from '../uploads/images.js';
import { processVideo } from './video.js';
import { db } from '../../db/client.js';
import { getSetting } from '../settings/settings.service.js';
import { fmt } from '../../shared/utils/message.js';

type Asset = typeof mediaAssets.$inferSelect;
export const MEDIA_KEY_RE = /cms\/[0-9a-f-]{36}/g;

/** Fichiers d'un média dans le stockage public. */
const files = (a: Pick<Asset, 'key' | 'kind'>) => (a.kind === 'video' ? [`${a.key}.mp4`, `${a.key}-poster.webp`, `${a.key}.vtt`] : imageFileKeys(a.key));

/**
 * Adresses publiques d'un média (version en paramètre : un fichier remplacé change d'adresse, les caches suivent).
 * Vidéo : sous-titres WebVTT (`captions`) seulement s'il y en a, avec leur propre version.
 * Image : `variants` (champ additif du 22/12/2026), variantes de largeur, vide pour une image antérieure.
 */
export function mediaUrls(a: Pick<Asset, 'key' | 'kind' | 'version'> & Partial<Pick<Asset, 'variants' | 'width'>> & { captionsVersion?: number | null }) {
  const v = `?v=${a.version}`;
  if (a.kind !== 'video')
    return {
      large: storage.publicUrl(`${a.key}-lg.webp`) + v,
      small: storage.publicUrl(`${a.key}-sm.webp`) + v,
      variants: publicVariants(a.key, a.variants, a.width, (k) => storage.publicUrl(k), v),
    };
  return {
    video: storage.publicUrl(`${a.key}.mp4`) + v,
    poster: storage.publicUrl(`${a.key}-poster.webp`) + v,
    ...(a.captionsVersion && a.captionsVersion > 0 ? { captions: `${storage.publicUrl(`${a.key}.vtt`)}?v=${a.captionsVersion}` } : {}),
  };
}

function publicView(a: Asset) {
  return { key: a.key, kind: a.kind, alt: a.alt, focalX: a.focalX, focalY: a.focalY, width: a.width, height: a.height, durationS: a.durationS, version: a.version, ...mediaUrls(a) };
}
export type PublicMedia = ReturnType<typeof publicView>;

async function storeFiles(key: string, kind: 'image' | 'video', buffer: Buffer) {
  if (kind === 'video') {
    const v = await processVideo(buffer, (await getSetting(db, 'storage.limits')).videoMb * 1024 * 1024);
    await storage.put('public', `${key}.mp4`, v.mp4, 'video/mp4');
    await storage.put('public', `${key}-poster.webp`, v.poster, 'image/webp');
    return { width: v.width, height: v.height, bytes: v.mp4.length, durationS: v.durationS, variants: null };
  }
  const img = await processImage(buffer, undefined, { widths: true });
  // Remplacement à clé identique : les variantes de l'ancienne image (largeurs plus grandes) ne doivent pas survivre
  for (const k of variantFileKeys(key)) await storage.delete('public', k).catch(() => undefined);
  await putImage(storage, key, img);
  return { width: img.width, height: img.height, bytes: img.large.length, durationS: null, variants: img.variantInfo };
}

/** Provenance d'un média généré (studio visuel) : enregistrée avec le média pour la traçabilité. */
export type Provenance = Pick<typeof mediaAssets.$inferInsert, 'origine' | 'fournisseur' | 'modele' | 'prompt' | 'parametres' | 'droits'>;

/** Envoi d'une image ou d'une vidéo : traitée (réencodée), enregistrée dans la médiathèque. */
export async function uploadAsset(db: Db, buffer: Buffer, kind: 'image' | 'video', meta: { title?: string | undefined; alt?: string | undefined }, actorId: string, provenance?: Provenance) {
  const key = `cms/${randomUUID()}`;
  const info = await storeFiles(key, kind, buffer);
  const [a] = await db
    .insert(mediaAssets)
    .values({ key, kind, title: meta.title?.trim() ?? '', alt: meta.alt?.trim() ?? '', ...info, ...provenance, createdById: actorId })
    .returning();
  await audit(db, { actorId, action: 'media.uploaded', targetType: 'media', targetId: a!.id, meta: { kind, key, origine: a!.origine } });
  return { id: a!.id, ...publicView(a!) };
}

// ------------------------------------------------------------------ Utilisations

/** Pages et réglages qui utilisent un média (blocs, couverture, image de partage, réglages SEO). */
export async function usagesOf(db: DbOrTx, key: string) {
  const needle = `"${key}"`;
  const pages = await db
    .select({ id: cmsPages.id, type: cmsPages.type, slug: cmsPages.slug, locale: cmsPages.locale, title: cmsPages.title, status: cmsPages.status })
    .from(cmsPages)
    .where(or(eq(cmsPages.coverKey, key), sql`position(${needle} in ${cmsPages.blocks}::text) > 0`, sql`position(${needle} in ${cmsPages.seo}::text) > 0`));
  const sets = await db.select({ key: settings.key }).from(settings).where(sql`position(${needle} in ${settings.value}::text) > 0`);
  return { pages, settings: sets.map((s) => s.key), count: pages.length + sets.length };
}

/** Nombre d'utilisations de chaque clé (une requête par table). */
async function usageCounts(db: DbOrTx, keys: string[]): Promise<Map<string, number>> {
  const counts = new Map(keys.map((k) => [k, 0]));
  if (!keys.length) return counts;
  const rows = await db.select({ cover: cmsPages.coverKey, text: sql<string>`${cmsPages.blocks}::text || ${cmsPages.seo}::text` }).from(cmsPages);
  const sets = await db.select({ text: sql<string>`${settings.value}::text` }).from(settings);
  for (const r of [...rows.map((x) => ({ text: `${x.text}"${x.cover ?? ''}"` })), ...sets]) {
    for (const k of new Set(r.text.match(MEDIA_KEY_RE) ?? [])) if (counts.has(k)) counts.set(k, counts.get(k)! + 1);
  }
  return counts;
}

// ------------------------------------------------------------------ Médiathèque (admin)

export async function listAssets(db: Db, f: { key?: string | undefined; q?: string | undefined; kind?: 'image' | 'video' | undefined; unused?: boolean | undefined; page: number; perPage: number }) {
  const where: SQL[] = [];
  if (f.key) where.push(eq(mediaAssets.key, f.key));
  if (f.kind) where.push(eq(mediaAssets.kind, f.kind));
  if (f.q) where.push(or(ilike(mediaAssets.title, `%${f.q}%`), ilike(mediaAssets.alt, `%${f.q}%`))!);
  const rows = await db.select().from(mediaAssets).where(where.length ? and(...where) : undefined).orderBy(desc(mediaAssets.createdAt)).limit(1000);
  const counts = await usageCounts(db, rows.map((r) => r.key));
  const items = rows.map((r) => ({ id: r.id, title: r.title, bytes: r.bytes, createdAt: r.createdAt, origine: r.origine, usages: counts.get(r.key) ?? 0, ...publicView(r) })).filter((r) => f.unused === undefined || (r.usages === 0) === f.unused);
  return { total: items.length, items: items.slice((f.page - 1) * f.perPage, f.page * f.perPage) };
}

async function getAsset(db: DbOrTx, id: string) {
  const [a] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id));
  if (!a) throw AppError.notFound('Média introuvable.');
  return a;
}

export async function assetDetail(db: Db, id: string) {
  const a = await getAsset(db, id);
  return { id: a.id, title: a.title, bytes: a.bytes, createdAt: a.createdAt, createdById: a.createdById, origine: a.origine, fournisseur: a.fournisseur, modele: a.modele, prompt: a.prompt, droits: a.droits, ...publicView(a), usages: await usagesOf(db, a.key) };
}

/** Le site sert aussitôt la nouvelle version des pages qui utilisent ce média. */
async function revalidateUsers(db: DbOrTx, key: string) {
  const u = await usagesOf(db, key);
  const tags = u.pages.filter((p) => p.status === 'published').flatMap(cmsTags);
  if (u.settings.length) tags.push('seo-rubrics');
  await requestSiteRevalidation([...new Set(tags)]);
}

export async function updateAsset(db: Db, id: string, data: { title?: string | undefined; alt?: string | undefined; focalX?: number | undefined; focalY?: number | undefined }, actorId: string) {
  const a = await getAsset(db, id);
  const [u] = await db.update(mediaAssets).set(data).where(eq(mediaAssets.id, id)).returning();
  await audit(db, { actorId, action: 'media.updated', targetType: 'media', targetId: id, meta: data });
  await revalidateUsers(db, a.key);
  return publicView(u!);
}

/**
 * Sous-titres WebVTT d'une vidéo (voix off des vidéos de marque) : fichier `<clé>.vtt` à côté du MP4, version propre
 * (adresse changée à chaque envoi) ; les pages qui utilisent la vidéo sont revalidées. Les sous-titres restent en
 * place si la vidéo est remplacée (même texte, nouveau montage) : les retirer ou les renvoyer au besoin.
 * `captions_version` : > 0 = sous-titres publiés ; < 0 = retirés (dernière version gardée en négatif, pour qu'un nouvel
 * envoi ne réutilise jamais une adresse `?v=` déjà servie avec un cache d'un an) ; null = jamais envoyés.
 * Incrément fait par la base (deux envois simultanés n'obtiennent pas la même version).
 */
export async function setCaptions(db: Db, id: string, vtt: Buffer, actorId: string) {
  const a = await getAsset(db, id);
  if (a.kind !== 'video') throw AppError.badRequest('KIND_MISMATCH', 'Les sous-titres s’ajoutent à une vidéo.');
  await storage.put('public', `${a.key}.vtt`, vtt, 'text/vtt');
  const [u] = await db.update(mediaAssets).set({ captionsVersion: sql`abs(coalesce(${mediaAssets.captionsVersion}, 0)) + 1` }).where(eq(mediaAssets.id, id)).returning();
  await audit(db, { actorId, action: 'media.captions_set', targetType: 'media', targetId: id, meta: { version: u!.captionsVersion } });
  await revalidateUsers(db, a.key);
  return publicView(u!);
}

export async function removeCaptions(db: Db, id: string, actorId: string) {
  const a = await getAsset(db, id);
  if (!a.captionsVersion || a.captionsVersion < 0) return publicView(a);
  const [u] = await db.update(mediaAssets).set({ captionsVersion: -a.captionsVersion }).where(eq(mediaAssets.id, id)).returning();
  await storage.delete('public', `${a.key}.vtt`).catch(() => undefined);
  await audit(db, { actorId, action: 'media.captions_removed', targetType: 'media', targetId: id });
  await revalidateUsers(db, a.key);
  return publicView(u!);
}

/** Remplacement partout : le nouveau fichier prend la place de l'ancien (même clé), version incrémentée. */
export async function replaceAsset(db: Db, id: string, buffer: Buffer, actorId: string) {
  const a = await getAsset(db, id);
  const info = await storeFiles(a.key, a.kind, buffer);
  const [u] = await db.update(mediaAssets).set({ ...info, version: a.version + 1 }).where(eq(mediaAssets.id, id)).returning();
  await audit(db, { actorId, action: 'media.replaced', targetType: 'media', targetId: id, meta: { version: u!.version } });
  await revalidateUsers(db, a.key);
  return publicView(u!);
}

async function removeFiles(a: Pick<Asset, 'key' | 'kind'>) {
  for (const f of files(a)) await storage.delete('public', f).catch(() => undefined);
}

/** Suppression refusée tant que le média est utilisé (jamais d'image cassée sur le site). */
export async function deleteAsset(db: Db, id: string, actorId: string) {
  const a = await getAsset(db, id);
  const u = await usagesOf(db, a.key);
  if (u.count) throw AppError.conflict('MEDIA_IN_USE', u.count > 1 ? fmt('Média utilisé ({n} pages) : retirez-le de ces pages ou remplacez-le.', { n: u.count }) : fmt('Média utilisé ({n} page) : retirez-le de ces pages ou remplacez-le.', { n: u.count }));
  await db.delete(mediaAssets).where(eq(mediaAssets.id, id));
  await removeFiles(a);
  await audit(db, { actorId, action: 'media.deleted', targetType: 'media', targetId: id, meta: { key: a.key } });
}

/**
 * Ménage : médias inutilisés envoyés depuis plus de 24 h (un envoi en cours d'édition n'est jamais supprimé).
 * Même fonction pour le bouton de la médiathèque (équipe) et le ménage hebdomadaire du stockage (réglage
 * storage.retention.unusedMediaDays, acteur null) : un seul mécanisme.
 */
export async function cleanupUnused(db: Db, actorId: string | null, dryRun: boolean, olderThanMs = 24 * 3600_000) {
  const rows = await db.select().from(mediaAssets).where(lt(mediaAssets.createdAt, new Date(Date.now() - olderThanMs)));
  const counts = await usageCounts(db, rows.map((r) => r.key));
  const unused = rows.filter((r) => !counts.get(r.key));
  if (!dryRun && unused.length) {
    await db.delete(mediaAssets).where(inArray(mediaAssets.id, unused.map((r) => r.id)));
    for (const a of unused) await removeFiles(a);
    await audit(db, { actorId, action: 'media.cleanup', targetType: 'media', meta: { count: unused.length, bytes: unused.reduce((s, r) => s + r.bytes, 0) } });
  }
  return { count: unused.length, bytes: unused.reduce((s, r) => s + r.bytes, 0), items: unused.map((r) => ({ id: r.id, title: r.title, kind: r.kind, ...mediaUrls(r) })) };
}

// ------------------------------------------------------------------ Lecture publique (pages du CMS)

/** Médias cités dans une page (blocs, couverture, partage) : texte alternatif, point focal, version, adresses. */
export async function mediaFor(db: DbOrTx, ...values: unknown[]): Promise<Record<string, PublicMedia>> {
  const keys = [...new Set(JSON.stringify(values).match(MEDIA_KEY_RE) ?? [])];
  if (!keys.length) return {};
  const rows = await db.select().from(mediaAssets).where(inArray(mediaAssets.key, keys));
  return Object.fromEntries(rows.map((r) => [r.key, publicView(r)]));
}
