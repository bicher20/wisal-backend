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

/** Nom de fichier affiché : sans chemin ni caractères de contrôle. */
function cleanFilename(name: string, ext: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 120) || 'document';
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base.replace(/\.[^.]*$/, '')}.${ext}`;
}

export async function storeDocument(
  db: Db,
  input: { contextType: string; contextId: string; buffer: Buffer; originalName: string; uploadedById: string },
) {
  if (input.buffer.length > MAX_DOCUMENT_BYTES) throw AppError.badRequest('FILE_TOO_LARGE', 'Fichier trop lourd (25 Mo maximum).');
  const type = await fileTypeFromBuffer(input.buffer);
  const ext = type ? ALLOWED[type.mime] : undefined;
  if (!type || !ext) throw AppError.badRequest('UNSUPPORTED_FILE', 'Format non accepté : PDF, JPEG, PNG, WebP, Word (.docx) ou Excel (.xlsx).');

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
