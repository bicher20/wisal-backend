import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { email, moroccanPhone } from '../auth/auth.schema.js';
import * as svc from './admin.service.js';

export const adminRouter = Router();
adminRouter.use(requireAuth);
const idParams = z.object({ id: z.uuid() });
const superAdmin = requireRelation('can_manage_users', () => PLATFORM);
const relations = z.array(z.enum(svc.PLATFORM_RELATIONS)).max(svc.PLATFORM_RELATIONS.length);

adminRouter.get('/overview', requireRelation('can_access_admin', () => PLATFORM), async (_req, res) => {
  res.json(await svc.overview(db));
});

// Équipe
adminRouter.get('/staff', superAdmin, async (_req, res) => {
  res.json({ items: await svc.listStaff(db) });
});
adminRouter.post('/staff', superAdmin, validate({ body: z.strictObject({ email, firstName: z.string().trim().min(1).max(80), lastName: z.string().trim().min(1).max(80), phone: moroccanPhone, relations: relations.min(1) }) }), async (req, res) => {
  const u = await svc.inviteStaff(db, req.body, req.auth!.userId);
  res.status(201).json({ id: u.id, email: u.email });
});
adminRouter.post('/staff/:id/invite', superAdmin, validate({ params: idParams }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  await svc.resendStaffInvite(db, String(req.params.id), req.auth!.userId);
  return { status: 204 };
}));
adminRouter.put('/staff/:id/access', superAdmin, validate({ params: idParams, body: z.strictObject({ relations, roleIds: z.array(z.uuid()).max(20).default([]) }) }), async (req, res) => {
  await svc.updateStaffAccess(db, String(req.params.id), req.body, req.auth!.userId);
  res.status(204).end();
});
adminRouter.post('/staff/:id/mfa-reset', superAdmin, validate({ params: idParams }), async (req, res) => {
  await svc.resetStaffMfa(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});

// Rôles personnalisés
const roleBody = z.strictObject({ key: z.string().trim().regex(/^[a-z0-9_-]{2,40}$/), name: z.string().trim().min(2).max(80), description: z.string().trim().max(300).optional(), relations: relations.min(1) });
adminRouter.get('/roles', superAdmin, async (_req, res) => {
  res.json({ items: await svc.listRoles(db), relations: svc.PLATFORM_RELATIONS });
});
adminRouter.post('/roles', superAdmin, validate({ body: roleBody }), async (req, res) => {
  res.status(201).json(await svc.upsertRole(db, req.body, req.auth!.userId));
});
adminRouter.put('/roles/:id', superAdmin, validate({ params: idParams, body: roleBody }), async (req, res) => {
  res.json(await svc.upsertRole(db, req.body, req.auth!.userId, String(req.params.id)));
});

// Utilisateurs
const usersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  kind: z.enum(['customer', 'staff']).optional(),
  accountType: z.string().max(40).optional(),
  status: z.enum(['pending_email', 'active', 'disabled']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
adminRouter.get('/users', superAdmin, validate({ query: usersQuery }), async (req, res) => {
  res.json({ items: await svc.listUsers(db, req.validatedQuery as z.infer<typeof usersQuery>) });
});
adminRouter.post('/users/:id/status', superAdmin, validate({ params: idParams, body: z.strictObject({ status: z.enum(['active', 'disabled']), reason: z.string().trim().max(500).optional() }) }), async (req, res) => {
  await svc.setUserStatus(db, String(req.params.id), req.body.status, req.auth!.userId, req.body.reason);
  res.status(204).end();
});

// Journal d'audit
const auditQuery = z.object({
  actorId: z.uuid().optional(),
  action: z.string().max(80).optional(),
  targetType: z.string().max(40).optional(),
  targetId: z.string().max(80).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
adminRouter.get('/audit', superAdmin, validate({ query: auditQuery }), async (req, res) => {
  res.json({ items: await svc.searchAudit(db, req.validatedQuery as z.infer<typeof auditQuery>) });
});
