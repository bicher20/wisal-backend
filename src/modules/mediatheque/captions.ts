import { AppError } from '../../shared/utils/AppError.js';
import { fmt } from '../../shared/utils/message.js';

/** Sous-titres d'une vidéo courte : fichier WebVTT texte, petit (une vidéo dure 30 s au plus). */
export const CAPTIONS_LIMITS = { maxBytes: 100 * 1024 };

/**
 * Contrôle d'un fichier de sous-titres envoyé : UTF-8 valide, en-tête « WEBVTT », taille bornée, au moins un repère
 * horaire. Le texte est normalisé (BOM retiré, fins de ligne LF, aucun caractère de contrôle) avant d'être servi
 * en `text/vtt` : le navigateur l'affiche comme du texte (balises WebVTT seulement), jamais comme du HTML.
 */
export function parseVtt(buffer: Buffer): Buffer {
  if (buffer.length > CAPTIONS_LIMITS.maxBytes) throw AppError.badRequest('FILE_TOO_LARGE', fmt('Sous-titres trop lourds ({max} Ko maximum).', { max: CAPTIONS_LIMITS.maxBytes / 1024 }));
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw AppError.badRequest('INVALID_CAPTIONS', 'Sous-titres illisibles : fichier WebVTT (.vtt) encodé en UTF-8 attendu.');
  }
  const body = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- caractères de contrôle retirés (hors tabulation et saut de ligne)
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
  if (!/^WEBVTT(?:[ \t][^\n]*)?(?:\n|$)/.test(body) || !/\d{2}:\d{2}(?::\d{2})?\.\d{3}\s+-->\s+\d{2}:\d{2}(?::\d{2})?\.\d{3}/.test(body)) {
    throw AppError.badRequest('INVALID_CAPTIONS', 'Sous-titres illisibles : fichier WebVTT (.vtt) encodé en UTF-8 attendu.');
  }
  return Buffer.from(body.endsWith('\n') ? body : `${body}\n`, 'utf8');
}
