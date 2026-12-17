import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { AppError } from '../../shared/utils/AppError.js';

const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export type ProcessedImage = { large: Buffer; small: Buffer; width: number; height: number };

/**
 * Traitement obligatoire de toute image envoyée :
 * type détecté par le contenu (jamais le nom ni le type annoncé par le navigateur), SVG refusés,
 * réencodage complet en WebP (élimine tout contenu caché), métadonnées EXIF supprimées (dont la position GPS),
 * orientation corrigée, deux tailles.
 */
export async function processImage(buffer: Buffer): Promise<ProcessedImage> {
  if (buffer.length > MAX_IMAGE_BYTES) throw AppError.badRequest('FILE_TOO_LARGE', 'Image trop lourde (10 Mo maximum).');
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
    const large = await base.clone().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true });
    const small = await base.clone().resize(480, 360, { fit: 'cover' }).webp({ quality: 75 }).toBuffer();
    return { large: large.data, small, width: large.info.width, height: large.info.height };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw AppError.badRequest('INVALID_IMAGE', 'Image illisible ou corrompue.');
  }
}
