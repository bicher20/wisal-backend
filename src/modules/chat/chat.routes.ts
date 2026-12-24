import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { check, PLATFORM, requireRelation } from '../authz/authz.service.js';
import * as svc from './chat.service.js';

const idParams = z.object({ id: z.uuid() });
const body = z.string().trim().min(1).max(5000);
const sinceQuery = z.object({ since: z.coerce.date().optional() });

// ------------------------------------------------------------ Utilisateur
export const chatRouter = Router();
chatRouter.use(requireAuth);

chatRouter.get('/', async (req, res) => {
  res.json({ items: await svc.listForUser(db, req.auth!.userId), unread: await svc.unreadForUser(db, req.auth!.userId) });
});
chatRouter.get('/unread', async (req, res) => {
  res.json({ unread: await svc.unreadForUser(db, req.auth!.userId) });
});
chatRouter.post('/', validate({ body: z.strictObject({ subject: z.string().trim().min(3).max(120), body, leadId: z.uuid().optional() }) }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  const c = await svc.startConversation(db, req.auth!.userId, req.body);
  return { status: 201, body: { id: c.id } };
}));
chatRouter.get('/:id', validate({ params: idParams, query: sinceQuery }), async (req, res) => {
  const c = await svc.getOwned(db, String(req.params.id), req.auth!.userId);
  res.json(await svc.readConversation(db, c, 'user', (req.validatedQuery as { since?: Date }).since));
});
chatRouter.post('/:id/messages', validate({ params: idParams, body: z.strictObject({ body }) }), cleEnvoi, async (req, res) => {
  const c = await svc.getOwned(db, String(req.params.id), req.auth!.userId);
  await envoiUnique(req, res, async (db) => ({ status: 201, body: await svc.postMessage(db, c, req.auth!.userId, false, req.body.body) }));
});

// ------------------------------------------------------------ Équipe Wisal
export const adminChatRouter = Router();
adminChatRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));
const canSeeAll = (userId: string) => check(userId, 'can_manage_leads', PLATFORM);

async function loadForStaff(id: string, staffId: string) {
  const c = await svc.getOr404(db, id);
  const assignedOnly = !(await canSeeAll(staffId));
  if (assignedOnly && c.assigneeId !== staffId) throw AppError.forbidden();
  return { c, assignedOnly };
}

const listQuery = z.object({
  status: z.enum(['open', 'closed']).optional(),
  mine: z.stringbool().optional(),
  unassigned: z.stringbool().optional(),
  unread: z.stringbool().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
adminChatRouter.get('/', validate({ query: listQuery }), async (req, res) => {
  const all = await canSeeAll(req.auth!.userId);
  res.json({ items: await svc.listForStaff(db, req.validatedQuery as z.infer<typeof listQuery>, req.auth!.userId, !all) });
});
adminChatRouter.get('/:id', validate({ params: idParams, query: sinceQuery }), async (req, res) => {
  const { c } = await loadForStaff(String(req.params.id), req.auth!.userId);
  res.json(await svc.readConversation(db, c, 'staff', (req.validatedQuery as { since?: Date }).since));
});
adminChatRouter.post('/:id/messages', validate({ params: idParams, body: z.strictObject({ body }) }), cleEnvoi, async (req, res) => {
  const { c, assignedOnly } = await loadForStaff(String(req.params.id), req.auth!.userId);
  await envoiUnique(req, res, async (db) => ({ status: 201, body: await svc.postMessage(db, c, req.auth!.userId, true, req.body.body, assignedOnly) }));
});
adminChatRouter.post('/:id/assign', validate({ params: idParams, body: z.strictObject({ assigneeId: z.uuid().nullable() }) }), async (req, res) => {
  if (!(await canSeeAll(req.auth!.userId))) throw AppError.forbidden();
  await svc.assignConversation(db, await svc.getOr404(db, String(req.params.id)), req.body.assigneeId, req.auth!.userId);
  res.status(204).end();
});
adminChatRouter.post('/:id/close', validate({ params: idParams }), async (req, res) => {
  const { c } = await loadForStaff(String(req.params.id), req.auth!.userId);
  await svc.closeConversation(db, c, req.auth!.userId);
  res.status(204).end();
});
