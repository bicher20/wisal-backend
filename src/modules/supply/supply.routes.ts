import * as tagsSvc from '../tags/tags.service.js';
import { textOf } from '../content/content.service.js';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { isTest } from '../../config/env.js';
import { db } from '../../db/client.js';
import { redisBacked } from '../../shared/middlewares/rateLimit.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { peut, PLATFORM, requireRelation } from '../authz/authz.service.js';
import { getSetting } from '../settings/settings.service.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import * as admin from './supply.admin.js';
import * as trashSvc from '../admin-content/admin-content.catalog.js';
import { renderPdf } from './supply.pdf.js';
import {
  adminOrdersQuery,
  cancelSchema,
  cartItemSchema,
  catalogQuery,
  categoryInput,
  checkoutSchema,
  flashInput,
  flashUpdate,
  mergeSchema,
  orderAccessQuery,
  orderStatusInput,
  restockInput,
  payAgainSchema,
  productInput,
  productUpdate,
  promoInput,
  promoUpdate,
  quoteTotalsSchema,
  reviewSchema,
  shippingCityInput,
  variantInput,
  variantUpdate,
} from './supply.schema.js';
import * as svc from './supply.service.js';
import { effectiveSeller } from '../site/site.service.js';

const limit = (prefix: string, windowMs: number, max: number, key?: (req: Request) => string) =>
  rateLimit({
    windowMs,
    limit: isTest ? max * 20 : max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: () => ({ code: 'TOO_MANY_REQUESTS', message: textOf('api.limite.tentatives') }),
    // Panne de Redis : limite suspendue et journalisée (fail-open), voir shared/middlewares/rateLimit.ts
    ...redisBacked(prefix, 'open'),
    keyGenerator: key ?? ((req) => ipKeyGenerator(req.ip ?? '')),
  });
/** Consultation d'une commande par code + email : freine toute tentative de deviner un numéro. */
const orderLookupLimiter = limit('supply-order', 15 * 60 * 1000, 30);
/** Commandes : 10 par heure et par IP (les vraies commandes sont rares, les robots non). */
const checkoutLimiter = limit('supply-checkout', 60 * 60 * 1000, 10);

const CART_HEADER = 'x-cart-token';
function cartOwner(req: Request): svc.CartOwner | null {
  if (req.auth) return { userId: req.auth.userId };
  const t = req.get(CART_HEADER);
  return t && /^[A-Za-z0-9_-]{32,64}$/.test(t) ? { token: t } : null;
}
const viewer = (req: Request, email?: string): svc.Viewer => ({ userId: req.auth?.userId, email });
const code = z.object({ code: z.string().regex(/^S-[A-Z0-9]{10}$/i) });
const productSlug = z.object({ slug: z.string().regex(/^[a-z0-9-]{2,200}$/) });

// ------------------------------------------------------------ Public / client
export const supplyRouter = Router();

supplyRouter.get('/meta', async (_req, res) => {
  res.json(await svc.shopMeta(db));
});

supplyRouter.get('/products', validate({ query: catalogQuery }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await svc.searchCatalog(db, req.validatedQuery as z.infer<typeof catalogQuery>));
});

supplyRouter.get('/products/:slug', optionalAuth, validate({ params: productSlug }), async (req, res) => {
  const v = req.auth ? { userId: req.auth.userId, canManage: await peut(req.auth.userId, 'can_manage_catalog', PLATFORM) } : undefined;
  const p = await svc.getProduct(db, String(req.params.slug), v);
  res.json({ ...p, tagItems: await tagsSvc.tagsOfOne(db, 'product', p.id) });
});

supplyRouter.post('/products/:slug/reviews', requireAuth, validate({ params: productSlug, body: reviewSchema }), async (req, res) => {
  res.status(201).json(await svc.addReview(db, req.auth!.userId, String(req.params.slug), req.body));
});

// Panier (compte ou visiteur avec jeton X-Cart-Token)
supplyRouter.get('/cart', optionalAuth, async (req, res) => {
  res.json(await svc.getCart(db, cartOwner(req)));
});
supplyRouter.post('/cart/items', optionalAuth, validate({ body: cartItemSchema }), async (req, res) => {
  res.json(await svc.setCartItem(db, cartOwner(req), req.body.variantId, req.body.qty));
});
supplyRouter.post('/cart/merge', requireAuth, validate({ body: mergeSchema }), async (req, res) => {
  res.json(await svc.mergeCart(db, req.auth!.userId, req.body.token));
});

supplyRouter.post('/checkout/totals', optionalAuth, validate({ body: quoteTotalsSchema }), async (req, res) => {
  res.json(await svc.checkoutTotals(db, cartOwner(req), req.body, { userId: req.auth?.userId }));
});

supplyRouter.post('/checkout', optionalAuth, checkoutLimiter, validate({ body: checkoutSchema }), async (req, res) => {
  const result = await svc.placeOrder(db, cartOwner(req), req.body, req.auth?.userId ?? null);
  res.status(201).json(result);
});

// Commandes : liste (compte), détail / annulation / nouveau paiement / reçu (compte ou code + email)
supplyRouter.get('/orders', requireAuth, async (req, res) => {
  res.json({ items: await svc.myOrders(db, req.auth!.userId) });
});
supplyRouter.get('/orders/:code', optionalAuth, orderLookupLimiter, validate({ params: code, query: orderAccessQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof orderAccessQuery>;
  const o = await svc.findOrderForViewer(db, String(req.params.code), viewer(req, q.email));
  res.json(await svc.orderView(db, o));
});
supplyRouter.post('/orders/:code/cancel', optionalAuth, orderLookupLimiter, validate({ params: code, body: cancelSchema }), async (req, res) => {
  res.json(await svc.cancelByCustomer(db, String(req.params.code), viewer(req, req.body.email), req.body.reason));
});
supplyRouter.post('/orders/:code/pay', optionalAuth, orderLookupLimiter, validate({ params: code, body: payAgainSchema }), async (req, res) => {
  res.json(await svc.payAgain(db, String(req.params.code), viewer(req, req.body.email)));
});
supplyRouter.get('/orders/:code/recu.pdf', optionalAuth, orderLookupLimiter, validate({ params: code, query: orderAccessQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof orderAccessQuery>;
  const o = await svc.findOrderForViewer(db, String(req.params.code), viewer(req, q.email));
  const v = await svc.orderView(db, o);
  const seller = await effectiveSeller(db);
  const { shippingRateBp } = await getSetting(db, 'supply.vat');
  const pdf = await renderPdf({
    shippingVatRateBp: shippingRateBp,
    kind: 'receipt',
    number: v.code,
    issuedAt: o.createdAt,
    seller,
    customer: { name: `${o.firstName} ${o.lastName}`, email: o.email, phone: o.phone, address: o.address, city: o.city },
    lines: v.items,
    subtotalCents: v.subtotalCents,
    discountCents: v.discountCents,
    shippingCents: v.shippingCents,
    totalCents: v.totalCents,
    paymentLabel: textOf(o.paymentMethod === 'cod' ? (o.paymentState === 'paid' ? 'api.commande.paiement_recu' : 'api.commande.paiement_livraison') : o.paymentState === 'paid' ? 'api.commande.paiement_carte_paye' : 'api.commande.paiement_carte_attente'),
  });
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="recu-${v.code}.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
});

// Liste d'envies
supplyRouter.get('/wishlist', requireAuth, async (req, res) => {
  res.json({ items: await svc.wishlist(db, req.auth!.userId) });
});
supplyRouter.post('/wishlist/:productId', requireAuth, validate({ params: z.object({ productId: z.uuid() }) }), async (req, res) => {
  res.json(await svc.toggleWish(db, req.auth!.userId, String(req.params.productId), true));
});
supplyRouter.delete('/wishlist/:productId', requireAuth, validate({ params: z.object({ productId: z.uuid() }) }), async (req, res) => {
  res.json(await svc.toggleWish(db, req.auth!.userId, String(req.params.productId), false));
});

// Devis PDF à partir du panier (compte requis : le devis est nominatif)
supplyRouter.get('/quotes', requireAuth, async (req, res) => {
  res.json({ items: await svc.myQuotes(db, req.auth!.userId) });
});
supplyRouter.post('/quotes', requireAuth, async (req, res) => {
  const q = await svc.createQuote(db, req.auth!.userId);
  res.status(201).json({ id: q.id, number: q.number, subtotalCents: q.subtotalCents, validUntil: q.validUntil });
});
supplyRouter.get('/quotes/:id/pdf', requireAuth, validate({ params: z.object({ id: z.uuid() }) }), async (req, res) => {
  const q = await svc.getQuote(db, String(req.params.id), req.auth!.userId);
  const [u] = await db.query.users.findMany({ where: (t, { eq }) => eq(t.id, req.auth!.userId), limit: 1 });
  await sendQuotePdf(res, q, { name: `${u?.firstName ?? ''} ${u?.lastName ?? ''}`.trim(), email: u?.email ?? '', phone: u?.phone ?? undefined });
});

/** Devis PDF (client ou équipe) : lignes TTC figées, ventilation HT / TVA, vendeur des réglages. */
async function sendQuotePdf(res: Response, q: Awaited<ReturnType<typeof svc.getQuote>>, customer: { name: string; email: string; phone?: string | undefined }) {
  const seller = await effectiveSeller(db);
  const pdf = await renderPdf({
    kind: 'quote',
    number: q.number,
    issuedAt: q.createdAt,
    validUntil: q.validUntil,
    seller,
    customer: { name: customer.name, email: customer.email, ...(customer.phone ? { phone: customer.phone } : {}) },
    lines: q.lines,
    subtotalCents: q.subtotalCents,
    totalCents: q.subtotalCents,
  });
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="devis-${q.number}.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
}

// ------------------------------------------------------------ Administration
const imageUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_IMAGE_BYTES, files: 10, fields: 5 } });
const id = z.object({ id: z.uuid() });

/** Catalogue (produits, prix, stock, promos) : rôle « éditeur » ou « commercial ». */
export const adminSupplyRouter = Router();
const catalog = requireRelation('can_manage_catalog', () => PLATFORM);
const orders = requireRelation('can_manage_orders', () => PLATFORM);
adminSupplyRouter.use(requireAuth);

adminSupplyRouter.get('/categories', catalog, async (_req, res) => {
  res.json({ items: await svc.categoryTree(db) });
});
adminSupplyRouter.post('/categories', catalog, validate({ body: categoryInput }), async (req, res) => {
  res.status(201).json(await admin.createCategory(db, req.body, req.auth!.userId));
});
adminSupplyRouter.patch('/categories/:id', catalog, validate({ params: id, body: categoryInput.partial() }), async (req, res) => {
  res.json(await admin.updateCategory(db, String(req.params.id), req.body, req.auth!.userId));
});
adminSupplyRouter.delete('/categories/:id', catalog, validate({ params: id }), async (req, res) => {
  await admin.deleteCategory(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});

adminSupplyRouter.get('/products', catalog, validate({ query: z.object({ page: z.coerce.number().int().min(1).max(1000).default(1), trash: z.enum(['exclude', 'only']).default('exclude'), q: z.string().trim().min(1).max(100).optional().catch(undefined) }) }), async (req, res) => {
  const q = req.validatedQuery as { page: number; trash: 'exclude' | 'only'; q?: string };
  res.json({ items: await admin.adminListProducts(db, q.page, q.trash, q.q) });
});
adminSupplyRouter.post('/products', catalog, validate({ body: productInput }), async (req, res) => {
  const { tags, ...input } = req.body as z.infer<typeof productInput>;
  const chosen = tags ? await tagsSvc.resolveStaffTags(db, 'product', tags, 'clinical_use', req.auth!.userId) : undefined;
  const p = await admin.createProduct(db, input, req.auth!.userId);
  if (chosen) await tagsSvc.setContentTags(db, 'product', p.id, { manual: chosen });
  res.status(201).json(p);
});
adminSupplyRouter.get('/products/:id', catalog, validate({ params: id }), async (req, res) => {
  res.json({ ...(await admin.adminGetProduct(db, String(req.params.id))), tagItems: await tagsSvc.tagsOfOne(db, 'product', String(req.params.id)) });
});
adminSupplyRouter.patch('/products/:id', catalog, validate({ params: id, body: productUpdate }), async (req, res) => {
  const { tags, ...input } = req.body as z.infer<typeof productUpdate>;
  const chosen = tags ? await tagsSvc.resolveStaffTags(db, 'product', tags, 'clinical_use', req.auth!.userId) : undefined;
  const p = await admin.updateProduct(db, String(req.params.id), input, req.auth!.userId);
  if (chosen) await tagsSvc.setContentTags(db, 'product', String(req.params.id), { manual: chosen });
  res.json(p);
});
/** Suppression : corbeille 30 jours (restaurable) ; un produit présent dans des commandes n'est jamais purgé. */
adminSupplyRouter.delete('/products/:id', catalog, validate({ params: id, body: z.strictObject({ reason: z.string().trim().min(3).max(500).optional() }) }), async (req, res) => {
  const p = await trashSvc.trashSupplyProduct(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status, inTrash: true, archived: true, orders: p.orders });
});
adminSupplyRouter.post('/products/:id/restore', catalog, validate({ params: id }), async (req, res) => {
  const p = await trashSvc.restoreSupplyProduct(db, String(req.params.id), req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status });
});
adminSupplyRouter.post('/products/:id/variants', catalog, validate({ params: id, body: variantInput }), async (req, res) => {
  res.status(201).json(await admin.addVariant(db, String(req.params.id), req.body, req.auth!.userId));
});
adminSupplyRouter.patch('/variants/:id', catalog, validate({ params: id, body: variantUpdate }), async (req, res) => {
  res.json(await admin.updateVariant(db, String(req.params.id), req.body, req.auth!.userId));
});
adminSupplyRouter.post('/products/:id/images', catalog, validate({ params: id }), imageUpload.array('images', 10), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) throw AppError.badRequest('NO_FILE', 'Ajoutez au moins une image.');
  res.status(201).json({ items: await admin.addImages(db, String(req.params.id), files.map((f) => f.buffer), req.auth!.userId) });
});
adminSupplyRouter.put('/products/:id/images/order', catalog, validate({ params: id, body: z.strictObject({ ids: z.array(z.uuid()).max(10) }) }), async (req, res) => {
  await admin.reorderImages(db, String(req.params.id), req.body.ids);
  res.status(204).end();
});
adminSupplyRouter.delete('/products/:id/images/:imageId', catalog, validate({ params: z.object({ id: z.uuid(), imageId: z.uuid() }) }), async (req, res) => {
  await admin.deleteImage(db, String(req.params.id), String(req.params.imageId), req.auth!.userId);
  res.status(204).end();
});

adminSupplyRouter.get('/promos', catalog, async (_req, res) => {
  res.json({ items: await admin.listPromos(db) });
});
adminSupplyRouter.post('/promos', catalog, validate({ body: promoInput }), async (req, res) => {
  res.status(201).json(await admin.upsertPromo(db, null, req.body, req.auth!.userId));
});
adminSupplyRouter.put('/promos/:id', catalog, validate({ params: id, body: promoUpdate }), async (req, res) => {
  res.json(await admin.upsertPromo(db, String(req.params.id), req.body, req.auth!.userId));
});
adminSupplyRouter.get('/flash-sales', catalog, async (_req, res) => {
  res.json({ items: await admin.listFlashSales(db) });
});
adminSupplyRouter.post('/flash-sales', catalog, validate({ body: flashInput }), async (req, res) => {
  res.status(201).json(await admin.upsertFlashSale(db, null, req.body, req.auth!.userId));
});
adminSupplyRouter.put('/flash-sales/:id', catalog, validate({ params: id, body: flashUpdate }), async (req, res) => {
  res.json(await admin.upsertFlashSale(db, String(req.params.id), req.body, req.auth!.userId));
});
adminSupplyRouter.get('/shipping-cities', catalog, async (_req, res) => {
  res.json({ items: await admin.listShippingCities(db) });
});
adminSupplyRouter.post('/shipping-cities', catalog, validate({ body: shippingCityInput }), async (req, res) => {
  res.status(201).json(await admin.upsertShippingCity(db, null, req.body, req.auth!.userId));
});
adminSupplyRouter.put('/shipping-cities/:id', catalog, validate({ params: id, body: shippingCityInput }), async (req, res) => {
  res.json(await admin.upsertShippingCity(db, String(req.params.id), req.body, req.auth!.userId));
});
adminSupplyRouter.delete('/shipping-cities/:id', catalog, validate({ params: id }), async (req, res) => {
  await admin.deleteShippingCity(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});
adminSupplyRouter.get('/reviews', catalog, async (_req, res) => {
  res.json({ items: await admin.adminListReviews(db) });
});
adminSupplyRouter.patch('/reviews/:id', catalog, validate({ params: id, body: z.strictObject({ hidden: z.boolean() }) }), async (req, res) => {
  res.json(await admin.hideReview(db, String(req.params.id), req.body.hidden, req.auth!.userId));
});

/** Commandes : rôle « commercial ». */
// Devis émis par les clients (lecture équipe commerciale) : liste paginée, PDF identique à celui du client
const adminQuotesQuery = z.object({
  q: z.string().trim().min(2).max(100).optional(),
  status: z.enum(['valid', 'expired']).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(10).max(100).default(20),
});
adminSupplyRouter.get('/quotes', orders, validate({ query: adminQuotesQuery }), async (req, res) => {
  res.json(await svc.adminListQuotes(db, req.validatedQuery as z.infer<typeof adminQuotesQuery>));
});
adminSupplyRouter.get('/quotes/:id', orders, validate({ params: id }), async (req, res) => {
  res.json(await svc.adminGetQuote(db, String(req.params.id)));
});
adminSupplyRouter.get('/quotes/:id/pdf', orders, validate({ params: id }), async (req, res) => {
  const r = await svc.adminGetQuote(db, String(req.params.id));
  await sendQuotePdf(res, r.quote, r.customer);
});

adminSupplyRouter.get('/orders', orders, validate({ query: adminOrdersQuery }), async (req, res) => {
  res.json(await svc.adminListOrders(db, req.validatedQuery as z.infer<typeof adminOrdersQuery>));
});
adminSupplyRouter.get('/orders/:code', orders, validate({ params: code }), async (req, res) => {
  res.json(await svc.adminGetOrder(db, String(req.params.code).toUpperCase()));
});
adminSupplyRouter.post('/orders/:code/status', orders, validate({ params: code, body: orderStatusInput }), async (req, res) => {
  res.json(await svc.adminSetStatus(db, String(req.params.code).toUpperCase(), req.body, req.auth!.userId));
});
adminSupplyRouter.post('/orders/:code/restock', orders, validate({ params: code, body: restockInput }), async (req, res) => {
  res.json(await svc.restockOrder(db, String(req.params.code).toUpperCase(), req.body.note, req.auth!.userId, req.ip));
});
