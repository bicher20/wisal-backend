import { randomBytes } from 'node:crypto';
import { listLabels, refreshContentCache } from '../content/content.service.js';
import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { guestContactEmailLimiter, guestContactIpLimiter } from '../../shared/middlewares/rateLimit.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { RESALE_PUBLISHERS } from '../account/publication.js';
import { check, peut, PLATFORM, requireRelation } from '../authz/authz.service.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import { promisedCallback } from '../leads/leads.parcours.js';
import { importCatalog, templateCsv } from './equip.import.js';
import {
  catalogQuery,
  categoryInput,
  compareSchema,
  CONDITIONS,
  createProductSchema,
  guestQuoteSchema,
  PRICE_MODES,
  quoteSchema,
  resaleSchema,
  updateResaleSchema,
  SERVICES,
  updateProductSchema,
} from './equip.schema.js';
import * as svc from './equip.service.js';
import { archiveProduct, deleteProduct, republishProduct } from '../listings/listings.delete.js';
import * as trashSvc from '../admin-content/admin-content.catalog.js';

const idParams = z.object({ id: z.uuid() });
const photoUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_IMAGE_BYTES, files: 10, fields: 5 } });
const importUpload = multer({ storage: memoireBornee(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 5 } });

// ------------------------------------------------------------ Public
export const equipRouter = Router();

equipRouter.get('/meta', async (_req, res) => {
  await refreshContentCache(db);
  res.json({ conditions: listLabels('option.etat_equipement', CONDITIONS), priceModes: listLabels('option.mode_prix_equipement', PRICE_MODES), services: listLabels('option.services_equipement', SERVICES), categories: await svc.publicCategoryTree(db) });
});

equipRouter.get('/products', validate({ query: catalogQuery }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await svc.searchCatalog(db, req.validatedQuery as z.infer<typeof catalogQuery>));
});

equipRouter.get('/products/:slug', optionalAuth, validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{2,200}$/) }) }), async (req, res) => {
  const [canManage, canReview] = req.auth ? await Promise.all((['can_manage_catalog', 'can_moderate'] as const).map((r) => peut(req.auth!.userId, r, PLATFORM))) : [];
  const viewer = req.auth ? { id: req.auth.userId, canManage: canManage === true, canReview: canReview === true } : undefined;
  res.json(await svc.getProduct(db, String(req.params.slug), viewer));
});

equipRouter.post('/compare', validate({ body: compareSchema }), async (req, res) => {
  res.json(await svc.compare(db, req.body.ids));
});

const guestOnly =
  (mw: RequestHandler): RequestHandler =>
  (req, res, next) =>
    req.auth ? next() : mw(req, res, next);

/** Devis, démo ou rappel — avec ou sans compte (visiteur : nom, email, téléphone ; limité par IP et par email). */
equipRouter.post(
  '/requests',
  optionalAuth,
  guestOnly(guestContactIpLimiter),
  (req, res, next) => validate({ body: req.auth ? quoteSchema : guestQuoteSchema })(req, res, next),
  guestOnly(guestContactEmailLimiter),
  async (req, res) => {
    if (req.auth) {
      const lead = await svc.requestQuote(db, req.auth.userId, req.body);
      res.status(201).json({ reference: lead.reference, callbackBy: await promisedCallback(db, lead) });
      return;
    }
    const { name, email, phone, website, ...input } = req.body as z.infer<typeof guestQuoteSchema>;
    if (website) {
      // Robot : même réponse qu'un succès, rien n'est créé
      res.status(202).json({ reference: `WSL-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`, callbackBy: await promisedCallback(db, { createdAt: new Date() }) });
      return;
    }
    const lead = await svc.requestQuote(db, { name, email, phone }, input);
    res.status(201).json({ reference: lead.reference, callbackBy: await promisedCallback(db, lead) });
  },
);

// ------------------------------------------------------------ Revente par un praticien (vérifiée par Wisal)
equipRouter.get('/my-resales', requireAuth, async (req, res) => {
  res.json({ items: await svc.myResales(db, req.auth!.userId) });
});

equipRouter.post('/my-resales', requireAuth, validate({ body: resaleSchema }), async (req, res) => {
  const [me] = await db.query.users.findMany({ where: (u, { eq }) => eq(u.id, req.auth!.userId), columns: { accountType: true } });
  if (!me || !RESALE_PUBLISHERS.has(me.accountType)) throw AppError.forbidden('La revente de matériel est réservée aux praticiens.');
  const { yearOfPurchase, ...rest } = req.body as z.infer<typeof resaleSchema>;
  const p = await svc.createProduct(
    db,
    { ...rest, specs: { ...rest.specs, ...(yearOfPurchase ? { 'Année d’achat': String(yearOfPurchase) } : {}) }, priceMode: 'shown', sellerType: 'practitioner', sellerId: req.auth!.userId, status: 'draft' },
    req.auth!.userId,
  );
  res.status(201).json({ id: p.id, slug: p.slug, status: p.status });
});

async function loadResale(id: string, userId: string) {
  const p = await svc.getProductOr404(db, id);
  if (p.sellerId !== userId) throw AppError.forbidden();
  return p;
}

equipRouter.post('/my-resales/:id/photos', requireAuth, validate({ params: idParams }), photoUpload.array('photos', 10), async (req, res) => {
  const p = await loadResale(String(req.params.id), req.auth!.userId);
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  // Photo changée sur une revente en ligne : nouvelle vérification, le badge « Vérifié par Wisal » ne couvre que ce que l'équipe a vu
  const photos = await svc.addProductPhotos(db, p, files.map((f) => f.buffer), req.auth!.userId);
  res.status(201).json({ items: photos.map((x) => ({ id: x.id })), status: (await svc.getProductOr404(db, p.id)).status });
});

equipRouter.post('/my-resales/:id/submit', requireAuth, validate({ params: idParams }), async (req, res) => {
  const p = await loadResale(String(req.params.id), req.auth!.userId);
  const u = await svc.submitResale(db, p, req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

equipRouter.get('/my-resales/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.resaleDetail(db, await loadResale(String(req.params.id), req.auth!.userId)));
});

equipRouter.patch('/my-resales/:id', requireAuth, validate({ params: idParams, body: updateResaleSchema }), async (req, res) => {
  const p = await loadResale(String(req.params.id), req.auth!.userId);
  const u = await svc.updateResale(db, p, req.body as z.infer<typeof updateResaleSchema>, req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

equipRouter.delete('/my-resales/:id/photos/:photoId', requireAuth, validate({ params: z.object({ id: z.uuid(), photoId: z.uuid() }) }), async (req, res) => {
  const p = await loadResale(String(req.params.id), req.auth!.userId);
  await svc.deleteProductPhoto(db, p, String(req.params.photoId), req.auth!.userId);
  res.status(204).end();
});

equipRouter.post('/my-resales/:id/photos/order', requireAuth, validate({ params: idParams, body: z.strictObject({ ids: z.array(z.uuid()).min(1).max(20) }) }), async (req, res) => {
  await svc.reorderProductPhotos(db, await loadResale(String(req.params.id), req.auth!.userId), req.body.ids);
  res.status(204).end();
});

/** Retrait : la revente disparaît du site ; elle reste dans l'espace du vendeur, republiable. */
equipRouter.post('/my-resales/:id/archive', requireAuth, validate({ params: idParams }), async (req, res) => {
  const u = await archiveProduct(db, await loadResale(String(req.params.id), req.auth!.userId), req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

/** Republier une revente retirée : nouvelle vérification par l'équipe Wisal (2 photos au moins). */
equipRouter.post('/my-resales/:id/republish', requireAuth, validate({ params: idParams }), async (req, res) => {
  const p = await loadResale(String(req.params.id), req.auth!.userId);
  const u = await svc.submitResale(db, await republishProduct(db, p, req.auth!.userId), req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

/** Suppression définitive par le vendeur (OpenFGA `can_delete`), photos effacées. */
equipRouter.delete('/my-resales/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  await deleteProduct(db, String(req.params.id), req.auth!.userId, req.ip);
  res.status(204).end();
});

// ------------------------------------------------------------ Catalogue (équipe Wisal)
export const adminEquipRouter = Router();
adminEquipRouter.use(requireAuth);
const catalog = requireRelation('can_manage_catalog', () => PLATFORM);

adminEquipRouter.get('/categories', catalog, async (_req, res) => {
  res.json({ items: await svc.categoryTree(db, true) });
});
adminEquipRouter.post('/categories', catalog, validate({ body: categoryInput }), async (req, res) => {
  res.status(201).json(await svc.upsertCategory(db, req.body, req.auth!.userId));
});
adminEquipRouter.patch('/categories/:id', catalog, validate({ params: idParams, body: categoryInput }), async (req, res) => {
  res.json(await svc.upsertCategory(db, req.body, req.auth!.userId, String(req.params.id)));
});

const adminList = z.object({
  status: z.enum(['draft', 'pending_review', 'published', 'rejected', 'archived']).optional(),
  seller: z.enum(['wisal', 'practitioner']).optional(),
  q: z.string().trim().max(100).optional(),
  trash: z.enum(['exclude', 'only']).default('exclude'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
/** Catalogue : liste entière. Modération, qui vérifie les reventes : les produits des praticiens seulement (A10-4), jamais un brouillon
 * ni une revente retirée (S8). */
adminEquipRouter.get('/products', requireRelation('can_access_admin', () => PLATFORM), validate({ query: adminList }), async (req, res) => {
  const [all, review] = await Promise.all((['can_manage_catalog', 'can_moderate'] as const).map((r) => check(req.auth!.userId, r, PLATFORM)));
  if (!all && !review) throw AppError.forbidden();
  const query = req.validatedQuery as z.infer<typeof adminList>;
  if (!all && query.seller === 'wisal') throw AppError.forbidden();
  res.json({ items: await svc.adminListProducts(db, all ? query : { ...query, soumises: true }) });
});
adminEquipRouter.post('/products', catalog, validate({ body: createProductSchema }), async (req, res) => {
  const p = await svc.createProduct(db, { ...req.body, sellerType: 'wisal', status: 'draft' }, req.auth!.userId);
  res.status(201).json({ id: p.id, slug: p.slug, status: p.status });
});
adminEquipRouter.patch('/products/:id', catalog, validate({ params: idParams, body: updateProductSchema }), async (req, res) => {
  const p = await svc.updateProduct(db, String(req.params.id), req.body, req.auth!.userId);
  res.json({ id: p.id, status: p.status });
});
adminEquipRouter.post('/products/:id/status', catalog, validate({ params: idParams, body: z.strictObject({ status: z.enum(['draft', 'published', 'archived']), updatedAt: z.coerce.date().optional() }) }), async (req, res) => {
  const current = await svc.getProductOr404(db, String(req.params.id));
  if (current.sellerType === 'practitioner') throw AppError.badRequest('USE_VERIFICATION', 'Utilisez la vérification pour les produits de praticiens.');
  const p = await svc.updateProduct(db, current.id, { status: req.body.status }, req.auth!.userId, req.body.updatedAt);
  res.json({ id: p.id, status: p.status });
});
adminEquipRouter.post('/products/:id/photos', catalog, validate({ params: idParams }), photoUpload.array('photos', 10), async (req, res) => {
  const p = await svc.getProductOr404(db, String(req.params.id));
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  res.status(201).json({ items: (await svc.addProductPhotos(db, p, files.map((f) => f.buffer))).map((x) => ({ id: x.id })) });
});

adminEquipRouter.get('/import/template.csv', catalog, (_req, res) => {
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="modele-catalogue-wisal.csv"' });
  res.send(templateCsv());
});
adminEquipRouter.post('/import', catalog, importUpload.single('file'), async (req, res) => {
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  const dryRun = req.query.dryRun !== 'false';
  res.json(await importCatalog(db, req.file.buffer, dryRun, req.auth!.userId));
});

// Vérification des reventes de praticiens par les modérateurs
adminEquipRouter.post(
  '/resales/:id/verify',
  requireRelation('can_moderate', () => PLATFORM),
  validate({ params: idParams, body: z.strictObject({ decision: z.enum(['approve', 'reject']), reason: z.string().trim().min(3).max(500).optional(), updatedAt: z.coerce.date().optional() }) }),
  async (req, res) => {
    // `updatedAt` : version relue par la modération ; si la revente a changé depuis, rien n'est décidé (409 RESALE_CHANGED)
    const p = await svc.verifyResale(db, String(req.params.id), req.body.decision, req.body.reason, req.auth!.userId, req.body.updatedAt);
    res.json({ id: p.id, status: p.status, verifiedByWisal: p.verifiedByWisal });
  },
);

// Équipe Wisal (ADMIN-CRUD-2) : revente au nom d'un praticien, suppression douce (corbeille 30 jours) et restauration
const trashReason = z.strictObject({ reason: z.string().trim().min(3).max(500).optional() });
adminEquipRouter.post('/resales', catalog, validate({ body: resaleSchema.extend({ ownerId: z.uuid() }).strict() }), async (req, res) => {
  const p = await trashSvc.createResaleForPractitioner(db, req.body, req.auth!.userId, req.ip);
  res.status(201).json({ id: p.id, slug: p.slug, status: p.status });
});
adminEquipRouter.post('/resales/:id/submit', catalog, validate({ params: idParams }), async (req, res) => {
  const p = await trashSvc.submitResaleByStaff(db, String(req.params.id), req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status });
});
adminEquipRouter.delete('/products/:id', catalog, validate({ params: idParams, body: trashReason }), async (req, res) => {
  const p = await trashSvc.trashEquipProduct(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status, inTrash: true });
});
adminEquipRouter.post('/products/:id/restore', catalog, validate({ params: idParams }), async (req, res) => {
  const p = await trashSvc.restoreEquipProduct(db, String(req.params.id), req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status });
});
