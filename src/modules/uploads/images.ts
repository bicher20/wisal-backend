import { fileTypeFromBuffer } from 'file-type';
import sharp, { type Sharp } from 'sharp';
import { db } from '../../db/client.js';
import { AppError } from '../../shared/utils/AppError.js';
import { fmt } from '../../shared/utils/message.js';
import { getSetting, type SettingValue } from '../settings/settings.service.js';

const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
/** Plafond technique (lecture en mémoire par multer) ; la limite affichée et appliquée est le réglage storage.limits.imageMb. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Vignette des listes et cartes (recadrée) : 480 × 360, adaptée aux grilles du site et à l'admin. */
export const THUMB = { width: 480, height: 360 } as const;

export type ImageOptions = SettingValue<'storage.images'> & { maxBytes: number };
export type ProcessedImage = { large: Buffer; small: Buffer; width: number; height: number };

/** Réglages courants (admin → Paramètres → Stockage). */
export async function imageOptions(): Promise<ImageOptions> {
  const [img, limits] = await Promise.all([getSetting(db, 'storage.images'), getSetting(db, 'storage.limits')]);
  return { ...img, maxBytes: Math.min(limits.imageMb * 1024 * 1024, MAX_IMAGE_BYTES) };
}

/** Encodage d'une photo déjà orientée : grande taille (plus grand côté maxPx) et vignette, en WebP sans métadonnées. */
export async function encodeVariants(base: Sharp, o: Pick<ImageOptions, 'quality' | 'thumbQuality' | 'maxPx'>) {
  const large = await base.clone().resize(o.maxPx, o.maxPx, { fit: 'inside', withoutEnlargement: true }).webp({ quality: o.quality }).toBuffer({ resolveWithObject: true });
  const small = await base.clone().resize(THUMB.width, THUMB.height, { fit: 'cover' }).webp({ quality: o.thumbQuality }).toBuffer();
  return { large: large.data, small, width: large.info.width, height: large.info.height };
}

/**
 * Traitement obligatoire de toute image envoyée :
 * type détecté par le contenu (jamais le nom ni le type annoncé par le navigateur), SVG refusés,
 * réencodage complet en WebP (élimine tout contenu caché), métadonnées EXIF/XMP/ICC supprimées (dont la position GPS),
 * orientation corrigée, deux tailles (grande + vignette), original jamais conservé.
 * Format WebP retenu plutôt qu'AVIF (banc d'essai docs/rubriques/stockage.md : AVIF −25 % mais 20 × plus lent à encoder
 * et non lu par les aperçus de liens WhatsApp/Facebook/LinkedIn) ; le site sert les tailles d'écran via next/image.
 */
export async function processImage(buffer: Buffer, opts?: ImageOptions): Promise<ProcessedImage> {
  const o = opts ?? (await imageOptions());
  if (buffer.length > o.maxBytes) throw AppError.badRequest('FILE_TOO_LARGE', fmt('Image trop lourde ({max} Mo maximum).', { max: Math.round(o.maxBytes / 1024 / 1024) }));
  const type = await fileTypeFromBuffer(buffer);
  if (!type || !ALLOWED.has(type.mime)) {
    throw AppError.badRequest('UNSUPPORTED_FILE', 'Format non accepté : JPEG, PNG, WebP ou AVIF uniquement.');
  }
  try {
    const base = sharp(buffer, { limitInputPixels: 60_000_000, failOn: 'error' }).rotate();
    const meta = await base.metadata();
    if (!meta.width || !meta.height || meta.width < 400 || meta.height < 300) {
      throw AppError.badRequest('IMAGE_TOO_SMALL', 'Image trop petite (400 × 300 pixels minimum).');
    }
    return await encodeVariants(base, o);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw AppError.badRequest('INVALID_IMAGE', 'Image illisible ou corrompue.');
  }
}
