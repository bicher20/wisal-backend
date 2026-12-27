import { labelsOf } from '../tags/crm-labels.service.js';
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { leadLostReasons, leadRoutingRules, leads, leadStages } from '../../db/schema.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { guestContactEmailLimiter, guestContactIpLimiter } from '../../shared/middlewares/rateLimit.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { check, PLATFORM, requireRelation } from '../authz/authz.service.js';
import {
  activitySchema,
  adminListQuery,
  assignSchema,
  followUpSchema,
  prioritySchema,
  projectChoiceSchema,
  accountLeadSchema,
  guestLeadSchema,
  lostReasonUpsertSchema,
  routingRulePatchSchema,
  routingRuleSchema,
  stageChangeSchema,
  stageUpsertSchema,
  statsQuery,
} from './leads.schema.js';
import { promisedCallback } from './leads.parcours.js';
import * as svc from './leads.service.js';
import { reopenRequest } from '../designbuild/designbuild.lien.js';
import { recordChoice } from '../designbuild/designbuild.service.js';
import { setFollowUp, setPriority } from './leads.suivi.js';
import { consentRequestSchema, grantSchema } from '../consents/consents.schema.js';
import * as consents from '../consents/consents.service.js';

const idParams = z.object({ id: z.uuid() });

// ------------------------------------------------------------ Côté praticien
export const leadsRouter = Router();

/**
 * Nouvelle demande. Connecté : tout type. Visiteur : seulement les types de GUEST_LEAD_TYPES
 * (ex. cession_cabinet), avec { name, email, phone }, limité par IP et par email, champ piège `website`.
 */
leadsRouter.post(
  '/',
  optionalAuth,
  (req, res, next) => (req.auth ? next() : guestContactIpLimiter(req, res, next)),
  (req, res, next) => validate({ body: req.auth ? accountLeadSchema : guestLeadSchema })(req, res, next),
  (req, res, next) => (req.auth ? next() : guestContactEmailLimiter(req, res, next)),
  async (req, res) => {
    if (req.auth) {
      const { organizationId, ...sent } = req.body as z.infer<typeof accountLeadSchema>;
      const input = { ...sent, data: svc.clientLeadData(sent.data) };
      const userId = req.auth.userId;
      const lead = await svc.createLead(db, userId, input.type === 'cession_cabinet' ? { ...input, data: await svc.saleData(db, req.auth.userId, input.data, organizationId) } : input, organizationId ? { within: (tx) => svc.assertSellsFor(tx, userId, organizationId) } : {});
      res.status(201).json({ id: lead.id, reference: lead.reference, callbackBy: await promisedCallback(db, lead) });
      return;
    }
    const { name, email, phone, website, ...input } = req.body as z.infer<typeof guestLeadSchema>;
    if (website) {
      // Robot : même réponse qu'un succès, rien n'est créé
      res.status(202).json({ id: null, reference: `WSL-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`, callbackBy: await promisedCallback(db, { createdAt: new Date() }) });
      return;
    }
    const lead = await svc.createLead(db, { name, email, phone }, { ...input, data: await svc.saleData(db, null, svc.clientLeadData(input.data), undefined) });
    res.status(201).json({ id: null, reference: lead.reference, callbackBy: await promisedCallback(db, lead) });
  },
);

leadsRouter.get('/mine', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json({ items: await svc.listMyLeads(db, req.auth!.userId) });
});

leadsRouter.get('/mine/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await svc.getMyLead(db, req.auth!.userId, String(req.params.id)));
});

/** Accords de partage du demandeur (A06-1) : donner, retirer un partenaire, tout retirer (ancien accord général compris). */
leadsRouter.post('/mine/:id/consents', requireAuth, validate({ params: idParams, body: grantSchema }), async (req, res) => {
  await consents.grantMine(db, req.auth!.userId, String(req.params.id), req.body.partnerId, req.body.consentVersion);
  res.status(204).end();
});
leadsRouter.delete('/mine/:id/consents/:partnerId', requireAuth, validate({ params: idParams.extend({ partnerId: z.uuid() }) }), async (req, res) => {
  await consents.withdrawMine(db, req.auth!.userId, String(req.params.id), String(req.params.partnerId));
  res.status(204).end();
});
leadsRouter.delete('/mine/:id/consents', requireAuth, validate({ params: idParams }), async (req, res) => {
  await consents.withdrawMine(db, req.auth!.userId, String(req.params.id), null);
  res.status(204).end();
});

// ------------------------------------------------------------ CRM (équipe Wisal)
export const crmRouter = Router();
crmRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));

const canManageAll = (userId: string) => check(userId, 'can_manage_leads', PLATFORM);

/** Vrai : accès seulement parce que la demande lui est confiée, donc à relire au moment d'écrire. */
async function assertLeadAccess(userId: string, leadId: string): Promise<boolean> {
  if (await canManageAll(userId)) return false;
  if (!(await check(userId, 'can_manage', `lead:${leadId}`))) throw AppError.forbidden();
  return true;
}

crmRouter.get('/leads', validate({ query: adminListQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof adminListQuery>;
  const userId = req.auth!.userId;
  const all = await canManageAll(userId);
  const filters = { ...q, assignee: q.assignee === 'me' ? userId : q.assignee };
  const { items, total } = await svc.listLeads(db, filters, all ? undefined : userId);
  const labelMap = await labelsOf(db, 'lead', items.map((i) => i.id));
  // `total` : nombre de leads correspondant aux filtres, toutes pages confondues (ajout rétrocompatible du 22/12/2026)
  res.json({ items: items.map((i) => ({ ...i, labels: labelMap.get(i.id) ?? [] })), total });
});

crmRouter.get('/leads/:id', validate({ params: idParams }), async (req, res) => {
  const assignedOnly = await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.json({ ...(await svc.getLead(db, String(req.params.id), !assignedOnly)), labels: (await labelsOf(db, 'lead', [String(req.params.id)])).get(String(req.params.id)) ?? [] });
});

crmRouter.post('/leads/:id/stage', validate({ params: idParams, body: stageChangeSchema }), async (req, res) => {
  const assignedOnly = await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.json(await svc.changeStage(db, { leadId: String(req.params.id), ...req.body, actorId: req.auth!.userId, assignedOnly }));
});

crmRouter.patch('/leads/:id/follow-up', validate({ params: idParams, body: followUpSchema }), async (req, res) => {
  const assignedOnly = await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.json(await setFollowUp(db, { leadId: String(req.params.id), ...req.body, actorId: req.auth!.userId, assignedOnly }));
});
crmRouter.patch('/leads/:id/priority', validate({ params: idParams, body: prioritySchema }), async (req, res) => {
  const assignedOnly = await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.json(await setPriority(db, { leadId: String(req.params.id), ...req.body, actorId: req.auth!.userId, assignedOnly }));
});

/** Client sans compte : l'équipe enregistre la proposition qu'il retient. N'ouvre pas ses coordonnées et ne vaut pas accord. */
crmRouter.post('/leads/:id/project-choice', validate({ params: idParams, body: projectChoiceSchema }), async (req, res) => {
  const assignedOnly = await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.json(await recordChoice(db, { leadId: String(req.params.id), ...req.body, actorId: req.auth!.userId, assignedOnly, ip: req.ip }));
});

/** « Rouvrir la demande » du praticien, restée close après une relance automatique. */
crmRouter.post('/leads/:id/project-reopen', validate({ params: idParams }), async (req, res) => {
  const assignedOnly = await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.json(await reopenRequest(db, { leadId: String(req.params.id), actorId: req.auth!.userId, assignedOnly }));
});

crmRouter.post('/leads/:id/activities', validate({ params: idParams, body: activitySchema }), cleEnvoi, async (req, res) => {
  const assignedOnly = await assertLeadAccess(req.auth!.userId, String(req.params.id));
  await envoiUnique(req, res, async (db) => ({ status: 201, body: await svc.addActivity(db, { leadId: String(req.params.id), ...req.body, actorId: req.auth!.userId, assignedOnly }) }));
});

/** Demande au client son accord pour un partenaire nommé (notification et e-mail, une fois par jour). */
crmRouter.post('/leads/:id/consent-requests', validate({ params: idParams, body: consentRequestSchema }), async (req, res) => {
  await assertLeadAccess(req.auth!.userId, String(req.params.id));
  await consents.requestConsent(db, String(req.params.id), req.body.partnerId, req.auth!.userId);
  res.status(202).json({ ok: true });
});

crmRouter.post('/leads/:id/assign', validate({ params: idParams, body: assignSchema }), async (req, res) => {
  if (!(await canManageAll(req.auth!.userId))) throw AppError.forbidden();
  res.json(await svc.assignLead(db, { leadId: String(req.params.id), ...req.body, actorId: req.auth!.userId }));
});

crmRouter.post('/leads/:id/invoiced', validate({ params: idParams }), async (req, res) => {
  if (!(await canManageAll(req.auth!.userId))) throw AppError.forbidden();
  res.json(await svc.markInvoiced(db, String(req.params.id), req.auth!.userId, req.ip));
});

/** Commerciaux à qui attribuer une demande (admin-03) : lisible par tout membre ayant le droit CRM, pas seulement le super admin. */
crmRouter.get('/assignees', requireRelation('can_manage_leads', () => PLATFORM), async (_req, res) => {
  res.json({ items: await svc.salesAssignees(db) });
});

crmRouter.get('/stats', requireRelation('can_manage_leads', () => PLATFORM), validate({ query: statsQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof statsQuery>;
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 24 * 3600_000);
  res.json(await svc.leadStats(db, from, to));
});

// ------------------------------------------------------------ Configuration du CRM (étapes, motifs, attribution)
/** Étapes et motifs de perte : lisibles aussi par le membre à qui une demande est confiée, puisqu'il en change l'étape. */
async function assertReadsStages(userId: string) {
  if (await canManageAll(userId)) return;
  const [mine] = await db.select({ id: leads.id }).from(leads).where(eq(leads.assigneeId, userId)).limit(1);
  if (!mine) throw AppError.forbidden();
}
crmRouter.get('/config/stages', async (req, res) => {
  await assertReadsStages(req.auth!.userId);
  res.json({ items: await db.select().from(leadStages).orderBy(asc(leadStages.position)) });
});
crmRouter.get('/config/lost-reasons', async (req, res) => {
  await assertReadsStages(req.auth!.userId);
  res.json({ items: await db.select().from(leadLostReasons).orderBy(asc(leadLostReasons.label)) });
});

const config = Router();
config.use(requireRelation('can_manage_leads', () => PLATFORM));

config.post('/stages', validate({ body: stageUpsertSchema }), async (req, res) => {
  res.json(await svc.upsertStage(db, req.body, req.auth!.userId));
});

config.post('/lost-reasons', validate({ body: lostReasonUpsertSchema }), async (req, res) => {
  const [row] = await db
    .insert(leadLostReasons)
    .values(req.body)
    .onConflictDoUpdate({ target: leadLostReasons.key, set: { label: req.body.label, excludeFromConversion: req.body.excludeFromConversion, recontactAfterDays: req.body.recontactAfterDays, active: req.body.active } })
    .returning();
  await audit(db, { actorId: req.auth!.userId, action: 'crm.lost_reason_upserted', targetType: 'lead_lost_reason', targetId: row!.id, meta: req.body });
  res.json(row);
});

config.get('/routing-rules', async (_req, res) => {
  res.json({ items: await db.select().from(leadRoutingRules).orderBy(asc(leadRoutingRules.rubric), asc(leadRoutingRules.priority)) });
});
config.post('/routing-rules', validate({ body: routingRuleSchema }), async (req, res) => {
  await svc.assertRoutingRule(db, req.body);
  const [row] = await db.insert(leadRoutingRules).values(req.body).returning();
  await audit(db, { actorId: req.auth!.userId, action: 'crm.routing_rule_created', targetType: 'routing_rule', targetId: row!.id, meta: req.body });
  res.status(201).json(row);
});
config.patch('/routing-rules/:id', validate({ params: idParams, body: routingRulePatchSchema }), async (req, res) => {
  const [cur] = await db.select().from(leadRoutingRules).where(eq(leadRoutingRules.id, String(req.params.id)));
  if (!cur) throw AppError.notFound();
  await svc.assertRoutingRule(db, { rubric: req.body.rubric ?? cur.rubric, city: req.body.city === undefined ? cur.city : req.body.city, assigneeIds: req.body.assigneeIds ?? cur.assigneeIds }, cur.id);
  const [row] = await db.update(leadRoutingRules).set(req.body).where(eq(leadRoutingRules.id, String(req.params.id))).returning();
  if (!row) throw AppError.notFound();
  await audit(db, { actorId: req.auth!.userId, action: 'crm.routing_rule_updated', targetType: 'routing_rule', targetId: row.id, meta: req.body });
  res.json(row);
});

crmRouter.use('/config', config);
