import { createHash, createHmac, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { documentAccessLogs, documents } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { safeEqual } from '../../shared/utils/crypto.js';
import { logger } from '../../shared/utils/logger.js';
import { scanBuffer } from './antivirus.js';
import { decodeStored, optimizeDocument } from './optimize.js';
import { getSetting } from '../settings/settings.service.js';
import { fmt } from '../../shared/utils/message.js';

/** Plafond technique (lecture en mémoire par multer) ; la limite appliquée est le réglage storage.limits. */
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

/** Catégorie de limite de taille (réglage storage.limits) : document courant, CV/lettre (Career), fichier Lab. */
export type DocumentLimit = 'document' | 'cv' | 'lab';

/** Limite de taille en octets d'une catégorie (réglage de l'admin, jamais au-dessus du plafond technique). */
export async function documentMaxBytes(db: DbOrTx, kind: DocumentLimit): Promise<number> {
  const l = await getSetting(db, 'storage.limits');
  const mb = kind === 'cv' ? l.cvMb : kind === 'lab' ? l.labFileMb : l.documentMb;
  return Math.min(mb * 1024 * 1024, kind === 'lab' ? LAB_CEILING_BYTES : MAX_DOCUMENT_BYTES);
}
const LAB_CEILING_BYTES = 50 * 1024 * 1024;

/** Message clair d'un fichier trop lourd, avec la piste qui marche le plus souvent selon le type. */
function tooLarge(kind: DocumentLimit, maxBytes: number): AppError {
  const max = Math.round(maxBytes / 1024 / 1024);
  if (kind === 'cv') return AppError.badRequest('FILE_TOO_LARGE', fmt('CV trop lourd ({max} Mo maximum). Exportez-le en PDF depuis votre traitement de texte (« Enregistrer sous » → PDF) ou réduisez la photo qu’il contient.', { max }));
  if (kind === 'lab') return AppError.badRequest('FILE_TOO_LARGE', fmt('Fichier trop lourd ({max} Mo maximum). Pour une empreinte, exportez le STL en binaire (plus léger que le format texte).', { max }));
  return AppError.badRequest('FILE_TOO_LARGE', fmt('Fichier trop lourd ({max} Mo maximum). Pour un scan, choisissez « PDF » ou une résolution de 200 à 300 ppp.', { max }));
}

/** Document identique déjà stocké (même empreinte du fichier envoyé, même type) dont le fichier est encore présent. */
async function findDuplicate(db: DbOrTx, sha256: string, mime: string) {
  const rows = await db.select().from(documents).where(and(eq(documents.sha256, sha256), eq(documents.mime, mime))).orderBy(desc(documents.createdAt)).limit(3);
  for (const r of rows) if (await storage.exists('private', r.storageKey)) return r;
  return null;
}

export async function storeDocument(
  db: Db,
  input: { contextType: string; contextId: string; buffer: Buffer; originalName: string; uploadedById: string },
  opts: { limit?: DocumentLimit; allow3d?: boolean; allowOffice?: boolean } = {},
) {
  const kind = opts.limit ?? 'document';
  const maxBytes = await documentMaxBytes(db, kind);
  if (input.buffer.length > maxBytes) throw tooLarge(kind, maxBytes);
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

  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const settingsDoc = await getSetting(db, 'storage.documents');
  // Dédoublonnage : un fichier identique déjà stocké (même CV renvoyé, même pièce jointe) n'est pas réécrit sur le disque ;
  // la nouvelle ligne (son propre contexte et ses propres droits) pointe vers le même fichier.
  const dup = settingsDoc.dedupe ? await findDuplicate(db, sha256, type.mime) : null;
  let stored: { key: string; sizeBytes: number; storedBytes: number; encoding: string };
  if (dup) {
    stored = { key: dup.storageKey, sizeBytes: dup.sizeBytes, storedBytes: dup.storedBytes ?? dup.sizeBytes, encoding: dup.encoding };
  } else {
    const opt = await optimizeDocument(input.buffer, ext, settingsDoc);
    const key = `${input.contextType}/${input.contextId}/${randomUUID()}.${ext}${opt.encoding === 'br' ? '.br' : ''}`;
    await storage.put('private', key, opt.data, opt.encoding === 'br' ? 'application/octet-stream' : type.mime);
    // Taille servie au téléchargement : fichier optimisé, ou original pour un fichier compressé (décompressé à la volée)
    stored = { key, sizeBytes: opt.encoding === 'br' ? input.buffer.length : opt.data.length, storedBytes: opt.data.length, encoding: opt.encoding };
  }
  const [doc] = await db
    .insert(documents)
    .values({
      contextType: input.contextType,
      contextId: input.contextId,
      storageKey: stored.key,
      filename: cleanFilename(input.originalName, ext),
      mime: type.mime,
      sizeBytes: stored.sizeBytes,
      storedBytes: stored.storedBytes,
      originalBytes: input.buffer.length,
      encoding: stored.encoding,
      sha256,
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
  if (doc) await releaseDocumentFiles(db, [doc.storageKey]);
}

/**
 * Efface du disque les fichiers de documents supprimés, sauf ceux encore utilisés par une autre ligne (dédoublonnage :
 * plusieurs documents peuvent partager un même fichier). À appeler APRÈS la suppression des lignes (transaction validée).
 */
export async function releaseDocumentFiles(db: DbOrTx, keys: string[]): Promise<number> {
  const unique = [...new Set(keys)];
  if (!unique.length) return 0;
  const still = new Set((await db.select({ k: documents.storageKey }).from(documents).where(inArray(documents.storageKey, unique))).map((r) => r.k));
  let removed = 0;
  for (const k of unique) {
    if (still.has(k)) continue;
    await storage.delete('private', k).catch((err) => logger.warn({ err, key: k }, 'Fichier de document non effacé'));
    removed++;
  }
  return removed;
}

/** Contenu d'un document tel que téléchargé (fichier compressé décompressé). */
export async function readDocument(doc: Pick<typeof documents.$inferSelect, 'storageKey' | 'encoding'>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of await storage.get('private', doc.storageKey)) chunks.push(c as Buffer);
  return decodeStored(Buffer.concat(chunks), doc.encoding);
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
