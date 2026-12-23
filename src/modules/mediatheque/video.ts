import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { AppError } from '../../shared/utils/AppError.js';
import { ATTENTE_ENVOI_MS, AttenteDepassee, MEMOIRE_MO, serveurOccupe, travauxLourds } from '../../shared/utils/file-attente.js';
import { logger } from '../../shared/utils/logger.js';
import { fmt } from '../../shared/utils/message.js';
import { lancerBorne, ProcessusArrete } from '../../shared/utils/processus-borne.js';

/** Mémoire réelle de ffmpeg et ffprobe, comptée dans MEMOIRE_MO.video. */
const MEMOIRE_FFMPEG_MO = 250;
const run = (cmd: string, args: string[], delaiMs: number) => lancerBorne(cmd, args, { memoireMaxMo: MEMOIRE_FFMPEG_MO, delaiMs });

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

/**
 * Réencodage : vidéo H.264 bornée à 1280 px sur le grand côté (dimensions paires), première piste audio facultative
 * (`0:a:0?`) en AAC 96 kb/s stéréo, aucune autre piste (sous-titres, données) ni métadonnée.
 */
export const VIDEO_ENCODE_ARGS = [
  '-map_metadata', '-1',
  '-map', '0:v:0', '-map', '0:a:0?',
  '-vf', "scale='if(gte(iw,ih),min(1280,trunc(iw/2)*2),-2)':'if(gte(iw,ih),-2,min(1280,trunc(ih/2)*2))'",
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
  '-movflags', '+faststart',
];
/** Deux fils au plus, en lecture comme en écriture (A11-10) : ffmpeg prenait 670 Mo avec un fil par cœur. */
const FILS = ['-threads', '2'];

/**
 * Panne du serveur (outil absent, disque plein, processus coupé ou trop long) : 503 et journal, sans accuser le fichier.
 * Null : ffmpeg a refusé le fichier lui-même.
 */
function panneServeur(err: unknown): AppError | null {
  const e = err as { code?: unknown; message?: string };
  if (err instanceof ProcessusArrete && err.motif === 'memoire') {
    logger.warn({ err }, 'Vidéo : conversion coupée, mémoire dépassée');
    return AppError.badRequest('VIDEO_TOO_HEAVY', 'Vidéo trop lourde à convertir : enregistrez-la en 1080p ou moins, puis renvoyez-la.');
  }
  const panne = err instanceof ProcessusArrete || e.code === 'ENOENT' || e.code === 'ENOSPC' || e.code === 'EACCES' || /code SIG|No space left on device|Cannot allocate memory/i.test(e.message ?? '');
  if (panne) logger.error({ err }, 'Vidéo : conversion impossible sur ce serveur');
  else logger.warn({ err }, 'Vidéo refusée par ffmpeg');
  return panne ? new AppError(503, 'VIDEO_UNAVAILABLE', 'La conversion des vidéos est momentanément indisponible. Réessayez plus tard ; si cela continue, prévenez l’équipe technique.') : null;
}

export type ProcessedVideo = { mp4: Buffer; poster: Buffer; width: number; height: number; durationS: number };

/**
 * Traitement obligatoire de toute vidéo envoyée : type détecté par le contenu, durée ≤ 30 s, réencodage complet
 * en MP4 H.264 (preset veryfast, CRF 28, 1280 px au plus sur le grand côté : paysage 16:9 comme portrait 9:16,
 * métadonnées retirées, lecture progressive), poids final ≤ 20 Mo, affiche (poster) WebP tirée de la première seconde.
 * Son : la première piste audio est gardée (voix off des vidéos de marque, 22/12/2026), réencodée en AAC 96 kb/s
 * stéréo ; une vidéo sans son reste sans son. Le site ne lance jamais une vidéo avec le son sans clic du visiteur.
 */
export async function processVideo(buffer: Buffer, maxInputBytes: number = VIDEO_LIMITS.maxInputBytes): Promise<ProcessedVideo> {
  const max = Math.min(maxInputBytes, VIDEO_LIMITS.maxInputBytes);
  if (buffer.length > max) throw AppError.badRequest('FILE_TOO_LARGE', fmt('Vidéo trop lourde ({max} Mo maximum avant compression).', { max: Math.round(max / 1024 / 1024) }));
  const type = await fileTypeFromBuffer(buffer);
  if (!type || !ALLOWED.has(type.mime)) throw AppError.badRequest('UNSUPPORTED_FILE', 'Format non accepté : MP4, MOV ou WebM uniquement.');
  return travauxLourds
    .executer(() => convertir(buffer, type), MEMOIRE_MO.video, ATTENTE_ENVOI_MS)
    .catch((err: unknown) => {
      throw err instanceof AttenteDepassee ? serveurOccupe() : err;
    });
}

async function convertir(buffer: Buffer, type: { mime: string; ext: string }): Promise<ProcessedVideo> {
  const dir = await mkdtemp(path.join(tmpdir(), 'wisal-video-'));
  try {
    const input = path.join(dir, `source.${type.ext}`);
    const output = path.join(dir, 'video.mp4');
    const frame = path.join(dir, 'poster.png');
    await writeFile(input, buffer).catch((err: unknown) => {
      throw panneServeur(err) ?? err;
    });
    let durationS: number;
    try {
      const probe = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', ...inputArgs(type.mime, input).filter((x) => x !== '-i')], 20_000);
      durationS = Number.parseFloat(probe.stdout.trim());
    } catch (err) {
      throw panneServeur(err) ?? AppError.badRequest('INVALID_VIDEO', 'Vidéo illisible ou corrompue.');
    }
    if (!Number.isFinite(durationS) || durationS <= 0) throw AppError.badRequest('INVALID_VIDEO', 'Vidéo illisible ou corrompue.');
    if (durationS > VIDEO_LIMITS.maxSeconds + 0.5) throw AppError.badRequest('VIDEO_TOO_LONG', fmt('Vidéo trop longue ({max} secondes maximum) : raccourcissez-la avant l’envoi.', { max: VIDEO_LIMITS.maxSeconds }));
    try {
      await run(
        FFMPEG,
        ['-v', 'error', '-y', '-filter_threads', '2', ...FILS, ...inputArgs(type.mime, input), ...VIDEO_ENCODE_ARGS, ...FILS, '-fs', String(VIDEO_LIMITS.maxOutputBytes + 2 * 1024 * 1024), output],
        180_000,
      );
      await run(FFMPEG, ['-v', 'error', '-y', '-ss', durationS > 1 ? '0.5' : '0', ...FILS, ...inputArgs('video/mp4', output), '-frames:v', '1', frame], 30_000);
    } catch (err) {
      throw panneServeur(err) ?? AppError.badRequest('INVALID_VIDEO', 'La vidéo n’a pas pu être convertie. Essayez un fichier MP4.');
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
