import { Router } from 'express';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { leadLostReasons, leadRoutingRules, leadStages } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { check, PLATFORM, requireRelation } from '../authz/authz.service.js';
import {
  activitySchema,
  adminListQuery,
  assignSchema,
  createLeadSchema,
  lostReasonUpsertSchema,
  routingRulePatchSchema,
  routingRuleSchema,
  stageChangeSchema,
  stageUpsertSchema,
  statsQuery,
} from './leads.schema.js';
import * as svc from './leads.service.js';

const idParams = z.object({ id: z.uuid() });

// ------------------------------------------------------------ Côté praticien
export const leadsRouter = Router();
leadsRouter.use(requireAuth);

leadsRouter.post('/', validate({ body: createLeadSchema }), async (req, res) => {
  const lead = await svc.createLead(db, req.auth!.userId, req.body);
  res.status(201).json({ id: lead.id, reference: lead.reference });
});

leadsRouter.get('/mine', async (req, res) => {
  res.json({ items: await svc.listMyLeads(db, req.auth!.userId) });
});

// ------------------------------------------------------------ CRM (équipe Wisal)
export const crmRouter = Router();
crmRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));

const canManageAll = (userId: string) => check(userId, 'can_manage_leads', PLATFORM);

async function assertLeadAccess(userId: string, leadId: string) {
  if (await canManageAll(userId)) return;
  if (!(await check(userId, 'can_manage', `lead:${leadId}`))) throw AppError.forbidden();
}

crmRouter.get('/leads', validate({ query: adminListQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof adminListQuery>;
  const userId = req.auth!.userId;
  const all = await canManageAll(userId);
  const filters = { ...q, assignee: q.assignee === 'me' ? userId : q.assignee };
  res.json({ items: await svc.listLeads(db, filters, all ? undefined : userId) });
});

crmRouter.get('/leads/:id', validate({ params: idParams }), async (req, res) => {
  await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.json(await svc.getLead(db, String(req.params.id)));
});

crmRouter.post('/leads/:id/stage', validate({ params: idParams, body: stageChangeSchema }), async (req, res) => {
  await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.json(await svc.changeStage(db, { leadId: String(req.params.id), ...req.body, actorId: req.auth!.userId }));
});

crmRouter.post('/leads/:id/activities', validate({ params: idParams, body: activitySchema }), async (req, res) => {
  await assertLeadAccess(req.auth!.userId, String(req.params.id));
  res.status(201).json(await svc.addActivity(db, { leadId: String(req.params.id), ...req.body, actorId: req.auth!.userId }));
});

crmRouter.post('/leads/:id/assign', validate({ params: idParams, body: assignSchema }), async (req, res) => {
  if (!(await canManageAll(req.auth!.userId))) throw AppError.forbidden();
  res.json(await svc.assignLead(db, { leadId: String(req.params.id), assigneeId: req.body.assigneeId, actorId: req.auth!.userId }));
});

crmRouter.post('/leads/:id/invoiced', validate({ params: idParams }), async (req, res) => {
  if (!(await canManageAll(req.auth!.userId))) throw AppError.forbidden();
  res.json(await svc.markInvoiced(db, String(req.params.id), req.auth!.userId, req.ip));
});

crmRouter.get('/stats', requireRelation('can_manage_leads', () => PLATFORM), validate({ query: statsQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof statsQuery>;
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 24 * 3600_000);
  res.json(await svc.leadStats(db, from, to));
});

// ------------------------------------------------------------ Configuration du CRM (étapes, motifs, attribution)
const config = Router();
config.use(requireRelation('can_manage_leads', () => PLATFORM));

config.get('/stages', async (_req, res) => {
  res.json({ items: await db.select().from(leadStages).orderBy(asc(leadStages.position)) });
});
config.post('/stages', validate({ body: stageUpsertSchema }), async (req, res) => {
  const [row] = await db
    .insert(leadStages)
    .values(req.body)
    .onConflictDoUpdate({ target: leadStages.key, set: { label: req.body.label, position: req.body.position, active: req.body.active, countsAsContact: req.body.countsAsContact } })
    .returning();
  // Le type d'une étape système (ouverte / gagnée / perdue) ne change jamais
  await audit(db, { actorId: req.auth!.userId, action: 'crm.stage_upserted', targetType: 'lead_stage', targetId: row!.id, meta: req.body });
  res.json(row);
});

config.get('/lost-reasons', async (_req, res) => {
  res.json({ items: await db.select().from(leadLostReasons).orderBy(asc(leadLostReasons.label)) });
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
  if (!(await svc.staffIdsExist(db, req.body.assigneeIds))) throw AppError.badRequest('INVALID_ASSIGNEE', 'Chaque personne doit faire partie de l’équipe Wisal.');
  const [row] = await db.insert(leadRoutingRules).values(req.body).returning();
  await audit(db, { actorId: req.auth!.userId, action: 'crm.routing_rule_created', targetType: 'routing_rule', targetId: row!.id, meta: req.body });
  res.status(201).json(row);
});
config.patch('/routing-rules/:id', validate({ params: idParams, body: routingRulePatchSchema }), async (req, res) => {
  if (req.body.assigneeIds && !(await svc.staffIdsExist(db, req.body.assigneeIds))) throw AppError.badRequest('INVALID_ASSIGNEE', 'Chaque personne doit faire partie de l’équipe Wisal.');
  const [row] = await db.update(leadRoutingRules).set(req.body).where(eq(leadRoutingRules.id, String(req.params.id))).returning();
  if (!row) throw AppError.notFound();
  await audit(db, { actorId: req.auth!.userId, action: 'crm.routing_rule_updated', targetType: 'routing_rule', targetId: row.id, meta: req.body });
  res.json(row);
});

crmRouter.use('/config', config);
