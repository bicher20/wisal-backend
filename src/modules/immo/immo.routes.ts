import { promisedCallback } from '../leads/leads.parcours.js';
import { termLabels } from '../taxonomy/taxonomy.cache.js';
import { textOf } from '../content/content.service.js';
import { listLabels, refreshContentCache } from '../content/content.service.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { isExistenceProbe } from '../../shared/middlewares/probe.js';
import { ipKeyGenerator } from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { guestContactEmailLimiter, guestContactIpLimiter, guestReportIpLimiter } from '../../shared/middlewares/rateLimit.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { IMMO_PUBLISHERS } from '../account/publication.js';
import { toGeoFilters } from '../geo/geo.schema.js';
import * as svc from '../listings/listings.service.js';
import { deleteListing, republishListing } from '../listings/listings.delete.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import {
  contactListingSchema,
  guestContactListingSchema,
  createImmoSchema,
  IMMO_CATEGORIES,
  IMMO_TRANSACTIONS,
  PRICE_UNITS,
  reportSchema,
  searchImmoQuery,
  updateImmoSchema,
} from './immo.schema.js';

export const immoRouter = Router();
const idParams = z.object({ id: z.uuid() });
const upload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_IMAGE_BYTES, files: 10, fields: 5 } });

async function loadEditable(id: string, userId: string) {
  const l = await svc.getListingOr404(db, id, userId);
  if (l.rubric !== 'immo') throw AppError.notFound('Annonce introuvable.');
  await svc.assertCanEdit(l, userId);
  return l;
}

// ------------------------------------------------------------ Public
immoRouter.get('/meta', async (_req, res) => {
  await refreshContentCache(db);
  res.json({ transactions: termLabels('immo.transaction', IMMO_TRANSACTIONS), categories: termLabels('immo.category', IMMO_CATEGORIES), priceUnits: listLabels('option.unite_prix_immo', PRICE_UNITS) });
});

immoRouter.get('/listings', validate({ query: searchImmoQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof searchImmoQuery>;
  const detailsFlags = [q.elevator ? 'elevator' : null, q.parking ? 'parking' : null].filter(Boolean) as string[];
  res.set('Cache-Control', 'public, max-age=60');
  const { seed, featured, nearLat, nearLng, radiusM, neighborhood, neighborhoodId, bbox, polygon, ...rest } = q;
  const geo = toGeoFilters({ nearLat, nearLng, radiusM, neighborhood, neighborhoodId, bbox, polygon });
  res.json(await svc.searchListings(db, 'immo', { ...rest, detailsFlags, geo }, { seed, withFeatured: featured !== 'false' }));
});

immoRouter.get('/barometer', async (_req, res) => {
  res.json({
    ...(await svc.priceBarometer(db, 'immo')),
    // Tant que Wisal n'a pas assez d'annonces, le front affiche les références publiques (en les citant)
    // rien-en-dur: noms des sources publiques citées (noms propres)
    externalReferences: [
      { name: 'Mubawab — guide des prix', url: 'https://www.mubawab.ma/fr/study-guide' },
      { name: 'Agenz — baromètre trimestriel', url: 'https://agenz.ma' },
      { name: 'Bank Al-Maghrib — indice des prix des actifs immobiliers (IPAI)', url: 'https://www.bkam.ma' },
    ],
  });
});

immoRouter.get('/listings/:slug', optionalAuth, validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{3,120}$/) }) }), async (req, res) => {
  // L'annonceur y lit plus que le public (prix masqué, adresse) : jamais gardé par un cache
  res.set('Cache-Control', 'private, no-store');
  res.json(await svc.getListingBySlug(db, 'immo', String(req.params.slug), req.auth?.userId, { countView: !isExistenceProbe(req) }));
});

immoRouter.post('/listings/:id/report', optionalAuth, (req, res, next) => (req.auth ? next() : guestReportIpLimiter(req, res, next)), validate({ params: idParams, body: reportSchema }), async (req, res) => {
  await svc.reportListing(db, String(req.params.id), req.auth?.userId ?? null, req.body.reason, req.body.details, ipKeyGenerator(req.ip ?? ''));
  res.status(202).json({ message: textOf('api.immo.signalement_recu') });
});

/**
 * Contact d'une annonce, avec ou sans compte.
 * - connecté : { message, partnerConsent, source } ;
 * - visiteur : + { name, email, phone }, limité par IP et par email, champ piège `website`.
 * Réponse : 201 { reference, lead: { id, reference } }.
 */
const guestOnly =
  (mw: RequestHandler): RequestHandler =>
  (req, res, next) =>
    req.auth ? next() : mw(req, res, next);

immoRouter.post(
  '/listings/:id/contact',
  optionalAuth,
  validate({ params: idParams }),
  guestOnly(guestContactIpLimiter),
  (req, res, next) => validate({ body: req.auth ? contactListingSchema : guestContactListingSchema })(req, res, next),
  guestOnly(guestContactEmailLimiter),
  async (req, res) => {
    if (req.auth) {
      const lead = await svc.contactListing(db, String(req.params.id), req.auth.userId, req.body);
      res.status(201).json({ reference: lead.reference, callbackBy: await promisedCallback(db, lead), lead: { id: lead.id, reference: lead.reference } });
      return;
    }
    const { name, email, phone, website, ...input } = req.body as z.infer<typeof guestContactListingSchema>;
    if (website) {
      // Robot : même réponse qu'un succès, rien n'est créé
      const reference = `WSL-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      res.status(202).json({ reference, callbackBy: await promisedCallback(db, { createdAt: new Date() }), lead: { id: randomUUID(), reference } });
      return;
    }
    const lead = await svc.contactListing(db, String(req.params.id), { name, email, phone }, input);
    res.status(201).json({ reference: lead.reference, callbackBy: await promisedCallback(db, lead), lead: { id: lead.id, reference: lead.reference } });
  },
);

// ------------------------------------------------------------ Connecté

immoRouter.get('/listings/:id/phone', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.revealPhone(db, String(req.params.id), req.auth!.userId, req.ip));
});

immoRouter.post('/listings/:id/favorite', requireAuth, validate({ params: idParams }), async (req, res) => {
  await svc.toggleFavorite(db, req.auth!.userId, String(req.params.id), true);
  res.status(204).end();
});
immoRouter.delete('/listings/:id/favorite', requireAuth, validate({ params: idParams }), async (req, res) => {
  await svc.toggleFavorite(db, req.auth!.userId, String(req.params.id), false);
  res.status(204).end();
});

// ------------------------------------------------------------ Espace annonceur
immoRouter.get('/my-listings', requireAuth, async (req, res) => {
  res.json({ items: await svc.myListings(db, req.auth!.userId, 'immo') });
});

immoRouter.post('/my-listings', requireAuth, validate({ body: createImmoSchema }), async (req, res) => {
  const [me] = await db.query.users.findMany({ where: (u, { eq }) => eq(u.id, req.auth!.userId), columns: { accountType: true, kind: true } });
  if (!me || (me.kind !== 'staff' && !IMMO_PUBLISHERS.has(me.accountType))) {
    throw AppError.forbidden('Seuls les praticiens, agences, propriétaires et l’équipe Wisal publient des annonces Immo.');
  }
  const l = await svc.createListing(db, 'immo', req.auth!.userId, req.body);
  res.status(201).json({ id: l.id, slug: l.slug, status: l.status });
});

immoRouter.patch('/my-listings/:id', requireAuth, validate({ params: idParams, body: updateImmoSchema }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await svc.updateListing(db, l, req.body, req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

immoRouter.post('/my-listings/:id/photos', requireAuth, validate({ params: idParams }), upload.array('photos', 10), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  const photos = await svc.addPhotos(db, l, files.map((f) => f.buffer), req.auth!.userId);
  res.status(201).json({ items: photos.map((p) => ({ id: p.id, position: p.position })), status: (await svc.getListingOr404(db, l.id)).status });
});

immoRouter.delete('/my-listings/:id/photos/:photoId', requireAuth, validate({ params: z.object({ id: z.uuid(), photoId: z.uuid() }) }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  await svc.deletePhoto(db, l, String(req.params.photoId), req.auth!.userId);
  res.status(204).end();
});

immoRouter.post('/my-listings/:id/photos/order', requireAuth, validate({ params: idParams, body: z.strictObject({ ids: z.array(z.uuid()).min(1).max(20) }) }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  await svc.reorderPhotos(db, l, req.body.ids, req.auth!.userId);
  res.status(204).end();
});

immoRouter.post('/my-listings/:id/submit', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await svc.submitListing(db, l, req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

immoRouter.post('/my-listings/:id/renew', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await svc.renewListing(db, l, req.auth!.userId);
  res.json({ id: u.id, status: u.status, expiresAt: u.expiresAt });
});

immoRouter.post('/my-listings/:id/archive', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await svc.archiveListing(db, l, req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

/** Remise en ligne d'une annonce retirée : nouvelle vérification par l'équipe Wisal (ou publication directe si annonceur de confiance). */
immoRouter.post('/my-listings/:id/republish', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditable(String(req.params.id), req.auth!.userId);
  const u = await svc.submitListing(db, await republishListing(db, l, req.auth!.userId), req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

/** Suppression définitive (propriétaire uniquement, OpenFGA) si rien n'est lié à l'annonce ; sinon 409 avec la raison. */
immoRouter.delete('/my-listings/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await svc.getListingOr404(db, String(req.params.id));
  if (l.rubric !== 'immo') throw AppError.notFound('Annonce introuvable.');
  await deleteListing(db, l.id, req.auth!.userId, req.ip);
  res.status(204).end();
});
