import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { ARTICLE_TYPES, categoryInput, categoryUpdate, listArticlesQuery, metaInput } from './media.schema.js';
import * as svc from './media.service.js';

const slugParam = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120);

// ------------------------------------------------------------ Public
export const mediaRouter = Router();

mediaRouter.get('/categories', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ items: (await svc.listCategories(db)).map(({ id: _id, ...c }) => c) });
});

mediaRouter.get('/categories/:slug', validate({ params: z.object({ slug: slugParam }) }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json(await svc.getCategory(db, String(req.params.slug)));
});

mediaRouter.get('/articles', validate({ query: listArticlesQuery }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=120');
  res.json(await svc.listArticles(db, req.validatedQuery as z.infer<typeof listArticlesQuery>));
});

mediaRouter.get('/articles/:type/:slug', validate({ params: z.object({ type: z.enum(ARTICLE_TYPES), slug: slugParam }) }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=120');
  res.json(await svc.getArticle(db, req.params.type as (typeof ARTICLE_TYPES)[number], String(req.params.slug)));
});

mediaRouter.get('/sitemap', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=900');
  res.json({ items: await svc.sitemap(db) });
});

// ------------------------------------------------------------ Rédaction (mêmes droits que le CMS)
export const adminMediaRouter = Router();
adminMediaRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));
const idParams = z.object({ id: z.uuid() });

adminMediaRouter.get('/categories', async (_req, res) => {
  res.json({ items: await svc.listCategories(db) });
});
adminMediaRouter.post('/categories', validate({ body: categoryInput }), async (req, res) => {
  res.status(201).json(await svc.createCategory(db, req.body, req.auth!.userId));
});
adminMediaRouter.patch('/categories/:id', validate({ params: idParams, body: categoryUpdate }), async (req, res) => {
  res.json(await svc.updateCategory(db, String(req.params.id), req.body, req.auth!.userId));
});
adminMediaRouter.delete('/categories/:id', validate({ params: idParams }), async (req, res) => {
  await svc.deleteCategory(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});

adminMediaRouter.get('/articles/:id/meta', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.getMeta(db, String(req.params.id)));
});
adminMediaRouter.put('/articles/:id/meta', validate({ params: idParams, body: metaInput }), async (req, res) => {
  res.json(await svc.setMeta(db, String(req.params.id), req.body, req.auth!.userId));
});
