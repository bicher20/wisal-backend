import { createHash, createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { statfs } from 'node:fs/promises';
import { pipeline, type Readable } from 'node:stream';
import { createBrotliDecompress } from 'node:zlib';
import { and, count, desc, eq, gte, inArray, sql, type SQL } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { documentAccessLogs, documents, users } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { safeEqual } from '../../shared/utils/crypto.js';
import { logger } from '../../shared/utils/logger.js';
import { scanBuffer } from './antivirus.js';
import { decodeStored, optimizeDocument } from './optimize.js';
import { audit } from '../audit/audit.service.js';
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

// ------------------------------------------------------------------ Quantités (A11-9)

/** Pièces par dossier. Laboratoires : limite propre au bon ; CV : remplacé à chaque envoi. */
const PIECES_MAX: Readonly<Record<string, number>> = { lead: 30, data_room: 30, project_request: 30, project_quote: 30 };
/**
 * Envois d'un même compte client, comptés en base : la limite tient aussi quand Redis est arrêté. L'équipe Wisal, qui dépose
 * pour plusieurs clients, n'a pas de quota. 5 Go : cent empreintes 3D de 50 Mo dans la journée.
 */
export const QUOTA_COMPTE = { parHeure: 100, octetsParJour: 5 * 1024 ** 3 };
/** En dessous de cet espace libre, plus aucun document n'est accepté : PostgreSQL peut partager le même disque. */
const ESPACE_LIBRE_MIN = 1024 ** 3;

async function verifierQuantites(db: DbOrTx, input: { contextType: string; contextId: string; uploadedById: string; buffer: Buffer }) {
  const max = PIECES_MAX[input.contextType];
  if (max !== undefined) {
    const [r] = await db.select({ n: count() }).from(documents).where(and(eq(documents.contextType, input.contextType), eq(documents.contextId, input.contextId)));
    if ((r?.n ?? 0) >= max) throw AppError.badRequest('TOO_MANY_FILES', fmt('{max} pièces maximum par dossier. Regroupez plusieurs pages dans un seul PDF.', { max }));
  }
  const [u] = await db.select({ kind: users.kind }).from(users).where(eq(users.id, input.uploadedById));
  if (u?.kind === 'staff') return;
  const heure = new Date(Date.now() - 3600_000);
  const jour = new Date(Date.now() - 24 * 3600_000);
  const [q] = await db
    .select({ heure: sql<number>`count(*) filter (where ${gte(documents.createdAt, heure)})::int`, octets: sql<number>`coalesce(sum(coalesce(${documents.originalBytes}, ${documents.sizeBytes})), 0)::float8` })
    .from(documents)
    .where(and(eq(documents.uploadedById, input.uploadedById), gte(documents.createdAt, jour)));
  if ((q?.heure ?? 0) >= QUOTA_COMPTE.parHeure) throw AppError.tooMany('Vous avez envoyé beaucoup de fichiers en peu de temps. Réessayez dans une heure.');
  if ((q?.octets ?? 0) + input.buffer.length > QUOTA_COMPTE.octetsParJour) throw AppError.tooMany('Vous avez atteint le volume de fichiers autorisé sur 24 heures. Réessayez demain, ou contactez l’équipe Wisal.');
}

/** Espace libre et total du disque des fichiers ; null si le système ne le donne pas. */
export async function espaceDisque(racine = env.STORAGE_LOCAL_ROOT): Promise<{ libre: number; total: number } | null> {
  const s = await statfs(racine).catch(() => null);
  return s && s.blocks > 0 ? { libre: s.bavail * s.bsize, total: s.blocks * s.bsize } : null;
}

// ------------------------------------------------------------------ Fichiers partagés (dédoublonnage)

/**
 * Verrou d'un fichier stocké, tenu jusqu'à la fin de la transaction (A11-16) : pris avant d'y rattacher un document et avant
 * de l'effacer. Sans lui, un fichier pouvait être effacé entre le contrôle de sa présence et l'ajout d'une nouvelle ligne.
 */
export async function verrouillerFichier(tx: DbOrTx, storageKey: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`document:${storageKey}`}, 0))`);
}

/** Document identique déjà stocké (même empreinte du fichier envoyé, même type) dont le fichier est présent, verrouillé. */
async function findDuplicate(tx: DbOrTx, sha256: string, mime: string) {
  const rows = await tx.select().from(documents).where(and(eq(documents.sha256, sha256), eq(documents.mime, mime))).orderBy(desc(documents.createdAt)).limit(3);
  for (const r of rows) {
    await verrouillerFichier(tx, r.storageKey);
    if (await storage.exists('private', r.storageKey)) return r;
  }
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

  await verifierQuantites(db, input);
  const disque = await espaceDisque();
  if (disque && disque.libre < ESPACE_LIBRE_MIN) {
    logger.error({ libreMo: Math.round(disque.libre / 1024 / 1024) }, 'Disque presque plein : envoi de document refusé');
    throw new AppError(503, 'STORAGE_FULL', 'Les envois de fichiers sont momentanément suspendus. Réessayez plus tard.');
  }

  const scan = await scanBuffer(input.buffer).catch((err) => {
    logger.error({ err }, 'Antivirus indisponible');
    throw new AppError(503, 'SCAN_UNAVAILABLE', 'Analyse antivirus indisponible. Réessayez dans quelques minutes.');
  });
  if (scan === 'infected') throw AppError.badRequest('INFECTED_FILE', 'Ce fichier a été bloqué par l’antivirus.');

  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const settingsDoc = await getSetting(db, 'storage.documents');
  const mime = type.mime;
  type Stored = { key: string; sizeBytes: number; storedBytes: number; encoding: string };
  const enregistrer = async (tx: DbOrTx, stored: Stored) => {
    const [doc] = await tx
      .insert(documents)
      .values({
        contextType: input.contextType,
        contextId: input.contextId,
        storageKey: stored.key,
        filename: cleanFilename(input.originalName, ext),
        mime,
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
  };
  /** Quantités recontrôlées sous verrou au moment de l'ajout : des envois simultanés ne dépassent pas la limite. */
  const reserver = async (tx: DbOrTx) => {
    for (const cle of [`dossier:${input.contextType}:${input.contextId}`, `compte:${input.uploadedById}`]) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${cle}, 0))`);
    await verifierQuantites(tx, input);
  };

  // Dédoublonnage : un fichier identique déjà stocké (même CV renvoyé, même pièce jointe) n'est pas réécrit sur le disque ;
  // la nouvelle ligne (son propre contexte et ses propres droits) pointe vers le même fichier.
  if (settingsDoc.dedupe) {
    const doc = await db.transaction(async (tx) => {
      await reserver(tx);
      const dup = await findDuplicate(tx, sha256, mime);
      return dup ? enregistrer(tx, { key: dup.storageKey, sizeBytes: dup.sizeBytes, storedBytes: dup.storedBytes ?? dup.sizeBytes, encoding: dup.encoding }) : null;
    });
    if (doc) return doc;
  }
  const opt = await optimizeDocument(input.buffer, ext, settingsDoc);
  const key = `${input.contextType}/${input.contextId}/${randomUUID()}.${ext}${opt.encoding === 'br' ? '.br' : ''}`;
  await storage.put('private', key, opt.data, opt.encoding === 'br' ? 'application/octet-stream' : mime);
  try {
    return await db.transaction(async (tx) => {
      await reserver(tx);
      // Taille servie au téléchargement : fichier optimisé, ou original pour un fichier compressé (décompressé à la volée)
      return enregistrer(tx, { key, sizeBytes: opt.encoding === 'br' ? input.buffer.length : opt.data.length, storedBytes: opt.data.length, encoding: opt.encoding });
    });
  } catch (err) {
    // Aucune ligne ne cite ce fichier : il ne doit pas rester sur le disque
    await storage.delete('private', key).catch((e: unknown) => logger.warn({ err: e, key }, 'Fichier de document non effacé'));
    throw err;
  }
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

/** Consultations recopiées par document dans le journal d'audit (le total est toujours exact). */
const CONSULTATIONS_MAX = 500;
/** Dossiers dont les noms de pièces désignent souvent une personne (« CIN Prénom Nom.pdf ») : nom jamais recopié. */
const NOM_CONFIDENTIEL = new Set(['lead', 'data_room', 'lab_order', 'career_cv', 'career_application']);

/**
 * Garde la preuve des consultations avant de supprimer des documents (A11-14) : le journal des téléchargements disparaît
 * avec la ligne du document. Réduite au nécessaire : qui (compte) et quand, sans adresse IP ni empreinte du fichier. Gardée
 * le temps du journal d'audit (réglage `audit.retentionMonths`, 60 mois par défaut), puis effacée avec lui.
 */
async function journaliserRetrait(tx: DbOrTx, docs: (typeof documents.$inferSelect)[], actorId: string | null): Promise<void> {
  for (const d of docs) {
    const rows = await tx
      .select({ userId: documentAccessLogs.userId, le: documentAccessLogs.createdAt, total: sql<number>`count(*) over ()::int` })
      .from(documentAccessLogs)
      .where(eq(documentAccessLogs.documentId, d.id))
      .orderBy(desc(documentAccessLogs.createdAt))
      .limit(CONSULTATIONS_MAX);
    await audit(tx, {
      actorId,
      action: 'document.deleted',
      targetType: 'document',
      targetId: d.id,
      meta: {
        contextType: d.contextType,
        contextId: d.contextId,
        ...(NOM_CONFIDENTIEL.has(d.contextType) ? {} : { filename: d.filename }),
        uploadedById: d.uploadedById,
        uploadedAt: d.createdAt,
        nbConsultations: rows[0]?.total ?? 0,
        consultations: rows.map(({ total: _t, ...r }) => r),
      },
    });
  }
}

/**
 * Supprime les lignes de documents choisies, après avoir gardé la preuve de leurs consultations. Seul chemin de suppression
 * des documents (A11-14, E11). `actorId` : qui les retire, null pour une purge automatique. Les fichiers s'effacent ensuite,
 * hors transaction, avec `releaseDocumentFiles`.
 */
export async function supprimerDocuments(tx: DbOrTx, where: SQL | undefined, actorId: string | null): Promise<(typeof documents.$inferSelect)[]> {
  const docs = await tx.select().from(documents).where(where).for('update');
  if (!docs.length) return [];
  await journaliserRetrait(tx, docs, actorId);
  await tx.delete(documents).where(inArray(documents.id, docs.map((d) => d.id)));
  return docs;
}

/** Retire un document. `actorId` : qui le retire (journal d'audit) ; absent, le journal ne nomme personne. */
export async function deleteDocument(db: Db, id: string, par: { actorId?: string | undefined } = {}) {
  const docs = await db.transaction((tx) => supprimerDocuments(tx, eq(documents.id, id), par.actorId ?? null));
  await releaseDocumentFiles(db, docs.map((d) => d.storageKey));
}

/**
 * Exécute `action` sur chaque fichier que plus aucun document ne cite (dédoublonnage : plusieurs documents peuvent partager
 * un même fichier), sous le verrou du fichier. À appeler APRÈS la suppression des lignes (transaction validée).
 */
export async function pourFichiersLibres(db: DbOrTx, keys: string[], action: (key: string) => Promise<void>): Promise<string[]> {
  const libres: string[] = [];
  for (const key of new Set(keys)) {
    await db.transaction(async (tx) => {
      await verrouillerFichier(tx, key);
      const [encore] = await tx.select({ id: documents.id }).from(documents).where(eq(documents.storageKey, key)).limit(1);
      if (encore) return;
      libres.push(key);
      await action(key);
    });
  }
  return libres;
}

/** Efface du disque les fichiers de documents supprimés que plus aucune ligne ne cite. Un échec est repris par le ménage. */
export async function releaseDocumentFiles(db: DbOrTx, keys: string[]): Promise<number> {
  return (await pourFichiersLibres(db, keys, (k) => storage.delete('private', k).catch((err: unknown) => logger.warn({ err, key: k }, 'Fichier de document non effacé')))).length;
}

/** Contenu d'un document tel que téléchargé (fichier compressé décompressé). */
export async function readDocument(doc: Pick<typeof documents.$inferSelect, 'storageKey' | 'encoding'>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of await storage.get('private', doc.storageKey)) chunks.push(c as Buffer);
  return decodeStored(Buffer.concat(chunks), doc.encoding);
}

/**
 * Ouvre un document pour le téléchargement et vérifie qu'il est lisible AVANT toute réponse (A04-2) : premiers octets lus,
 * décompression comprise. Fichier absent : 404 ; illisible : 500. L'appelant doit consommer ou détruire le flux.
 */
export async function openDocument(doc: Pick<typeof documents.$inferSelect, 'id' | 'storageKey' | 'encoding'>): Promise<Readable> {
  const absent = () => AppError.notFound('Ce fichier n’est plus disponible. Contactez l’équipe Wisal.');
  if (!(await storage.exists('private', doc.storageKey))) {
    logger.error({ documentId: doc.id, key: doc.storageKey }, 'Fichier de document absent du stockage');
    throw absent();
  }
  const fichier = await storage.get('private', doc.storageKey);
  // Empreinte 3D stockée compressée (Brotli) : décompressée à la volée, le client reçoit le fichier d'origine
  const flux: Readable = doc.encoding === 'br' ? pipeline(fichier, createBrotliDecompress(), () => undefined) : fichier;
  // Écouteur permanent : une erreur entre deux étapes ne doit jamais arrêter l'API (elle reste visible par `pipeline`)
  flux.on('error', () => undefined);
  try {
    await once(flux, 'readable');
  } catch (err) {
    flux.destroy();
    logger.error({ err, documentId: doc.id, key: doc.storageKey }, 'Fichier de document illisible');
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw absent();
    throw new AppError(500, 'FILE_UNREADABLE', 'Ce fichier ne peut pas être lu. Contactez l’équipe Wisal.');
  }
  return flux;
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
