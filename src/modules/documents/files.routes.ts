import { Router } from 'express';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { storage } from '../../shared/storage/storage.js';
import { createBrotliDecompress } from 'node:zlib';
import { getDocument, logAccess, verifyLink } from './documents.service.js';

/** Téléchargement d'un document privé par lien signé (5 min, lié à l'utilisateur connecté). */
export const filesRouter = Router();

filesRouter.get('/:token', requireAuth, async (req, res) => {
  const documentId = verifyLink(String(req.params.token), req.auth!.userId);
  const doc = await getDocument(db, documentId);
  await logAccess(db, doc.id, req.auth!.userId, req.ip);
  res.set({
    'Content-Type': doc.mime,
    'Content-Length': String(doc.sizeBytes),
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  const file = await storage.get('private', doc.storageKey);
  // Empreinte 3D stockée compressée (Brotli) : décompressée à la volée, le client reçoit le fichier d'origine
  if (doc.encoding === 'br') file.pipe(createBrotliDecompress()).pipe(res);
  else file.pipe(res);
});
