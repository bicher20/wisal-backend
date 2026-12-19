import { createHash, createHmac, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import { env } from '../../config/env.js';
import type { Db } from '../../db/client.js';
import { documentAccessLogs, documents } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { safeEqual } from '../../shared/utils/crypto.js';
import { logger } from '../../shared/utils/logger.js';
import { scanBuffer } from './antivirus.js';
import { fmt } from '../../shared/utils/message.js';

export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
export const LINK_TTL_SEC = 5 * 60;

const ALLOWED: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

/**
 * Empreintes optiques 3D (non reconnues par file-type) : détection par le contenu, jamais par l'extension seule.
 * - STL binaire : en-tête 80 octets + nombre de triangles (uint32) ; taille exacte = 84 + 50 × n.
 * - STL texte : commence par « solid » et contient « facet normal ».
 * - PLY : commence par « ply » puis une ligne « format ascii|binary_little_endian|binary_big_endian 1.0 ».
 */
export function detect3d(buffer: Buffer): { mime: string; ext: 'stl' | 'ply' } | null {
  if (buffer.length >= 84) {
    const n = buffer.readUInt32LE(80);
    if (n > 0 && buffer.length === 84 + 50 * n) return { mime: 'model/stl', ext: 'stl' };
  }
  const head = buffer.subarray(0, 512).toString('latin1');
  if (/^ply\r?\nformat (ascii|binary_little_endian|binary_big_endian) 1\.0\r?\n/.test(head)) return { mime: 'model/x-ply', ext: 'ply' };
  if (/^\s*solid[^\n]*\n\s*facet normal /.test(head) && buffer.subarray(-1024).toString('latin1').includes('endsolid')) return { mime: 'model/stl', ext: 'stl' };
  return null;
}

/** Nom de fichier affiché : sans chemin ni caractères de contrôle. */
function cleanFilename(name: string, ext: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 120) || 'document';
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base.replace(/\.[^.]*$/, '')}.${ext}`;
}

export async function storeDocument(
  db: Db,
  input: { contextType: string; contextId: string; buffer: Buffer; originalName: string; uploadedById: string },
  opts: { maxBytes?: number; allow3d?: boolean; allowOffice?: boolean } = {},
) {
  const maxBytes = opts.maxBytes ?? MAX_DOCUMENT_BYTES;
  if (input.buffer.length > maxBytes) throw AppError.badRequest('FILE_TOO_LARGE', fmt('Fichier trop lourd ({max} Mo maximum).', { max: Math.round(maxBytes / 1024 / 1024) }));
  const detected = await fileTypeFromBuffer(input.buffer);
  let type: { mime: string } | undefined = detected;
  let ext = detected ? ALLOWED[detected.mime] : undefined;
  if (ext && opts.allowOffice === false && (ext === 'docx' || ext === 'xlsx')) ext = undefined;
  if (!ext && opts.allow3d && (!detected || detected.mime === 'model/stl')) {
    const model = detect3d(input.buffer);
    if (model) {
      type = { mime: model.mime };
      ext = model.ext;
    }
  }
  if (!type || !ext) {
    throw AppError.badRequest(
      'UNSUPPORTED_FILE',
      opts.allow3d ? 'Format non accepté : STL, PLY, PDF, JPEG, PNG ou WebP.' : 'Format non accepté : PDF, JPEG, PNG, WebP, Word (.docx) ou Excel (.xlsx).',
    );
  }

  const scan = await scanBuffer(input.buffer).catch((err) => {
    logger.error({ err }, 'Antivirus indisponible');
    throw new AppError(503, 'SCAN_UNAVAILABLE', 'Analyse antivirus indisponible. Réessayez dans quelques minutes.');
  });
  if (scan === 'infected') throw AppError.badRequest('INFECTED_FILE', 'Ce fichier a été bloqué par l’antivirus.');

  const key = `${input.contextType}/${input.contextId}/${randomUUID()}.${ext}`;
  await storage.put('private', key, input.buffer, type.mime);
  const [doc] = await db
    .insert(documents)
    .values({
      contextType: input.contextType,
      contextId: input.contextId,
      storageKey: key,
      filename: cleanFilename(input.originalName, ext),
      mime: type.mime,
      sizeBytes: input.buffer.length,
      sha256: createHash('sha256').update(input.buffer).digest('hex'),
      scanStatus: scan,
      uploadedById: input.uploadedById,
    })
    .returning();
  return doc!;
}

export async function listDocuments(db: Db, contextType: string, contextId: string) {
  return db
    .select({ id: documents.id, filename: documents.filename, mime: documents.mime, sizeBytes: documents.sizeBytes, createdAt: documents.createdAt })
    .from(documents)
    .where(and(eq(documents.contextType, contextType), eq(documents.contextId, contextId)))
    .orderBy(desc(documents.createdAt));
}

export async function getDocument(db: Db, id: string) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id));
  if (!doc) throw AppError.notFound('Document introuvable.');
  return doc;
}

export async function deleteDocument(db: Db, id: string) {
  const [doc] = await db.delete(documents).where(eq(documents.id, id)).returning();
  if (doc) await storage.delete('private', doc.storageKey);
}

// ------------------------------------------------------------------ Liens signés

const sign = (payload: string) => createHmac('sha256', env.TOKEN_PEPPER).update(`doc:${payload}`).digest('base64url');

/** Lien de téléchargement valable 5 minutes, lié à l'utilisateur. Délivré seulement après contrôle des droits. */
export function signedLink(documentId: string, userId: string): { url: string; expiresAt: Date } {
  const exp = Math.floor(Date.now() / 1000) + LINK_TTL_SEC;
  const payload = Buffer.from(JSON.stringify({ d: documentId, u: userId, e: exp })).toString('base64url');
  return { url: `/api/files/${payload}.${sign(payload)}`, expiresAt: new Date(exp * 1000) };
}

export function verifyLink(token: string, userId: string): string {
  const [payload, sig] = token.split('.');
  const invalid = AppError.forbidden('Lien invalide ou expiré.');
  if (!payload || !sig || !safeEqual(sig, sign(payload))) throw invalid;
  let data: { d: string; u: string; e: number };
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString());
  } catch {
    throw invalid;
  }
  if (data.u !== userId || data.e < Date.now() / 1000) throw invalid;
  return data.d;
}

export async function logAccess(db: Db, documentId: string, userId: string, ip?: string) {
  await db.insert(documentAccessLogs).values({ documentId, userId, ip: ip ?? null });
}

export async function accessLog(db: Db, documentIds: string[]) {
  if (documentIds.length === 0) return [];
  return db.select().from(documentAccessLogs).where(inArray(documentAccessLogs.documentId, documentIds)).orderBy(desc(documentAccessLogs.createdAt)).limit(500);
}
