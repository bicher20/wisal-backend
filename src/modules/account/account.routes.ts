import { Router } from 'express';
import { textOf } from '../content/content.service.js';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { authLimiter } from '../../shared/middlewares/rateLimit.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { validate } from '../../shared/middlewares/validate.js';
import { nameEdit, structureName } from '../../shared/validation/noms.js';
import { auMoinsUnChamp } from '../../shared/validation/au-moins-un-champ.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { email, moroccanPhone, password } from '../auth/auth.schema.js';
import { clearAuthCookies } from '../auth/cookies.js';
import { publicUser } from '../auth/auth.service.js';
import * as invitations from '../organizations/organizations.invitations.js';
import * as svc from './account.service.js';
import { accountUsages } from './usages.js';

export const accountRouter = Router();
accountRouter.use(requireAuth);
const idParams = z.object({ id: z.uuid() });

/** Menu de l'espace et choix du type d'annonce : ce que le compte utilise et peut publier. */
accountRouter.get('/usages', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await accountUsages(db, req.auth!.userId));
});

accountRouter.patch('/profile', validate({ body: auMoinsUnChamp(z.strictObject({ firstName: nameEdit, lastName: nameEdit, phone: moroccanPhone }).partial()) }), async (req, res) => {
  res.json(publicUser(await svc.updateProfile(db, req.auth!.userId, req.body)));
});

accountRouter.post('/password', authLimiter, validate({ body: z.strictObject({ currentPassword: z.string().min(1).max(128), newPassword: password }) }), async (req, res) => {
  await svc.changePassword(db, req.auth!.userId, req.auth!.sessionId, req.body.currentPassword, req.body.newPassword);
  res.status(204).end();
});

accountRouter.get('/sessions', async (req, res) => {
  res.json({ items: await svc.listSessions(db, req.auth!.userId, req.auth!.sessionId) });
});
accountRouter.delete('/sessions/:id', validate({ params: idParams }), async (req, res) => {
  await svc.revokeOwnSession(db, req.auth!.userId, String(req.params.id));
  res.status(204).end();
});

accountRouter.post('/organizations', validate({ body: z.strictObject({ type: z.enum(['cabinet', 'agency', 'supplier', 'lab', 'training_org', 'advertiser']), name: structureName, city: z.string().trim().min(2).max(80).optional() }) }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => ({ status: 201, body: await svc.createOrganization(db, req.auth!.userId, req.body) })));
accountRouter.patch('/organizations/:id', validate({ params: idParams, body: z.strictObject({ name: nameEdit, city: z.string().trim().min(2).max(80) }).partial() }), async (req, res) => {
  res.json(await svc.updateOrganization(db, req.auth!.userId, String(req.params.id), req.body));
});
accountRouter.get('/organizations/:id/members', validate({ params: idParams }), async (req, res) => {
  res.json({ items: await svc.listMembers(db, req.auth!.userId, String(req.params.id)) });
});
/** Invitation par e-mail, à accepter (A07-7). La réponse ne dit jamais si l'adresse a un compte. */
accountRouter.post('/organizations/:id/members', validate({ params: idParams, body: z.strictObject({ email, role: z.enum(['admin', 'member']) }) }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  await invitations.invite(db, req.auth!.userId, String(req.params.id), req.body.email, req.body.role);
  return { status: 202, body: { ok: true, message: textOf('api.compte.invitation_envoyee') } };
}));
accountRouter.get('/organizations/:id/invitations', validate({ params: idParams }), async (req, res) => {
  res.json({ items: await invitations.listInvitations(db, String(req.params.id), req.auth!.userId) });
});
const invitationParams = z.object({ id: z.uuid(), invitationId: z.uuid() });
accountRouter.post('/organizations/:id/invitations/:invitationId/resend', validate({ params: invitationParams }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  await invitations.resendInvitation(db, req.auth!.userId, String(req.params.id), String(req.params.invitationId));
  return { status: 202, body: { ok: true, message: textOf('api.compte.invitation_envoyee') } };
}));
accountRouter.delete('/organizations/:id/invitations/:invitationId', validate({ params: invitationParams }), async (req, res) => {
  await invitations.cancelInvitation(db, req.auth!.userId, String(req.params.id), String(req.params.invitationId));
  res.status(204).end();
});
accountRouter.delete('/organizations/:id/members/:memberId', validate({ params: z.object({ id: z.uuid(), memberId: z.uuid() }) }), async (req, res) => {
  await svc.removeMember(db, req.auth!.userId, String(req.params.id), String(req.params.memberId));
  res.status(204).end();
});

accountRouter.post('/verification', validate({ body: z.strictObject({ professionalNumber: z.string().trim().min(3).max(40) }) }), async (req, res) => {
  await svc.requestProfessionalVerification(db, req.auth!.userId, req.body.professionalNumber);
  res.status(202).json({ message: textOf('api.compte.verification_pro_envoyee') });
});

accountRouter.get('/export', async (req, res) => {
  res.set('Content-Disposition', 'attachment; filename="mes-donnees-wisal.json"');
  res.json(await svc.exportData(db, req.auth!.userId));
});

accountRouter.delete('/', authLimiter, validate({ body: z.strictObject({ password: z.string().min(1).max(128), confirm: z.literal('SUPPRIMER') }) }), async (req, res) => {
  await svc.deleteAccount(db, req.auth!.userId, req.body.password);
  clearAuthCookies(res);
  res.status(204).end();
});

// ------------------------------------------------------------ Équipe Wisal : vérification des praticiens
export const adminVerificationsRouter = Router();
adminVerificationsRouter.use(requireAuth, requireRelation('can_moderate', () => PLATFORM));

adminVerificationsRouter.get('/', validate({ query: z.object({ status: z.enum(['pending', 'approved', 'rejected']).default('pending') }) }), async (req, res) => {
  res.json({ items: await svc.listVerifications(db, (req.validatedQuery as { status: 'pending' }).status) });
});
adminVerificationsRouter.post('/:id', validate({ params: idParams, body: z.strictObject({ decision: z.enum(['approve', 'reject']), reason: z.string().trim().min(3).max(500).optional(), updatedAt: z.coerce.date().optional() }) }), async (req, res) => {
  await svc.decideVerification(db, String(req.params.id), req.body.decision, req.auth!.userId, req.body.reason, req.body.updatedAt);
  res.status(204).end();
});
