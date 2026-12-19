import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { tagsLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { DEDICATED_CATEGORY_TABLES, ICONS, SCHEME_KEYS } from './taxonomy.registry.js';
import * as svc from './taxonomy.service.js';

const scheme = z.enum(SCHEME_KEYS);
const idParams = z.object({ id: z.uuid() });
const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Adresse en minuscules sans accents, mots séparés par des tirets.').max(80);
const optText = (max: number) => z.string().trim().max(max).nullable().optional();

const termInput = z.strictObject({
  labelFr: z.string().trim().min(2, 'Libellé trop court.').max(80),
  labelAr: z.string().trim().min(2).max(80).nullable().optional(),
  description: optText(500),
  icon: z.enum(ICONS).nullable().optional(),
  seoTitle: optText(70),
  seoDescription: optText(170),
  slug: slug.optional(),
  code: z.string().regex(/^[a-z0-9_]{1,60}$/, 'Code : minuscules, chiffres et _.').optional(),
  parentId: z.uuid().nullable().optional(),
  /** Champs propres à la liste (ex. coefficient de prix), contrôlés selon le registre */
  extra: z.record(z.string().max(40), z.union([z.number(), z.null()])).optional(),
});
const termUpdate = termInput.omit({ code: true, parentId: true }).partial();

// ------------------------------------------------------------ Public : arbre actif d'une liste (formulaires, filtres, pages SEO)
export const taxonomyRouter = Router();
taxonomyRouter.use(tagsLimiter);
taxonomyRouter.get('/:scheme', validate({ params: z.object({ scheme }) }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=120');
  res.json(await svc.publicTree(db, String(req.params.scheme)));
});

// ------------------------------------------------------------ Équipe : écran « Catégories »
export const adminTaxonomyRouter = Router();
adminTaxonomyRouter.use(requireAuth, requireRelation('can_manage_taxonomy', () => PLATFORM));

adminTaxonomyRouter.get('/', async (_req, res) => {
  res.json({ schemes: svc.listSchemes(), dedicated: DEDICATED_CATEGORY_TABLES, icons: ICONS });
});
adminTaxonomyRouter.get('/schemes/:scheme', validate({ params: z.object({ scheme }) }), async (req, res) => {
  res.json(await svc.adminTree(db, String(req.params.scheme)));
});
adminTaxonomyRouter.post('/schemes/:scheme/terms', validate({ params: z.object({ scheme }), body: termInput }), async (req, res) => {
  res.status(201).json(await svc.createTerm(db, String(req.params.scheme), req.body, req.auth!.userId));
});
adminTaxonomyRouter.post('/schemes/:scheme/reorder', validate({ params: z.object({ scheme }), body: z.strictObject({ parentId: z.uuid().nullable(), ids: z.array(z.uuid()).min(1).max(300) }) }), async (req, res) => {
  await svc.reorder(db, String(req.params.scheme), req.body.parentId, req.body.ids, req.auth!.userId);
  res.status(204).end();
});
adminTaxonomyRouter.patch('/terms/:id', validate({ params: idParams, body: termUpdate }), async (req, res) => {
  res.json(await svc.updateTerm(db, String(req.params.id), req.body, req.auth!.userId));
});
adminTaxonomyRouter.post('/terms/:id/move', validate({ params: idParams, body: z.strictObject({ parentId: z.uuid().nullable() }) }), async (req, res) => {
  res.json(await svc.move(db, String(req.params.id), req.body.parentId, req.auth!.userId));
});
adminTaxonomyRouter.post('/terms/:id/archive', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.setStatus(db, String(req.params.id), 'archived', req.auth!.userId));
});
adminTaxonomyRouter.post('/terms/:id/restore', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.setStatus(db, String(req.params.id), 'active', req.auth!.userId));
});
adminTaxonomyRouter.get('/terms/:id/merge-preview', validate({ params: idParams, query: z.object({ targetId: z.uuid() }) }), async (req, res) => {
  res.json(await svc.mergePreview(db, String(req.params.id), (req.validatedQuery as { targetId: string }).targetId));
});
adminTaxonomyRouter.post('/terms/:id/merge', validate({ params: idParams, body: z.strictObject({ targetId: z.uuid() }) }), async (req, res) => {
  res.json(await svc.merge(db, String(req.params.id), req.body.targetId, req.auth!.userId));
});
adminTaxonomyRouter.delete('/terms/:id', validate({ params: idParams }), async (req, res) => {
  await svc.deleteTerm(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});
