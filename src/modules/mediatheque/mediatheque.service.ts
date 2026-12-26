import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { adCampaigns, auditLogs, cmsPages, mediaAssets, settings } from '../../db/schema.js';
import { cmsTags, requestSiteRevalidation } from '../../shared/revalidate.js';
import { storage } from '../../shared/storage/storage.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { referencesUuids } from '../stockage/references.js';
import { imageFileKeys, processImage, publicVariants, putImage } from '../uploads/images.js';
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

type Fichier = { cle: string; data: Buffer; type: string };
type Infos = Pick<Asset, 'width' | 'height' | 'bytes' | 'durationS' | 'variants'>;

/** Traite (réencode) un envoi sans rien écrire : fichiers à enregistrer et caractéristiques pour la base. */
async function preparer(key: string, kind: 'image' | 'video', buffer: Buffer): Promise<{ fichiers: Fichier[]; infos: Infos }> {
  if (kind === 'video') {
    const v = await processVideo(buffer, (await getSetting(db, 'storage.limits')).videoMb * 1024 * 1024);
    return {
      fichiers: [
        { cle: `${key}.mp4`, data: v.mp4, type: 'video/mp4' },
        { cle: `${key}-poster.webp`, data: v.poster, type: 'image/webp' },
      ],
      infos: { width: v.width, height: v.height, bytes: v.mp4.length, durationS: v.durationS, variants: null },
    };
  }
  const img = await processImage(buffer, undefined, { widths: true });
  const fichiers: Fichier[] = [];
  await putImage({ put: async (_v, cle, data, type) => void fichiers.push({ cle, data, type }) }, key, img);
  return { fichiers, infos: { width: img.width, height: img.height, bytes: img.large.length, durationS: null, variants: img.variantInfo } };
}

async function lireFichier(cle: string): Promise<Buffer | null> {
  if (!(await storage.exists('public', cle))) return null;
  const morceaux: Buffer[] = [];
  for await (const m of await storage.get('public', cle)) morceaux.push(m as Buffer);
  return Buffer.concat(morceaux);
}

/** Provenance d'un média généré (studio visuel) : enregistrée avec le média pour la traçabilité. */
export type Provenance = Pick<typeof mediaAssets.$inferInsert, 'origine' | 'fournisseur' | 'modele' | 'prompt' | 'parametres' | 'droits'>;

/** Envoi d'une image ou d'une vidéo : traitée (réencodée), enregistrée dans la médiathèque. */
export async function uploadAsset(db: Db, buffer: Buffer, kind: 'image' | 'video', meta: { title?: string | undefined; alt?: string | undefined }, actorId: string, provenance?: Provenance) {
  const key = `cms/${randomUUID()}`;
  const { fichiers, infos } = await preparer(key, kind, buffer);
  let a: Asset | undefined;
  try {
    for (const f of fichiers) await storage.put('public', f.cle, f.data, f.type);
    [a] = await db
      .insert(mediaAssets)
      .values({ key, kind, title: meta.title?.trim() ?? '', alt: meta.alt?.trim() ?? '', ...infos, ...provenance, createdById: actorId })
      .returning();
  } catch (err) {
    await removeFiles({ key, kind });
    throw err;
  }
  await audit(db, { actorId, action: 'media.uploaded', targetType: 'media', targetId: a!.id, meta: { kind, key, origine: a!.origine } });
  return { id: a!.id, ...publicView(a!) };
}

// ------------------------------------------------------------------ Utilisations

/** Où une page cite un média : version en ligne, brouillon enregistré, version de l'historique (restaurable). */
export type LieuUsage = 'en_ligne' | 'brouillon' | 'version';

/**
 * Pages (en ligne, brouillon, versions restaurables), réglages et publicités qui utilisent un média. Une page compte une
 * fois, quel que soit le nombre d'endroits ; `lieux` les précise.
 */
export async function usagesOf(db: DbOrTx, key: string) {
  const cite = (col: SQL | { getSQL: () => SQL }) => sql<boolean>`position(${key} in coalesce(${col}::text, '')) > 0`;
  const enLigne = sql<boolean>`(${cite(cmsPages.coverKey)} or ${cite(cmsPages.blocks)} or ${cite(cmsPages.seo)})`;
  const brouillon = cite(cmsPages.draft);
  // Alias écrits à la main : Drizzle n'écrit pas le nom de table des colonnes dans une sous-requête corrélée
  const version = sql<boolean>`exists (select 1 from cms_page_versions v where v.page_id = cms_pages.id and position(${key} in v.snapshot::text) > 0)`;
  const rows = await db
    .select({ id: cmsPages.id, type: cmsPages.type, slug: cmsPages.slug, locale: cmsPages.locale, title: cmsPages.title, status: cmsPages.status, enLigne, brouillon, version })
    .from(cmsPages)
    .where(or(enLigne, brouillon, version));
  const pages = rows.map(({ enLigne: l, brouillon: b, version: v, ...p }) => ({ ...p, lieux: [...(l ? ['en_ligne'] : []), ...(b ? ['brouillon'] : []), ...(v ? ['version'] : [])] as LieuUsage[] }));
  const sets = await db.select({ key: settings.key }).from(settings).where(cite(settings.value));
  const publicites = await db.select({ id: adCampaigns.id, title: adCampaigns.title }).from(adCampaigns).where(eq(adCampaigns.imageKey, key));
  return { pages, settings: sets.map((s) => s.key), publicites, count: pages.length + sets.length + publicites.length };
}

/** Nombre d'utilisations de chaque clé, compté comme `usagesOf` (une requête par table). */
async function usageCounts(db: DbOrTx, keys: string[]): Promise<Map<string, number>> {
  const counts = new Map(keys.map((k) => [k, 0]));
  if (!keys.length) return counts;
  const pages = await db.select({ id: cmsPages.id, text: sql<string>`concat_ws(' ', ${cmsPages.coverKey}, ${cmsPages.blocks}::text, ${cmsPages.seo}::text, ${cmsPages.draft}::text)` }).from(cmsPages);
  // Clés seulement : les 30 versions de chaque page ne sont pas chargées en entier
  const versions = await db.execute<{ id: string; k: string }>(sql`select distinct v.page_id as id, m[1] as k from cms_page_versions v, lateral regexp_matches(v.snapshot::text, '(cms/[0-9a-f-]{36})', 'g') m`);
  const parPage = new Map(pages.map((p) => [p.id, new Set(p.text.match(MEDIA_KEY_RE) ?? [])]));
  for (const v of versions.rows) parPage.get(v.id)?.add(v.k);
  const sets = await db.select({ text: sql<string>`${settings.value}::text` }).from(settings);
  const ads = await db.select({ k: adCampaigns.imageKey }).from(adCampaigns);
  for (const cites of [...parPage.values(), ...sets.map((x) => new Set(x.text.match(MEDIA_KEY_RE) ?? [])), ...ads.map((x) => new Set(x.k ? [x.k] : []))]) {
    for (const k of cites) if (counts.has(k)) counts.set(k, counts.get(k)! + 1);
  }
  return counts;
}

/**
 * Dernier contrôle avant un effacement définitif (A10-3) : toute autre table qui cite le média le garde (e-mail,
 * lettre d'information, menu, texte modifiable, rubrique future…), même si `usagesOf` ne la connaît pas.
 */
async function citesAilleurs(db: DbOrTx, assets: Pick<Asset, 'key'>[]): Promise<Set<string>> {
  const uuidDe = (key: string) => key.slice('cms/'.length);
  const refs = await referencesUuids(db, assets.map((a) => uuidDe(a.key)), ['media_assets', 'visuel_generations']);
  return new Set(assets.filter((a) => refs.has(uuidDe(a.key))).map((a) => a.key));
}

const cles = (...valeurs: unknown[]) => new Set(JSON.stringify(valeurs).match(MEDIA_KEY_RE) ?? []);

/**
 * À appeler dans la transaction qui enregistre un contenu (page, brouillon, publicité), avant de l'écrire : les médias qu'il cite ne
 * peuvent plus être supprimés jusqu'à sa validation, et la suppression voit ensuite le contenu enregistré. Un média choisi dans
 * l'éditeur mais supprimé depuis est refusé au lieu de laisser une image cassée ; `avant` : contenu actuel, dont les médias déjà
 * absents n'empêchent pas une correction.
 */
export async function retenirMedias(tx: DbOrTx, apres: unknown, avant: unknown = null): Promise<void> {
  const cites = [...cles(apres)];
  if (!cites.length) return;
  const gardes = new Set((await tx.select({ key: mediaAssets.key }).from(mediaAssets).where(inArray(mediaAssets.key, cites)).orderBy(asc(mediaAssets.id)).for('share')).map((r) => r.key));
  const deja = cles(avant);
  const absents = cites.filter((k) => !gardes.has(k) && !deja.has(k));
  if (!absents.length) return;
  const liste = sql`array[${sql.join(absents.map((k) => sql`${k}`), sql`, `)}]::text[]`;
  const [supprime] = await tx.select({ id: auditLogs.id }).from(auditLogs).where(and(eq(auditLogs.targetType, 'media'), inArray(auditLogs.action, ['media.deleted', 'media.cleanup']), or(sql`${auditLogs.meta}->>'key' = any(${liste})`, sql`${auditLogs.meta}->'keys' ?| ${liste}`))).limit(1);
  if (supprime) throw AppError.conflict('MEDIA_GONE', 'Une image ou une vidéo choisie vient d’être supprimée de la médiathèque : choisissez-en une autre avant d’enregistrer.');
}

// ------------------------------------------------------------------ Médiathèque (admin)

export async function listAssets(db: Db, f: { key?: string | undefined; q?: string | undefined; kind?: 'image' | 'video' | undefined; unused?: boolean | undefined; page: number; perPage: number }) {
  const where: SQL[] = [];
  if (f.key) where.push(eq(mediaAssets.key, f.key));
  if (f.kind) where.push(eq(mediaAssets.kind, f.kind));
  if (f.q) where.push(or(ilike(mediaAssets.title, `%${likeEscape(f.q)}%`), ilike(mediaAssets.alt, `%${likeEscape(f.q)}%`))!);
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
  const tags = u.pages.filter((p) => p.status === 'published' && p.lieux.includes('en_ligne')).flatMap(cmsTags);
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

/**
 * Remplacement partout : le nouveau fichier prend la place de l'ancien (même clé), version incrémentée.
 * Tous les fichiers sont écrits avant de changer la base, et les variantes en trop retirées seulement après (A11-7) : une
 * adresse annoncée existe toujours. Écriture en échec : les fichiers déjà remplacés sont remis. Deux remplacements du même
 * média passent l'un après l'autre (ligne verrouillée).
 */
export async function replaceAsset(db: Db, id: string, buffer: Buffer, actorId: string) {
  const a = await getAsset(db, id);
  const { fichiers, infos } = await preparer(a.key, a.kind, buffer);
  const u = await db.transaction(async (tx) => {
    const [courant] = await tx.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.id, id)).for('update');
    if (!courant) throw AppError.notFound('Média introuvable.');
    const anciens: { cle: string; data: Buffer | null }[] = [];
    try {
      for (const f of fichiers) {
        const data = await lireFichier(f.cle);
        await storage.put('public', f.cle, f.data, f.type); // écriture atomique : en échec, l'ancien fichier est intact
        anciens.push({ cle: f.cle, data });
      }
      const [r] = await tx.update(mediaAssets).set({ ...infos, version: sql`${mediaAssets.version} + 1` }).where(eq(mediaAssets.id, id)).returning();
      return r!;
    } catch (err) {
      for (const x of anciens) await (x.data ? storage.put('public', x.cle, x.data, 'application/octet-stream') : storage.delete('public', x.cle)).catch((e: unknown) => logger.error({ err: e, key: x.cle }, 'Média : ancien fichier non remis après un remplacement en échec'));
      throw err;
    }
  });
  const ecrits = new Set(fichiers.map((f) => f.cle));
  // Variantes que la nouvelle image n'a plus ; les sous-titres d'une vidéo restent en place
  for (const cle of files(a)) if (!ecrits.has(cle) && !cle.endsWith('.vtt')) await storage.delete('public', cle).catch((err: unknown) => logger.warn({ err, key: cle }, 'Ancienne variante non effacée'));
  await audit(db, { actorId, action: 'media.replaced', targetType: 'media', targetId: id, meta: { version: u.version } });
  await revalidateUsers(db, a.key);
  return publicView(u);
}

async function removeFiles(a: Pick<Asset, 'key' | 'kind'>) {
  for (const f of files(a)) await storage.delete('public', f).catch(() => undefined);
}

/** Suppression refusée tant que le média est utilisé (jamais d'image cassée sur le site). */
export async function deleteAsset(db: Db, id: string, actorId: string) {
  // Verrou d'abord : un contenu en cours d'enregistrement qui cite ce média est attendu, puis vu (`retenirMedias`)
  const a = await db.transaction(async (tx) => {
    await tx.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.id, id)).for('update');
    const asset = await getAsset(tx, id);
    await assertInutilise(tx, asset);
    await tx.delete(mediaAssets).where(eq(mediaAssets.id, id));
    await audit(tx, { actorId, action: 'media.deleted', targetType: 'media', targetId: id, meta: { key: asset.key } });
    return asset;
  });
  await removeFiles(a);
}

async function assertInutilise(db: DbOrTx, a: Asset): Promise<void> {
  const u = await usagesOf(db, a.key);
  const visibles = u.pages.filter((p) => p.lieux.some((l) => l !== 'version')).length;
  if (visibles) throw AppError.conflict('MEDIA_IN_USE', visibles > 1 ? fmt('Média utilisé ({n} pages) : retirez-le de ces pages ou remplacez-le.', { n: visibles }) : fmt('Média utilisé ({n} page) : retirez-le de ces pages ou remplacez-le.', { n: visibles }));
  if (u.publicites.length) throw AppError.conflict('MEDIA_IN_USE', fmt('Média utilisé par la publicité « {titre} » : changez son image ou remplacez le média.', { titre: u.publicites[0]!.title }));
  if (u.pages.length) throw AppError.conflict('MEDIA_IN_USE', fmt('Média cité par une ancienne version de la page « {titre} », encore restaurable : remplacez-le au lieu de le supprimer.', { titre: u.pages[0]!.title }));
  if (u.count || (await citesAilleurs(db, [a])).size) throw AppError.conflict('MEDIA_IN_USE', 'Média utilisé dans les réglages ou un autre contenu : retirez-le ou remplacez-le.');
}

/** Parmi ces médias, ceux que rien ne cite. */
async function inutilises(db: DbOrTx, rows: Asset[]): Promise<Asset[]> {
  const counts = await usageCounts(db, rows.map((r) => r.key));
  const candidats = rows.filter((r) => !counts.get(r.key));
  const ailleurs = await citesAilleurs(db, candidats);
  return candidats.filter((r) => !ailleurs.has(r.key));
}

/**
 * Ménage : médias inutilisés envoyés depuis plus de 24 h (un envoi en cours d'édition n'est jamais supprimé).
 * Même fonction pour le bouton de la médiathèque (équipe) et le ménage hebdomadaire du stockage (réglage
 * storage.retention.unusedMediaDays, acteur null) : un seul mécanisme.
 */
export async function cleanupUnused(db: Db, actorId: string | null, dryRun: boolean, olderThanMs = 24 * 3600_000) {
  let unused = await inutilises(db, await db.select().from(mediaAssets).where(lt(mediaAssets.createdAt, new Date(Date.now() - olderThanMs))));
  if (!dryRun && unused.length) {
    unused = await db.transaction(async (tx) => {
      // Recomptés sous verrou : un média cité par un contenu en cours d'enregistrement (`retenirMedias`) est passé, donc gardé
      const verrouilles = await tx.select().from(mediaAssets).where(inArray(mediaAssets.id, unused.map((r) => r.id))).orderBy(asc(mediaAssets.id)).for('update', { skipLocked: true });
      const libres = await inutilises(tx, verrouilles);
      if (!libres.length) return libres;
      await tx.delete(mediaAssets).where(inArray(mediaAssets.id, libres.map((r) => r.id)));
      await audit(tx, { actorId, action: 'media.cleanup', targetType: 'media', meta: { count: libres.length, bytes: libres.reduce((s, r) => s + r.bytes, 0), keys: libres.map((r) => r.key) } });
      return libres;
    });
    for (const a of unused) await removeFiles(a);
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
