import { fileTypeFromBuffer } from 'file-type';
import sharp, { type OutputInfo, type Sharp } from 'sharp';
import { db } from '../../db/client.js';
import { AppError } from '../../shared/utils/AppError.js';
import { AttenteDepassee, poidsImage, serveurOccupe, traiterImage } from '../../shared/utils/file-attente.js';
import { fmt } from '../../shared/utils/message.js';
import { getSetting, type SettingValue } from '../settings/settings.service.js';

const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
/** Plafond technique (lecture en mémoire par multer) ; la limite affichée et appliquée est le réglage storage.limits.imageMb. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Vignette des listes et cartes (recadrée) : 480 × 360, adaptée aux grilles du site et à l'admin. */
export const THUMB = { width: 480, height: 360 } as const;

/**
 * Variantes de largeur (L-IMG-VARIANTES, 22/12/2026) : le site choisit la taille adaptée à l'écran (srcset) au lieu
 * de télécharger la grande taille ou une vignette recadrée. Jamais d'agrandissement : une largeur n'est écrite que si
 * elle est strictement inférieure à la largeur de la grande taille (la grande taille sert alors de plus grande variante).
 */
export const VARIANT_WIDTHS = [480, 960, 1600] as const;
/**
 * AVIF en plus du WebP pour les variantes (la grande taille -lg reste en WebP : aperçus de liens WhatsApp, Facebook,
 * LinkedIn). Effort 0 : banc d'essai du 22/12/2026 (docs/00-decisions.md) — aussi rapide que le WebP, ~35 % plus léger ;
 * l'effort par défaut (4) était 10 à 30 × plus lent.
 */
export const AVIF = { quality: 55, effort: 0 } as const;

/** Variantes enregistrées pour une photo (colonne `variants`) ; null : photo antérieure, seulement -lg et -sm. */
export type VariantInfo = { widths: number[]; avif: boolean };
export type EncodedVariant = { w: number; h: number; format: 'webp' | 'avif'; data: Buffer; file: string };
/** Variante exposée dans les réponses publiques (champ additif `variants`). */
export type PublicVariant = { w: number; url: string; type: 'image/webp' | 'image/avif' };

export type ImageOptions = SettingValue<'storage.images'> & { maxBytes: number };
export type ProcessedImage = { large: Buffer; small: Buffer; width: number; height: number; variants: EncodedVariant[]; variantInfo: VariantInfo };

/** Suffixe de fichier d'une variante : `-w480.webp`, `-w960.avif`… ; la grande taille en AVIF : `-lg.avif`. */
const variantFile = (w: number | 'lg', format: 'webp' | 'avif') => (w === 'lg' ? `-lg.${format}` : `-w${w}.${format}`);

/** Tous les fichiers qu'une photo peut avoir (anciens et nouveaux) : suppression complète, quelles que soient ses variantes. */
export function imageFileKeys(key: string): string[] {
  const out = [`${key}-lg.webp`, `${key}-sm.webp`, `${key}-lg.avif`];
  for (const w of VARIANT_WIDTHS) for (const f of ['webp', 'avif'] as const) out.push(`${key}${variantFile(w, f)}`);
  return out;
}

/** Fichiers de variantes seulement (sans -lg.webp ni -sm.webp) : nettoyés avant un remplacement à clé identique. */
export function variantFileKeys(key: string): string[] {
  return imageFileKeys(key).filter((k) => !k.endsWith('-lg.webp') && !k.endsWith('-sm.webp'));
}

/**
 * Variantes publiques d'une photo, de la plus petite à la plus grande, AVIF avant WebP à largeur égale.
 * `largeWidth` : largeur de la grande taille (-lg.webp, toujours la plus grande variante). `suffix` : paramètre de
 * version (médiathèque). Photo antérieure (info null) : liste vide, le site garde son affichage habituel.
 */
export function publicVariants(key: string, info: VariantInfo | null | undefined, largeWidth: number | null | undefined, url: (k: string) => string, suffix = ''): PublicVariant[] {
  if (!info || !largeWidth) return [];
  const out: PublicVariant[] = [];
  const push = (w: number, file: string, format: 'webp' | 'avif') => out.push({ w, url: url(`${key}${file}`) + suffix, type: `image/${format}` });
  for (const w of [...info.widths].sort((a, b) => a - b)) {
    if (w >= largeWidth) continue;
    if (info.avif) push(w, variantFile(w, 'avif'), 'avif');
    push(w, variantFile(w, 'webp'), 'webp');
  }
  if (info.avif) push(largeWidth, variantFile('lg', 'avif'), 'avif');
  push(largeWidth, '-lg.webp', 'webp');
  return out;
}

/** Enregistre une photo traitée : grande taille, vignette et variantes (même clé, suffixes différents). */
export async function putImage(store: { put(v: 'public', k: string, d: Buffer, t: string): Promise<void> }, key: string, img: ProcessedImage) {
  await store.put('public', `${key}-lg.webp`, img.large, 'image/webp');
  await store.put('public', `${key}-sm.webp`, img.small, 'image/webp');
  for (const v of img.variants) await store.put('public', `${key}${v.file}`, v.data, `image/${v.format}`);
}

/**
 * Variantes de largeur et AVIF depuis la grande taille déjà décodée (pixels bruts) : WebP et AVIF de chaque largeur
 * inférieure, plus l'AVIF de la grande taille. Sans métadonnées (sharp ne les recopie jamais sans withMetadata).
 */
export async function encodeWidthVariants(raw: { data: Buffer; info: OutputInfo }, quality: number): Promise<{ variants: EncodedVariant[]; variantInfo: VariantInfo }> {
  const src = () => sharp(raw.data, { raw: { width: raw.info.width, height: raw.info.height, channels: raw.info.channels } });
  const variants: EncodedVariant[] = [];
  const widths = VARIANT_WIDTHS.filter((w) => w < raw.info.width);
  for (const w of widths) {
    const h = Math.max(1, Math.round((raw.info.height * w) / raw.info.width));
    const resized = src().resize(w, h, { fit: 'fill' });
    variants.push({ w, h, format: 'webp', file: variantFile(w, 'webp'), data: await resized.clone().webp({ quality }).toBuffer() });
    variants.push({ w, h, format: 'avif', file: variantFile(w, 'avif'), data: await resized.clone().avif(AVIF).toBuffer() });
  }
  variants.push({ w: raw.info.width, h: raw.info.height, format: 'avif', file: variantFile('lg', 'avif'), data: await src().avif(AVIF).toBuffer() });
  return { variants, variantInfo: { widths: [...widths], avif: true } };
}

/** Réglages courants (admin → Paramètres → Stockage). */
export async function imageOptions(): Promise<ImageOptions> {
  const [img, limits] = await Promise.all([getSetting(db, 'storage.images'), getSetting(db, 'storage.limits')]);
  return { ...img, maxBytes: Math.min(limits.imageMb * 1024 * 1024, MAX_IMAGE_BYTES) };
}

/**
 * Encodage d'une photo déjà orientée : grande taille (plus grand côté maxPx) et vignette, en WebP sans métadonnées ;
 * avec `widths`, variantes de largeur WebP + AVIF (encodeWidthVariants), dérivées de la grande taille décodée une
 * seule fois (pixels bruts réutilisés pour la grande taille et les variantes).
 */
export async function encodeVariants(base: Sharp, o: Pick<ImageOptions, 'quality' | 'thumbQuality' | 'maxPx'>, opts: { widths?: boolean } = {}): Promise<ProcessedImage> {
  const small = await base.clone().resize(THUMB.width, THUMB.height, { fit: 'cover' }).webp({ quality: o.thumbQuality }).toBuffer();
  if (!opts.widths) {
    const large = await base.clone().resize(o.maxPx, o.maxPx, { fit: 'inside', withoutEnlargement: true }).webp({ quality: o.quality }).toBuffer({ resolveWithObject: true });
    return { large: large.data, small, width: large.info.width, height: large.info.height, variants: [], variantInfo: { widths: [], avif: false } };
  }
  const raw = await base.clone().resize(o.maxPx, o.maxPx, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const large = await sharp(raw.data, { raw: { width: raw.info.width, height: raw.info.height, channels: raw.info.channels } }).webp({ quality: o.quality }).toBuffer();
  return { large, small, width: raw.info.width, height: raw.info.height, ...(await encodeWidthVariants(raw, o.quality)) };
}

/**
 * Traitement obligatoire de toute image envoyée :
 * type détecté par le contenu (jamais le nom ni le type annoncé par le navigateur), SVG refusés,
 * réencodage complet en WebP (élimine tout contenu caché), métadonnées EXIF/XMP/ICC supprimées (dont la position GPS),
 * orientation corrigée, deux tailles (grande + vignette), original jamais conservé.
 * Grande taille et vignette en WebP (banc d'essai docs/rubriques/stockage.md : AVIF à l'effort par défaut 20 × plus lent,
 * et non lu par les aperçus de liens WhatsApp/Facebook/LinkedIn). Avec `widths: true` (annonces, médiathèque), variantes
 * de largeur 480/960/1600 en WebP + AVIF effort 0 (décision du 22/12/2026), à enregistrer avec putImage.
 * Au plus deux images décodées en même temps dans le processus, toutes requêtes confondues (A11-10), dans le budget de
 * mémoire commun aux PDF et aux vidéos ; serveur occupé trop longtemps : 503.
 */
export async function processImage(buffer: Buffer, opts?: ImageOptions, enc: { widths?: boolean } = {}): Promise<ProcessedImage> {
  const o = opts ?? (await imageOptions());
  if (buffer.length > o.maxBytes) throw AppError.badRequest('FILE_TOO_LARGE', fmt('Image trop lourde ({max} Mo maximum).', { max: Math.round(o.maxBytes / 1024 / 1024) }));
  const type = await fileTypeFromBuffer(buffer);
  if (!type || !ALLOWED.has(type.mime)) {
    throw AppError.badRequest('UNSUPPORTED_FILE', 'Format non accepté : JPEG, PNG, WebP ou AVIF uniquement.');
  }
  // En-tête seulement : le poids dépend des dimensions (une image illisible est refusée par `encoder`)
  const taille = await sharp(buffer).metadata().catch(() => null);
  return traiterImage(poidsImage(taille?.width ?? 0, taille?.height ?? 0), () => encoder(buffer, o, enc)).catch((err: unknown) => {
    throw err instanceof AttenteDepassee ? serveurOccupe() : err;
  });
}

async function encoder(buffer: Buffer, o: ImageOptions, enc: { widths?: boolean }): Promise<ProcessedImage> {
  try {
    const base = sharp(buffer, { limitInputPixels: 60_000_000, failOn: 'error' }).rotate();
    const meta = await base.metadata();
    if (!meta.width || !meta.height || meta.width < 400 || meta.height < 300) {
      throw AppError.badRequest('IMAGE_TOO_SMALL', 'Image trop petite (400 × 300 pixels minimum).');
    }
    return await encodeVariants(base, o, enc);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw AppError.badRequest('INVALID_IMAGE', 'Image illisible ou corrompue.');
  }
}
