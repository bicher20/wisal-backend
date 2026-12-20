import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { AppError } from '../../shared/utils/AppError.js';
import { fmt } from '../../shared/utils/message.js';

const run = promisify(execFile);

/** Vidéo courte hébergée (fond d'accueil, démonstration) : limites choisies pour rester légère sur mobile. */
export const VIDEO_LIMITS = { maxInputBytes: 80 * 1024 * 1024, maxSeconds: 30, maxOutputBytes: 20 * 1024 * 1024 };
const ALLOWED = new Set(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska']);
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

/**
 * Arguments d'entrée durcis de ffmpeg / ffprobe (tech-09, défense en profondeur) : fichier local seulement
 * (`-protocol_whitelist file` : aucune URL, aucun fichier référencé par une liste de lecture) et démuxeur imposé
 * d'après le type détecté par le contenu (`-f`), jamais deviné par ffmpeg.
 */
export function inputArgs(mime: string, file: string): string[] {
  const demuxer = mime === 'video/webm' || mime === 'video/x-matroska' ? 'matroska' : 'mov';
  return ['-protocol_whitelist', 'file', '-f', demuxer, '-i', file];
}

export type ProcessedVideo = { mp4: Buffer; poster: Buffer; width: number; height: number; durationS: number };

/**
 * Traitement obligatoire de toute vidéo envoyée : type détecté par le contenu, durée ≤ 30 s, réencodage complet
 * en MP4 H.264 (preset veryfast, CRF 28, 1280 px de large au plus, sans son, métadonnées retirées, lecture progressive),
 * poids final ≤ 20 Mo, affiche (poster) WebP tirée de la première seconde.
 */
export async function processVideo(buffer: Buffer, maxInputBytes: number = VIDEO_LIMITS.maxInputBytes): Promise<ProcessedVideo> {
  const max = Math.min(maxInputBytes, VIDEO_LIMITS.maxInputBytes);
  if (buffer.length > max) throw AppError.badRequest('FILE_TOO_LARGE', fmt('Vidéo trop lourde ({max} Mo maximum avant compression).', { max: Math.round(max / 1024 / 1024) }));
  const type = await fileTypeFromBuffer(buffer);
  if (!type || !ALLOWED.has(type.mime)) throw AppError.badRequest('UNSUPPORTED_FILE', 'Format non accepté : MP4, MOV ou WebM uniquement.');
  const dir = await mkdtemp(path.join(tmpdir(), 'wisal-video-'));
  try {
    const input = path.join(dir, `source.${type.ext}`);
    const output = path.join(dir, 'video.mp4');
    const frame = path.join(dir, 'poster.png');
    await writeFile(input, buffer);
    let durationS: number;
    try {
      const probe = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', ...inputArgs(type.mime, input).filter((x) => x !== '-i')], { timeout: 20_000 });
      durationS = Number.parseFloat(probe.stdout.trim());
    } catch {
      throw AppError.badRequest('INVALID_VIDEO', 'Vidéo illisible ou corrompue.');
    }
    if (!Number.isFinite(durationS) || durationS <= 0) throw AppError.badRequest('INVALID_VIDEO', 'Vidéo illisible ou corrompue.');
    if (durationS > VIDEO_LIMITS.maxSeconds + 0.5) throw AppError.badRequest('VIDEO_TOO_LONG', fmt('Vidéo trop longue ({max} secondes maximum) : raccourcissez-la avant l’envoi.', { max: VIDEO_LIMITS.maxSeconds }));
    try {
      await run(
        FFMPEG,
        ['-v', 'error', '-y', ...inputArgs(type.mime, input), '-map_metadata', '-1', '-an', '-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output],
        { timeout: 180_000 },
      );
      await run(FFMPEG, ['-v', 'error', '-y', '-ss', durationS > 1 ? '0.5' : '0', ...inputArgs('video/mp4', output), '-frames:v', '1', frame], { timeout: 30_000 });
    } catch {
      throw AppError.badRequest('INVALID_VIDEO', 'La vidéo n’a pas pu être convertie. Essayez un fichier MP4.');
    }
    const mp4 = await readFile(output);
    if (mp4.length > VIDEO_LIMITS.maxOutputBytes) throw AppError.badRequest('FILE_TOO_LARGE', 'Vidéo encore trop lourde après compression (20 Mo maximum) : raccourcissez-la.');
    const img = sharp(await readFile(frame));
    const meta = await img.metadata();
    const poster = await img.webp({ quality: 78 }).toBuffer();
    return { mp4, poster, width: meta.width ?? 0, height: meta.height ?? 0, durationS: Math.round(durationS) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
