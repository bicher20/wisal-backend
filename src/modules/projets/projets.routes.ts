import { Router, type Response } from 'express';
import type { z } from 'zod';
import { db } from '../../db/client.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import type { Step } from './projets.constants.js';
import * as s from './projets.schema.js';
import * as svc from './projets.service.js';

/**
 * Projets de cabinet du compte connecté. Un membre d'une structure avec laquelle un projet est partagé le lit, sans cession, financement,
 * montant, note ni pièce ; toute écriture, et tout projet d'autrui : 404.
 */
export const cabinetProjectsRouter = Router();
/** Étapes de chaque type de projet : public, la création commence sans compte. */
cabinetProjectsRouter.get('/model', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300').json(svc.projectModel());
});
cabinetProjectsRouter.use(requireAuth, (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
const gone = (res: Response) => void res.status(204).end();

cabinetProjectsRouter.get('/', async (req, res) => {
  res.json({ items: await svc.listProjects(db, req.auth!.userId) });
});
cabinetProjectsRouter.post('/', validate({ body: s.createProjectSchema }), cleEnvoi, (req, res) =>
  envoiUnique(req, res, async (db) => ({ status: 201, body: await svc.createProject(db, req.auth!.userId, req.body as z.infer<typeof s.createProjectSchema>) })),
);
cabinetProjectsRouter.get('/:id', validate({ params: s.idParams }), async (req, res) => {
  res.json(await svc.getProject(db, req.auth!.userId, String(req.params.id)));
});
cabinetProjectsRouter.patch('/:id', validate({ params: s.idParams, body: s.patchProjectSchema }), async (req, res) => {
  res.json(await svc.patchProject(db, req.auth!.userId, String(req.params.id), req.body));
});
cabinetProjectsRouter.delete('/:id', validate({ params: s.idParams }), async (req, res) => {
  await svc.deleteProject(db, req.auth!.userId, String(req.params.id));
  gone(res);
});
cabinetProjectsRouter.post('/:id/visits', validate({ params: s.idParams }), async (req, res) => {
  await svc.recordVisit(db, req.auth!.userId, String(req.params.id));
  gone(res);
});
cabinetProjectsRouter.get('/:id/candidates', validate({ params: s.idParams }), async (req, res) => {
  res.json(await svc.candidates(db, req.auth!.userId, String(req.params.id)));
});
cabinetProjectsRouter.put('/:id/steps/:step', validate({ params: s.stepParams, body: s.stepSchema }), async (req, res) => {
  res.json(await svc.setStep(db, req.auth!.userId, String(req.params.id), req.params.step as Step, req.body));
});
/** 201 : ajouté ; 200 : déjà présent, sans doublon. */
cabinetProjectsRouter.post('/:id/items', validate({ params: s.idParams, body: s.itemSchema }), async (req, res) => {
  const { added, project } = await svc.addItem(db, req.auth!.userId, String(req.params.id), req.body);
  res.status(added ? 201 : 200).json(project);
});
cabinetProjectsRouter.delete('/:id/items/:itemId', validate({ params: s.itemParams }), async (req, res) => {
  await svc.removeItem(db, req.auth!.userId, String(req.params.id), String(req.params.itemId));
  gone(res);
});
cabinetProjectsRouter.put('/:id/leads/:leadId', validate({ params: s.leadParams }), async (req, res) => {
  res.json(await svc.linkLead(db, req.auth!.userId, String(req.params.id), String(req.params.leadId)));
});
cabinetProjectsRouter.delete('/:id/leads/:leadId', validate({ params: s.leadParams }), async (req, res) => {
  await svc.unlinkLead(db, req.auth!.userId, String(req.params.id), String(req.params.leadId));
  gone(res);
});
cabinetProjectsRouter.put('/:id/share', validate({ params: s.idParams, body: s.shareSchema }), async (req, res) => {
  res.json(await svc.shareProject(db, req.auth!.userId, String(req.params.id), req.body.organizationId));
});
