import { termLabels } from '../taxonomy/taxonomy.cache.js';
import { Router } from 'express';
import multer from 'multer';
import { isExistenceProbe } from '../../shared/middlewares/probe.js';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { listLabels, refreshContentCache } from '../content/content.service.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { valuationLimiter } from '../../shared/middlewares/rateLimit.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { TRANSFER_PUBLISHERS } from '../account/publication.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { deleteDocument, getDocument, listDocuments, MAX_DOCUMENT_BYTES, signedLink, storeDocument } from '../documents/documents.service.js';
import * as listingsSvc from '../listings/listings.service.js';
import { deleteListing, republishListing } from '../listings/listings.delete.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import { getSetting } from '../settings/settings.service.js';
import { promisedCallback } from '../leads/leads.parcours.js';
import { NDA_TEXT, NDA_VERSION } from './transfer.nda.js';
import {
  accessRequestSchema,
  createTransferSchema,
  financeDealSchema,
  PRACTICE_TYPES,
  REVENUE_RANGES,
  searchTransferQuery,
  shareConsentSchema,
  TRANSFER_TRANSACTIONS,
  updateTransferSchema,
  valuationSchema,
} from './transfer.schema.js';
import * as svc from './transfer.service.js';

export const transferRouter = Router();
const idParams = z.object({ id: z.uuid() });
const photoUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_IMAGE_BYTES, files: 10, fields: 5 } });
const docUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 5 } });

async function loadEditable(id: string, userId: string) {
  const l = await listingsSvc.getListingOr404(db, id, userId);
  if (l.rubric !== 'transfer') throw AppError.notFound('Annonce introuvable.');
  await listingsSvc.assertCanEdit(l, userId);
  return l;
}

// ------------------------------------------------------------ Public
transferRouter.get('/meta', async (_req, res) => {
  await refreshContentCache(db);
  res.json({ transactions: termLabels('transfer.transaction', TRANSFER_TRANSACTIONS), practiceTypes: termLabels('transfer.practice', PRACTICE_TYPES), revenueRanges: listLabels('option.tranche_ca', REVENUE_RANGES) });
});

transferRouter.get('/nda', (_req, res) => {
  res.json({ version: NDA_VERSION, text: NDA_TEXT });
});

/** Accord facultatif « mon nom et mon message au cédant » : texte à montrer et version à renvoyer avec la demande. */
transferRouter.get('/share-consent', async (_req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await svc.shareConsent(db));
});

transferRouter.get('/pricing', async (_req, res) => {
  const fees = await getSetting(db, 'transfer.feeFormulas');
  res.json({ active: fees.formulas.find((f) => f.key === fees.active), formulas: fees.formulas });
});

transferRouter.post('/valuation', valuationLimiter, validate({ body: valuationSchema }), async (req, res) => {
  res.json(await svc.estimateValue(db, req.body));
});

transferRouter.get('/listings', validate({ query: searchTransferQuery }), async (req, res) => {
  const { featured, ...q } = req.validatedQuery as z.infer<typeof searchTransferQuery>;
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await listingsSvc.searchListings(db, 'transfer', q, { withFeatured: featured !== 'false' }));
});

transferRouter.get('/listings/:slug', optionalAuth, validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{3,120}$/) }) }), async (req, res) => {
  // L'annonceur y lit plus que le public (prix masqué, adresse) : jamais gardé par un cache
  res.set('Cache-Control', 'private, no-store');
  res.json(await listingsSvc.getListingBySlug(db, 'transfer', String(req.params.slug), req.auth?.userId, { countView: !isExistenceProbe(req) }));
});

// ------------------------------------------------------------ Repreneur
transferRouter.get('/my-requests', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json({ items: await svc.myRequests(db, req.auth!.userId) });
});

/** Donner ou retirer cet accord plus tard. Retiré : le cédant ne voit plus ni le nom ni le message. */
transferRouter.post('/my-requests/:id/share', requireAuth, validate({ params: idParams, body: shareConsentSchema }), async (req, res) => {
  await svc.setShareConsent(db, req.auth!.userId, String(req.params.id), req.body.consentVersion);
  res.status(204).end();
});
transferRouter.delete('/my-requests/:id/share', requireAuth, validate({ params: idParams }), async (req, res) => {
  await svc.setShareConsent(db, req.auth!.userId, String(req.params.id), null);
  res.status(204).end();
});

transferRouter.post('/listings/:id/access', requireAuth, validate({ params: idParams, body: accessRequestSchema }), async (req, res) => {
  const r = await svc.requestAccess(db, { listingId: String(req.params.id), buyerId: req.auth!.userId, message: req.body.message, ndaVersion: req.body.ndaVersion, shareConsentVersion: req.body.shareConsentVersion, cabinetProjectId: req.body.cabinetProjectId, ip: req.ip, userAgent: req.get('user-agent') });
  res.status(201).json({ id: r.id, status: r.status });
});

transferRouter.post('/listings/:id/finance', requireAuth, validate({ params: idParams, body: financeDealSchema }), async (req, res) => {
  const lead = await svc.financeDeal(db, String(req.params.id), req.auth!.userId, req.body);
  res.status(201).json({ reference: lead.reference, callbackBy: await promisedCallback(db, lead) });
});

transferRouter.get('/listings/:id/documents', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await listingsSvc.getListingOr404(db, String(req.params.id), req.auth!.userId);
  if (l.rubric !== 'transfer') throw AppError.notFound();
  const role = await svc.assertRoomAccess(db, l, req.auth!.userId);
  const items = await listDocuments(db, 'data_room', l.id);
  // Motif de vente : ici seulement, une fois le dossier ouvert (confidentialité acceptée, accord du cédant)
  res.json({ role, items, saleReason: (l.details as { reason?: string } | null)?.reason ?? null, ...(role === 'editor' ? { accessLog: await svc.roomLog(db, l, items.map((i) => i.id), req.auth!.userId) } : {}) });
});

transferRouter.get('/documents/:id/link', requireAuth, validate({ params: idParams }), async (req, res) => {
  const doc = await getDocument(db, String(req.params.id));
  if (doc.contextType !== 'data_room') throw AppError.notFound();
  // Pièce d'une annonce en attente : introuvable, comme son annonce
  const l = await listingsSvc.getListingOr404(db, doc.contextId, req.auth!.userId).catch(() => { throw AppError.notFound('Document introuvable.'); });
  await svc.assertRoomAccess(db, l, req.auth!.userId);
  res.json(signedLink(doc.id, req.auth!.userId));
});

// ------------------------------------------------------------ Cédant
transferRouter.get('/my-listings', requireAuth, async (req, res) => {
  res.json({ items: await listingsSvc.myListings(db, req.auth!.userId, 'transfer') });
});

transferRouter.post('/my-listings', requireAuth, validate({ body: createTransferSchema }), async (req, res) => {
  const [me] = await db.query.users.findMany({ where: (u, { eq }) => eq(u.id, req.auth!.userId), columns: { accountType: true, kind: true } });
  if (!me || (me.kind !== 'staff' && !TRANSFER_PUBLISHERS.has(me.accountType))) throw AppError.forbidden('Réservé aux praticiens (cession) et aux repreneurs (recherche).');
  if (me.kind !== 'staff' && (req.body.transaction === 'wanted') !== (me.accountType === 'buyer')) {
    throw AppError.badRequest('INVALID_TRANSACTION', 'Un praticien publie une cession, un repreneur publie une recherche.');
  }
  const l = await listingsSvc.createListing(db, 'transfer', req.auth!.userId, req.body, (id) => [{ user: `listing:${id}`, relation: 'deal', object: svc.roomRef(id) }]);
  res.status(201).json({ id: l.id, slug: l.slug, status: l.status });
});

transferRouter.patch('/my-listings/:id', requireAuth, validate({ params: idParams, body: updateTransferSchema }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await listingsSvc.updateListing(db, l, req.body, req.auth!.userId);
  res.json({ id: u.id, slug: u.slug, status: u.status });
});

transferRouter.post('/my-listings/:id/photos', requireAuth, validate({ params: idParams }), photoUpload.array('photos', 10), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  const photos = await listingsSvc.addPhotos(db, l, files.map((f) => f.buffer), req.auth!.userId);
  res.status(201).json({ items: photos.map((p) => ({ id: p.id })), status: (await listingsSvc.getListingOr404(db, l.id)).status });
});

transferRouter.post('/my-listings/:id/submit', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await listingsSvc.submitListing(db, l, req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

transferRouter.post('/my-listings/:id/renew', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  res.json(await listingsSvc.renewListing(db, l, req.auth!.userId));
});

/** Retrait de l'annonce par le cédant (comme Immo et Emploi) : elle disparaît du site, de la recherche et du plan du site. */
transferRouter.post('/my-listings/:id/archive', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await listingsSvc.archiveListing(db, l, req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

transferRouter.delete('/my-listings/:id/photos/:photoId', requireAuth, validate({ params: z.object({ id: z.uuid(), photoId: z.uuid() }) }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  await listingsSvc.deletePhoto(db, l, String(req.params.photoId), req.auth!.userId);
  res.status(204).end();
});

transferRouter.post('/my-listings/:id/photos/order', requireAuth, validate({ params: idParams, body: z.strictObject({ ids: z.array(z.uuid()).min(1).max(20) }) }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  await listingsSvc.reorderPhotos(db, l, req.body.ids, req.auth!.userId);
  res.status(204).end();
});

/** Remise en ligne d'une annonce retirée : elle repasse en vérification. */
transferRouter.post('/my-listings/:id/republish', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await listingsSvc.submitListing(db, await republishListing(db, l, req.auth!.userId), req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

/** Suppression définitive (propriétaire uniquement) si aucune demande d'accès au dossier ni paiement n'est lié. */
transferRouter.delete('/my-listings/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await listingsSvc.getListingOr404(db, String(req.params.id));
  if (l.rubric !== 'transfer') throw AppError.notFound('Annonce introuvable.');
  await deleteListing(db, l.id, req.auth!.userId, req.ip);
  res.status(204).end();
});

/** Toutes les demandes d'accès au dossier reçues sur les annonces du cédant (déjà pré-qualifiées par l'équipe Wisal). */
transferRouter.get('/my-access-requests', requireAuth, async (req, res) => {
  res.json({ items: await svc.listRequests(db, req.auth!.userId, { ownerId: req.auth!.userId, forSeller: true }) });
});

transferRouter.get('/my-listings/:id/access-requests', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  // Le cédant ne voit que les repreneurs déjà pré-qualifiés par l'équipe Wisal
  res.json({ items: await svc.listRequests(db, req.auth!.userId, { listingId: l.id, forSeller: true }) });
});

transferRouter.post(
  '/my-listings/:id/access-requests/:requestId',
  requireAuth,
  validate({ params: z.object({ id: z.uuid(), requestId: z.uuid() }), body: z.strictObject({ decision: z.enum(['approve', 'decline', 'revoke', 'reopen']) }) }),
  async (req, res) => {
    const l = await loadEditable(String(req.params.id), req.auth!.userId);
    if (req.body.decision === 'revoke') return void res.json(await svc.revokeAccess(db, String(req.params.requestId), req.auth!.userId, l.id));
    if (req.body.decision === 'reopen') return void res.json(await svc.reopenAccess(db, String(req.params.requestId), req.auth!.userId, l.id));
    // Jamais la ligne entière : elle contient l'adresse IP et le navigateur du repreneur (preuve de l'engagement)
    const r = await svc.sellerDecide(db, l, String(req.params.requestId), req.body.decision, req.auth!.userId);
    res.json({ id: r.id, status: r.status });
  },
);

transferRouter.post('/my-listings/:id/documents', requireAuth, validate({ params: idParams }), docUpload.single('file'), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  const doc = await storeDocument(db, { contextType: 'data_room', contextId: l.id, buffer: req.file.buffer, originalName: req.file.originalname, uploadedById: req.auth!.userId });
  res.status(201).json({ id: doc.id, filename: doc.filename, sizeBytes: doc.sizeBytes });
});

transferRouter.delete('/my-listings/:id/documents/:docId', requireAuth, validate({ params: z.object({ id: z.uuid(), docId: z.uuid() }) }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const doc = await getDocument(db, String(req.params.docId));
  if (doc.contextType !== 'data_room' || doc.contextId !== l.id) throw AppError.notFound();
  await deleteDocument(db, doc.id, { actorId: req.auth!.userId });
  res.status(204).end();
});

// ------------------------------------------------------------ Équipe Wisal : pré-qualification
export const adminTransferRouter = Router();
adminTransferRouter.use(requireAuth, requireRelation('can_manage_leads', () => PLATFORM));

adminTransferRouter.get('/access-requests', validate({ query: z.object({ status: z.enum(['requested', 'prequalified', 'approved', 'declined']).default('requested') }) }), async (req, res) => {
  const q = req.validatedQuery as { status: 'requested' | 'prequalified' | 'approved' | 'declined' };
  res.json({ items: await svc.listRequests(db, req.auth!.userId, { status: q.status }) });
});

adminTransferRouter.post('/access-requests/:id', validate({ params: idParams, body: z.strictObject({ decision: z.enum(['prequalify', 'decline', 'revoke', 'reopen']) }) }), async (req, res) => {
  if (req.body.decision === 'revoke') return void res.json(await svc.revokeAccess(db, String(req.params.id), req.auth!.userId));
  if (req.body.decision === 'reopen') return void res.json(await svc.reopenAccess(db, String(req.params.id), req.auth!.userId));
  res.json(await svc.staffReview(db, String(req.params.id), req.body.decision, req.auth!.userId));
});
