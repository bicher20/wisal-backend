import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { tagsLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { requestSiteRevalidation } from '../../shared/revalidate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import * as labels from './crm-labels.service.js';
import {
  adminListQuery,
  autocompleteQuery,
  createTagInput,
  crmAssignInput,
  crmLabelInput,
  crmLabelUpdate,
  mergeInput,
  relatedQuery,
  reorderInput,
  tagPageQuery,
  tagSlugSchema,
  updateTagInput,
} from './tags.schema.js';
import * as svc from './tags.service.js';

const idParams = z.object({ id: z.uuid() });

// ------------------------------------------------------------ Public : tags actifs, pages tag, suggestions croisées
export const tagsRouter = Router();
tagsRouter.use(tagsLimiter);

tagsRouter.get('/', validate({ query: autocompleteQuery }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=120');
  res.json(await svc.autocomplete(db, req.validatedQuery as z.infer<typeof autocompleteQuery>));
});

tagsRouter.get('/related', validate({ query: relatedQuery }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=120');
  res.json(await svc.related(db, req.validatedQuery as z.infer<typeof relatedQuery>));
});

tagsRouter.get('/sitemap', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=900');
  res.json({ items: await svc.sitemap(db) });
});

tagsRouter.get('/:slug', validate({ params: z.object({ slug: tagSlugSchema }), query: tagPageQuery }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=120');
  res.json(await svc.tagPage(db, String(req.params.slug), (req.validatedQuery as z.infer<typeof tagPageQuery>).perType));
});

// ------------------------------------------------------------ Équipe : vocabulaire (rédaction ou modération)
export const adminTagsRouter = Router();
adminTagsRouter.use(requireAuth, requireRelation('can_manage_tags', () => PLATFORM));
// Toute écriture réussie : pages tag, puces et suggestions du site revalidées (étiquette `tags`)
adminTagsRouter.use((req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => void (res.statusCode < 300 && requestSiteRevalidation(['tags'])));
  next();
});

adminTagsRouter.get('/', validate({ query: adminListQuery }), async (req, res) => {
  res.json(await svc.adminList(db, req.validatedQuery as z.infer<typeof adminListQuery>));
});
adminTagsRouter.post('/', validate({ body: createTagInput }), async (req, res) => {
  res.status(201).json(await svc.createTag(db, req.body, req.auth!.userId));
});
adminTagsRouter.post('/reorder', validate({ body: reorderInput }), async (req, res) => {
  await svc.reorder(db, req.body.ids, req.auth!.userId);
  res.status(204).end();
});
adminTagsRouter.patch('/:id', validate({ params: idParams, body: updateTagInput }), async (req, res) => {
  res.json(await svc.updateTag(db, String(req.params.id), req.body, req.auth!.userId));
});
adminTagsRouter.post('/:id/archive', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.setStatus(db, String(req.params.id), 'archived', req.auth!.userId));
});
adminTagsRouter.post('/:id/restore', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.setStatus(db, String(req.params.id), 'active', req.auth!.userId));
});
adminTagsRouter.get('/:id/merge-preview', validate({ params: idParams, query: mergeInput }), async (req, res) => {
  res.json(await svc.mergePreview(db, String(req.params.id), (req.validatedQuery as z.infer<typeof mergeInput>).targetId));
});
adminTagsRouter.post('/:id/merge', validate({ params: idParams, body: mergeInput }), async (req, res) => {
  res.json(await svc.merge(db, String(req.params.id), req.body.targetId, req.auth!.userId));
});
adminTagsRouter.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await svc.deleteTag(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});

// ------------------------------------------------------------ Équipe commerciale : étiquettes internes du CRM
export const adminCrmLabelsRouter = Router();
adminCrmLabelsRouter.use(requireAuth, requireRelation('can_manage_leads', () => PLATFORM));

adminCrmLabelsRouter.get('/', validate({ query: z.object({ archived: z.enum(['true', 'false']).default('false') }) }), async (req, res) => {
  res.json({ items: await labels.listLabels(db, (req.validatedQuery as { archived: string }).archived === 'true') });
});
adminCrmLabelsRouter.post('/', validate({ body: crmLabelInput }), async (req, res) => {
  res.status(201).json(await labels.createLabel(db, req.body, req.auth!.userId));
});
adminCrmLabelsRouter.patch('/:id', validate({ params: idParams, body: crmLabelUpdate }), async (req, res) => {
  res.json(await labels.updateLabel(db, String(req.params.id), req.body, req.auth!.userId));
});
adminCrmLabelsRouter.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await labels.deleteLabel(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});
adminCrmLabelsRouter.get('/:target/:id', validate({ params: z.object({ target: z.enum(['leads', 'organizations']), id: z.uuid() }) }), async (req, res) => {
  const target = req.params.target === 'leads' ? 'lead' : 'organization';
  res.json({ items: (await labels.labelsOf(db, target, [String(req.params.id)])).get(String(req.params.id)) ?? [] });
});
adminCrmLabelsRouter.put('/:target/:id', validate({ params: z.object({ target: z.enum(['leads', 'organizations']), id: z.uuid() }), body: crmAssignInput }), async (req, res) => {
  const target = req.params.target === 'leads' ? 'lead' : 'organization';
  res.json({ items: await labels.assignLabels(db, target, String(req.params.id), req.body.labelIds, req.auth!.userId) });
});
