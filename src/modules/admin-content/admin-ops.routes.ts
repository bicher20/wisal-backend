import { Router, type Response } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { setRegistrationStatus } from '../academy/academy.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { assignLead, changeStage } from '../leads/leads.service.js';
import { cancelInvitation, resendInvitation } from '../organizations/organizations.invitations.js';
import { adminSetStatus } from '../supply/supply.service.js';
import * as acc from './admin-accounts.service.js';
import { auditChange } from './admin-content.audit.js';
import { toCsv } from './admin-content.service.js';
import * as ops from './admin-ops.service.js';

/**
 * Routes de l'équipe ajoutées par ADMIN-CRUD-2. Chaque route vérifie sa relation OpenFGA :
 * - /api/admin/accounts : comptes clients et structures (`can_manage_accounts` = modération ; effacement `can_erase_accounts` = super admin) ;
 * - /api/admin/ops : exports CSV et actions groupées (relation du domaine : CRM, commandes, Academy, Career, paiements) ;
 * - /api/admin/journal : journal d'audit filtré (`can_view_audit` = modération).
 */
const idParams = z.object({ id: z.uuid() });
const ZERO = '00000000-0000-0000-0000-000000000000';

function sendCsv(res: Response, name: string, csv: string) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(csv);
}

/** Export tracé : qui a exporté quoi, avec quels filtres (sans les données exportées). */
async function exported(req: import('express').Request, kind: string, filters: object) {
  await auditChange(db, { actorId: req.auth!.userId, action: `${kind}.exported`, targetType: `${kind}_export`, targetId: ZERO, ip: req.ip, extra: { filters } });
}

async function runBulk<T extends string>(ids: T[], fn: (id: T) => Promise<unknown>, explainNotFound?: string) {
  const results: { id: T; ok: boolean; error?: string }[] = [];
  for (const id of ids) {
    try {
      await fn(id);
      results.push({ id, ok: true });
    } catch (err) {
      const msg = err instanceof AppError ? (err.status === 404 && explainNotFound ? explainNotFound : err.message) : 'Erreur inattendue.';
      results.push({ id, ok: false, error: msg });
    }
  }
  return { done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}

// ======================================================================= Comptes et structures

export const adminAccountsRouter = Router();
adminAccountsRouter.use(requireAuth, requireRelation('can_manage_accounts', () => PLATFORM));

adminAccountsRouter.get('/users', validate({ query: acc.usersQuery }), async (req, res) => {
  res.json(await acc.listUsers(db, req.validatedQuery as acc.UsersQuery));
});
adminAccountsRouter.get('/users/export.csv', validate({ query: acc.usersQuery }), async (req, res) => {
  const q = req.validatedQuery as acc.UsersQuery;
  await exported(req, 'user', q);
  const { items } = await acc.listUsers(db, { ...q, limit: 5000, offset: 0 });
  sendCsv(
    res,
    'comptes',
    toCsv(
      ['Identifiant', 'Prénom', 'Nom', 'Email', 'Téléphone', 'Type de compte', 'Statut', 'Praticien vérifié', 'Structures', 'Annonces', 'Dernière connexion', 'Créé le'],
      items.map((u) => [u.id, u.firstName, u.lastName, u.email, u.phone, u.accountType, u.status, u.professionalVerification, u.organizations, u.listings, u.lastLoginAt, u.createdAt]),
    ),
  );
});
adminAccountsRouter.get('/users/:id', validate({ params: idParams }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await acc.getUser(db, String(req.params.id)));
});
adminAccountsRouter.get('/users/:id/history', validate({ params: idParams }), async (req, res) => {
  res.json(await acc.userHistory(db, String(req.params.id)));
});
adminAccountsRouter.post('/users', validate({ body: acc.createUserBody }), async (req, res) => {
  const u = await acc.createUser(db, req.body, req.auth!.userId, req.ip);
  res.status(201).json({ id: u.id, email: u.email, status: u.status });
});
adminAccountsRouter.patch('/users/:id', validate({ params: idParams, body: acc.updateUserBody }), async (req, res) => {
  const u = await acc.updateUser(db, String(req.params.id), req.body, req.auth!.userId, req.ip);
  res.json({ id: u.id, email: u.email });
});
adminAccountsRouter.post('/users/:id/status', validate({ params: idParams, body: acc.userStatusBody }), async (req, res) => {
  await acc.setUserStatus(db, String(req.params.id), req.body.status, req.body.reason, req.auth!.userId, req.ip);
  res.status(204).end();
});
adminAccountsRouter.post('/users/:id/invite', validate({ params: idParams, body: z.strictObject({}) }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  await acc.sendInvite(db, String(req.params.id), req.auth!.userId, req.ip);
  return { status: 204 };
}));
/** Droit à l'effacement (loi 09-08) : irréversible, super admin uniquement. */
adminAccountsRouter.post('/users/:id/erase', requireRelation('can_erase_accounts', () => PLATFORM), validate({ params: idParams, body: acc.eraseBody }), async (req, res) => {
  res.json(await acc.eraseUser(db, String(req.params.id), req.body, req.auth!.userId, req.ip));
});

adminAccountsRouter.get('/organizations', validate({ query: acc.orgsQuery }), async (req, res) => {
  res.json(await acc.listOrgs(db, req.validatedQuery as acc.OrgsQuery));
});
adminAccountsRouter.get('/organizations/export.csv', validate({ query: acc.orgsQuery }), async (req, res) => {
  const q = req.validatedQuery as acc.OrgsQuery;
  await exported(req, 'organization', q);
  const { items } = await acc.listOrgs(db, { ...q, limit: 5000, offset: 0 });
  sendCsv(
    res,
    'structures',
    toCsv(
      ['Identifiant', 'Nom', 'Type', 'Ville', 'Vérification', 'Vérifiée le', 'Membres', 'Email du propriétaire', 'Créée le'],
      items.map((o) => [o.id, o.name, o.type, o.city, o.verificationStatus, o.verifiedAt, o.members, o.ownerEmail, o.createdAt]),
    ),
  );
});
adminAccountsRouter.get('/organizations/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await acc.getOrg(db, String(req.params.id)));
});
adminAccountsRouter.post('/organizations', validate({ body: acc.createOrgBody }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  const o = await acc.createOrg(db, req.body, req.auth!.userId, req.ip);
  return { status: 201, body: { id: o.id, name: o.name } };
}));
adminAccountsRouter.patch('/organizations/:id', validate({ params: idParams, body: acc.updateOrgBody }), async (req, res) => {
  const o = await acc.updateOrg(db, String(req.params.id), req.body, req.auth!.userId, req.ip);
  res.json({ id: o.id, name: o.name });
});
adminAccountsRouter.put('/organizations/:id/members', validate({ params: idParams, body: acc.memberBody }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  const { invited } = await acc.setMember(db, String(req.params.id), req.body, req.auth!.userId, req.ip);
  // 202 : la personne a reçu une invitation, elle n'est pas encore membre
  return invited ? { status: 202, body: { invited } } : { status: 204 };
}));
/** Invitation ouverte d'une structure, renvoyée ou annulée par l'équipe. La réponse ne dit ni si l'e-mail est parti, ni si l'adresse a un compte. */
const invitationParams = z.object({ id: z.uuid(), invitationId: z.uuid() });
adminAccountsRouter.post('/organizations/:id/invitations/:invitationId/resend', validate({ params: invitationParams }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  await resendInvitation(db, req.auth!.userId, String(req.params.id), String(req.params.invitationId), { byStaff: true, ip: req.ip });
  return { status: 202, body: { invited: true } };
}));
adminAccountsRouter.delete('/organizations/:id/invitations/:invitationId', validate({ params: invitationParams }), async (req, res) => {
  await cancelInvitation(db, req.auth!.userId, String(req.params.id), String(req.params.invitationId), { byStaff: true, ip: req.ip });
  res.status(204).end();
});
adminAccountsRouter.delete('/organizations/:id/members/:userId', validate({ params: z.object({ id: z.uuid(), userId: z.uuid() }) }), async (req, res) => {
  await acc.removeMember(db, String(req.params.id), String(req.params.userId), req.auth!.userId, req.ip);
  res.status(204).end();
});

// ======================================================================= Exports et actions groupées

export const adminOpsRouter = Router();
adminOpsRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));
const leadsRight = requireRelation('can_manage_leads', () => PLATFORM);
const ordersRight = requireRelation('can_manage_orders', () => PLATFORM);
const academyRight = requireRelation('can_moderate', () => PLATFORM);
const careerRight = requireRelation('can_supervise_career', () => PLATFORM);

// CRM
adminOpsRouter.get('/leads/export.csv', leadsRight, validate({ query: ops.leadsExportQuery }), async (req, res) => {
  const raw = req.validatedQuery as z.infer<typeof ops.leadsExportQuery>;
  const q = { ...raw, assignee: raw.assignee === 'me' ? req.auth!.userId : raw.assignee };
  await exported(req, 'lead', q);
  sendCsv(res, 'leads', await ops.leadsCsv(db, q));
});
adminOpsRouter.post('/leads/bulk', leadsRight, validate({ body: ops.leadsBulkBody }), async (req, res) => {
  const b = req.body as z.infer<typeof ops.leadsBulkBody>;
  const actorId = req.auth!.userId;
  if (b.action === 'stage' && b.stage === 'transferred') throw AppError.badRequest('TRANSFER_ONE_BY_ONE', 'Une transmission se fait demande par demande : ouvrez chacune et choisissez le partenaire que le client a accepté.');
  res.json(
    await runBulk(b.ids, (id) =>
      b.action === 'assign' ? assignLead(db, { leadId: id, assigneeId: b.assigneeId ?? null, actorId }) : changeStage(db, { leadId: id, stage: b.stage!, lostReason: b.lostReason, note: b.note, actorId }),
    ),
  );
});

// Commandes Fournitures
adminOpsRouter.get('/supply-orders/export.csv', ordersRight, validate({ query: ops.ordersExportQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof ops.ordersExportQuery>;
  await exported(req, 'supply_order', q);
  sendCsv(res, 'commandes', await ops.ordersCsv(db, q));
});
adminOpsRouter.post('/supply-orders/bulk', ordersRight, validate({ body: ops.ordersBulkBody }), async (req, res) => {
  const b = req.body as z.infer<typeof ops.ordersBulkBody>;
  res.json(await runBulk(b.codes, (code) => adminSetStatus(db, code.toUpperCase(), { status: b.status, ...(b.note ? { note: b.note } : {}) }, req.auth!.userId)));
});

// Inscriptions Academy
adminOpsRouter.get('/academy-registrations', academyRight, validate({ query: ops.registrationsQuery }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await ops.listRegistrations(db, req.validatedQuery as ops.RegistrationsQuery));
});
adminOpsRouter.get('/academy-registrations/export.csv', academyRight, validate({ query: ops.registrationsQuery }), async (req, res) => {
  const q = req.validatedQuery as ops.RegistrationsQuery;
  await exported(req, 'academy_registration', q);
  sendCsv(res, 'inscriptions', await ops.registrationsCsv(db, q));
});
adminOpsRouter.post('/academy-registrations/bulk', academyRight, validate({ body: ops.registrationsBulkBody }), async (req, res) => {
  const b = req.body as z.infer<typeof ops.registrationsBulkBody>;
  res.json(await runBulk(b.ids, (id) => setRegistrationStatus(db, req.auth!.userId, id, b.status), 'Réservé à l’organisme de la formation (ou à la rédaction pour les formations Wisal).'));
});

// Candidatures (lecture et export : les décisions appartiennent au recruteur)
adminOpsRouter.get('/job-applications', careerRight, validate({ query: ops.applicationsQuery }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await ops.listApplications(db, req.validatedQuery as ops.ApplicationsQuery));
});
adminOpsRouter.get('/job-applications/export.csv', careerRight, validate({ query: ops.applicationsQuery }), async (req, res) => {
  const q = req.validatedQuery as ops.ApplicationsQuery;
  await exported(req, 'job_application', q);
  sendCsv(res, 'candidatures', await ops.applicationsCsv(db, q));
});

// Paiements (lecture et export ; remboursement : un par un, super admin, avec note)
adminOpsRouter.get('/payments/export.csv', ordersRight, validate({ query: ops.paymentsExportQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof ops.paymentsExportQuery>;
  await exported(req, 'payment', q);
  sendCsv(res, 'paiements', await ops.paymentsCsv(db, q));
});

// ======================================================================= Journal d'audit (rôles de modération)

export const adminJournalRouter = Router();
adminJournalRouter.use(requireAuth, requireRelation('can_view_audit', () => PLATFORM));
adminJournalRouter.get('/', validate({ query: ops.journalQuery }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await ops.journal(db, req.validatedQuery as z.infer<typeof ops.journalQuery>));
});
