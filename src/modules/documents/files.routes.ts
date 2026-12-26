import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { listings } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { assertCanReadCv } from '../career/career.service.js';
import { visibleTo } from '../listings/listings.hold.js';
import { getDocument, logAccess, openDocument, verifyLink } from './documents.service.js';

/** Téléchargement d'un document privé par lien signé (5 min, lié à l'utilisateur connecté). */
export const filesRouter = Router();

filesRouter.get('/:token', requireAuth, async (req, res) => {
  const documentId = verifyLink(String(req.params.token), req.auth!.userId);
  const doc = await getDocument(db, documentId);
  // Lien reçu avant que la cession soit mise en attente : la pièce n'existe plus pour lui (T2)
  if (doc.contextType === 'data_room') {
    const [l] = await db.select({ heldAt: listings.heldAt, heldOrganizationId: listings.heldOrganizationId, ownerId: listings.ownerId }).from(listings).where(eq(listings.id, doc.contextId));
    if (l) await visibleTo(l, req.auth!.userId).catch(() => { throw AppError.notFound('Document introuvable.'); });
  }
  // CV : droit relu à chaque téléchargement (candidature retirée, départ, rôle changé depuis l'envoi du lien)
  if (doc.contextType === 'career_cv' || doc.contextType === 'career_application') await assertCanReadCv(db, doc, req.auth!.userId);
  const flux = await openDocument(doc);
  try {
    // Consultation journalisée seulement si le fichier est lisible, et avant d'envoyer le premier octet
    await logAccess(db, doc.id, req.auth!.userId, req.ip);
  } catch (err) {
    flux.destroy();
    throw err;
  }
  res.set({
    'Content-Type': doc.mime,
    'Content-Length': String(doc.sizeBytes),
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  try {
    // Taille annoncée et taille envoyée doivent coïncider : sinon le client attendrait la suite sans fin
    await pipeline(
      flux,
      async function* (morceaux: AsyncIterable<Buffer>) {
        let envoyes = 0;
        for await (const m of morceaux) {
          envoyes += m.length;
          if (envoyes > doc.sizeBytes) break;
          yield m;
        }
        if (envoyes !== doc.sizeBytes) throw new Error(`Taille inattendue : ${envoyes} octets au lieu de ${doc.sizeBytes}`);
      },
      res,
    );
  } catch (err) {
    // Réponse déjà commencée : la connexion est coupée, le client voit un téléchargement incomplet (jamais un faux succès)
    res.destroy();
    if ((err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') logger.error({ err, documentId: doc.id }, 'Téléchargement interrompu');
  }
});
