import { inflateRawSync } from 'node:zlib';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { check, PLATFORM, requireRelation } from '../authz/authz.service.js';
import { RUBRICS } from '../leads/leads.schema.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import { blockSchema, createPageSchema, LOCALES, MENU_KEYS, type Locale, emailTemplateInputSchema, menuSchema, baseQuerySchema, publishDraftSchema, publishSchema, updatePageSchema } from './cms.schema.js';
import * as svc from './cms.service.js';
import { EMAIL_KEYS } from '../emails/emails.catalog.js';
import { adminTemplates, resetTemplate, saveTemplate } from '../emails/emails.templates.js';
import { mediaFor } from '../mediatheque/mediatheque.service.js';

const types = ['page', 'article', 'guide', 'faq', 'city', 'legal'] as const;
const slugParam = z.string().regex(/^[a-z0-9-]+(\/[a-z0-9-]+)?$/).max(120);

// ------------------------------------------------------------ Public
export const cmsRouter = Router();

cmsRouter.get('/pages/:type', validate({ params: z.object({ type: z.enum(types) }), query: z.object({ locale: z.enum(LOCALES).default('fr'), rubric: z.enum(RUBRICS).optional(), city: z.string().max(80).optional(), page: z.coerce.number().int().min(1).max(500).default(1), perPage: z.coerce.number().int().min(1).max(50).default(12) }) }), async (req, res) => {
  const q = req.validatedQuery as { locale: Locale; rubric?: string; city?: string; page: number; perPage: number };
  res.set('Cache-Control', 'public, max-age=120');
  res.json({ items: await svc.listPublished(db, { type: req.params.type as (typeof types)[number], ...q }) });
});

/** Aperçu des brouillons réservé aux rédacteurs connectés (?preview=1). */
cmsRouter.get('/pages/:type/*slug', optionalAuth, async (req, res) => {
  const type = z.enum(types).parse(req.params.type);
  const raw = (req.params as unknown as { slug: string[] | string }).slug;
  const slug = slugParam.parse(Array.isArray(raw) ? raw.join('/') : raw);
  const { locale, fallback } = z.object({ locale: z.enum(LOCALES).default('fr'), fallback: z.enum(['0', '1']).default('0') }).parse(req.query);
  const preview = req.query.preview === '1' && req.auth ? await check(req.auth.userId, 'can_edit_content', PLATFORM) : false;
  if (!preview) res.set('Cache-Control', 'public, max-age=120');
  else res.set('Cache-Control', 'private, no-store');
  res.json(await svc.getPublishedPage(db, type, slug, preview, locale, fallback === '1'));
});

cmsRouter.get('/menus/:key', validate({ params: z.object({ key: z.enum(MENU_KEYS) }) }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await svc.getMenu(db, String(req.params.key)));
});

cmsRouter.get('/city-pages', async (_req, res) => {
  res.json({ minListings: svc.CITY_PAGE_MIN_LISTINGS, items: await svc.cityPages(db) });
});

cmsRouter.get('/sitemap', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=900');
  res.json({ items: await svc.sitemapEntries(db) });
});

// ------------------------------------------------------------ Admin (rédacteurs)
export const adminCmsRouter = Router();
adminCmsRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));
const idParams = z.object({ id: z.uuid() });
const mediaUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 5 } });

adminCmsRouter.get('/pages', validate({ query: z.object({ type: z.enum(types).optional(), locale: z.enum(LOCALES).optional() }) }), async (req, res) => {
  const q = req.validatedQuery as { type?: (typeof types)[number]; locale?: Locale };
  res.json({ items: await svc.adminListPages(db, q.type, q.locale) });
});
adminCmsRouter.get('/pages/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.getPageForAdmin(db, String(req.params.id)));
});
adminCmsRouter.post('/pages', validate({ body: createPageSchema }), async (req, res) => {
  res.status(201).json(await svc.createPage(db, req.body, req.auth!.userId));
});
adminCmsRouter.patch('/pages/:id', validate({ params: idParams, body: updatePageSchema }), async (req, res) => {
  const { base, ...data } = req.body as z.output<typeof updatePageSchema>;
  res.json(await svc.updatePage(db, String(req.params.id), data, req.auth!.userId, base));
});
adminCmsRouter.post('/pages/:id/publication', validate({ params: idParams, body: publishSchema }), async (req, res) => {
  res.json(await svc.setPublication(db, String(req.params.id), req.body.action, req.body.publishAt, req.auth!.userId));
});
adminCmsRouter.get('/pages/:id/versions', validate({ params: idParams }), async (req, res) => {
  res.json({ items: await svc.listVersions(db, String(req.params.id)) });
});
adminCmsRouter.post(
  '/pages/:id/versions/:version/restore',
  validate({ params: z.object({ id: z.uuid(), version: z.coerce.number().int().min(1) }), query: z.object({ to: z.enum(['live', 'draft']).default('live') }), body: publishDraftSchema }),
  async (req, res) => {
    const { to } = req.validatedQuery as { to: 'live' | 'draft' };
    res.json(await svc.restoreVersion(db, String(req.params.id), Number(req.params.version), req.auth!.userId, to === 'draft', (req.body as z.output<typeof publishDraftSchema>).base));
  },
);

/** Brouillon : enregistré sans toucher au site, publié d'un clic, abandonnable ; aperçu avec la session du rédacteur. */
adminCmsRouter.put('/pages/:id/draft', validate({ params: idParams, body: updatePageSchema }), async (req, res) => {
  const { base, ...data } = req.body as z.output<typeof updatePageSchema>;
  res.json(await svc.saveDraft(db, String(req.params.id), data, req.auth!.userId, base));
});
adminCmsRouter.post('/pages/:id/draft/publish', validate({ params: idParams, body: publishDraftSchema }), async (req, res) => {
  res.json(await svc.publishDraft(db, String(req.params.id), req.auth!.userId, (req.body as z.output<typeof publishDraftSchema>).base));
});
adminCmsRouter.delete('/pages/:id/draft', validate({ params: idParams, query: baseQuerySchema }), async (req, res) => {
  res.json(await svc.discardDraft(db, String(req.params.id), req.auth!.userId, req.validatedQuery as z.output<typeof baseQuerySchema>));
});
adminCmsRouter.get('/pages/:id/draft/preview', validate({ params: idParams }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await svc.draftPreview(db, String(req.params.id)));
});

/**
 * Aperçu de blocs non enregistrés (page « /apercu » du site, appelée avec le cookie de session du rédacteur) :
 * blocs compressés (deflate-raw, base64url) dans l'adresse, validés et nettoyés comme à l'enregistrement. Lecture seule.
 */
adminCmsRouter.get('/preview', validate({ query: z.object({ d: z.string().regex(/^[A-Za-z0-9_-]+$/).max(16_000) }) }), async (req, res) => {
  const { d } = req.validatedQuery as { d: string };
  let raw: unknown;
  try {
    raw = JSON.parse(inflateRawSync(Buffer.from(d, 'base64url'), { maxOutputLength: 400_000 }).toString('utf8'));
  } catch {
    throw AppError.badRequest('VALIDATION_ERROR', 'Aperçu illisible : relancez-le depuis l’éditeur.');
  }
  const r = z.array(blockSchema).max(40).safeParse(raw);
  if (!r.success) throw AppError.badRequest('VALIDATION_ERROR', 'Un bloc est incomplet : corrigez-le avant l’aperçu.');
  res.set('Cache-Control', 'private, no-store');
  res.json({ blocks: r.data, media: await mediaFor(db, r.data) });
});

const menuKey = z.object({ key: z.enum(MENU_KEYS) });
adminCmsRouter.get('/menus/:key', validate({ params: menuKey }), async (req, res) => {
  res.json(await svc.getMenuForAdmin(db, String(req.params.key)));
});
adminCmsRouter.put('/menus/:key/draft', validate({ params: menuKey, body: menuSchema }), async (req, res) => {
  res.json(await svc.saveMenuDraft(db, String(req.params.key), req.body.items, req.auth!.userId));
});
adminCmsRouter.post('/menus/:key/draft/publish', validate({ params: menuKey }), async (req, res) => {
  res.json(await svc.publishMenuDraft(db, String(req.params.key), req.auth!.userId, (v) => menuSchema.parse(v).items));
});
adminCmsRouter.delete('/menus/:key/draft', validate({ params: menuKey }), async (req, res) => {
  res.json(await svc.discardMenuDraft(db, String(req.params.key), req.auth!.userId));
});
adminCmsRouter.put('/menus/:key', validate({ params: z.object({ key: z.enum(MENU_KEYS) }), body: menuSchema }), async (req, res) => {
  res.json(await svc.setMenu(db, String(req.params.key), req.body.items, req.auth!.userId));
});
/**
 * Retour au menu d'origine (admin-10) : le menu enregistré est retiré du site, qui réaffiche son menu par défaut
 * (`exists: false`). L'historique est conservé : une version publiée reste restaurable.
 */
adminCmsRouter.delete('/menus/:key', validate({ params: menuKey }), async (req, res) => {
  res.json(await svc.resetMenu(db, String(req.params.key), req.auth!.userId));
});
adminCmsRouter.get('/menus/:key/versions', validate({ params: z.object({ key: z.enum(MENU_KEYS) }) }), async (req, res) => {
  res.json({ items: await svc.listMenuVersions(db, String(req.params.key)) });
});
adminCmsRouter.post('/menus/:key/versions/:version/restore', validate({ params: z.object({ key: z.enum(MENU_KEYS), version: z.coerce.number().int().min(1) }) }), async (req, res) => {
  res.json(await svc.restoreMenuVersion(db, String(req.params.key), Number(req.params.version), req.auth!.userId, (v) => menuSchema.parse(v).items));
});

adminCmsRouter.post('/media', mediaUpload.single('file'), async (req, res) => {
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucune image reçue.');
  res.status(201).json(await svc.uploadMedia(db, req.file.buffer, req.auth!.userId));
});

const templateKey = z.object({ key: z.enum(EMAIL_KEYS) });
/** Modèles d'e-mails : textes par défaut, textes modifiés, variables documentées (Contenus → E-mails automatiques). */
adminCmsRouter.get('/email-templates', async (_req, res) => {
  res.json(await adminTemplates(db));
});
adminCmsRouter.put('/email-templates/:key', validate({ params: templateKey, body: emailTemplateInputSchema }), async (req, res) => {
  await saveTemplate(db, String(req.params.key), req.body, req.auth!.userId);
  res.status(204).end();
});
adminCmsRouter.delete('/email-templates/:key', validate({ params: templateKey }), async (req, res) => {
  await resetTemplate(db, String(req.params.key), req.auth!.userId);
  res.status(204).end();
});
