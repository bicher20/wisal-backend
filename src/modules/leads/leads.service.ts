import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { leadEvents, leadLostReasons, leadRoutingRules, leads, leadStages, users, type Lead } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { leadAckEmail, leadAlertEmail, leadEscalationEmail } from './leads.emails.js';
import { AppError } from '../../shared/utils/AppError.js';
import { addBusinessMinutes } from '../../shared/utils/businessHours.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, PLATFORM, userRef } from '../authz/authz.service.js';
import { notify } from '../notifications/notifications.service.js';
import { getSetting } from '../settings/settings.service.js';
import { scheduleSlaCheck } from './leads.jobs.js';
import { RUBRIC_LABELS, type CreateLeadInput, type Rubric } from './leads.schema.js';
import { renderEmailTemplate } from '../cms/cms.service.js';
import { env } from '../../config/env.js';

const leadRef = (id: string) => `lead:${id}`;

function newReference(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[randomInt(0, alphabet.length)];
  return `WSL-${new Date().getFullYear()}-${s}`;
}

async function stageByKey(db: DbOrTx, key: string) {
  const [stage] = await db.select().from(leadStages).where(and(eq(leadStages.key, key), eq(leadStages.active, true)));
  if (!stage) throw AppError.badRequest('UNKNOWN_STAGE', 'Étape inconnue.');
  return stage;
}

/** Attribution automatique : règle la plus prioritaire (ville exacte avant règle générale), tour de rôle. */
async function routeAssignee(tx: DbOrTx, rubric: Rubric, city?: string): Promise<string | null> {
  const rules = await tx
    .select()
    .from(leadRoutingRules)
    .where(
      and(
        eq(leadRoutingRules.rubric, rubric),
        eq(leadRoutingRules.active, true),
        city ? or(isNull(leadRoutingRules.city), sql`lower(${leadRoutingRules.city}) = ${city.toLowerCase()}`) : isNull(leadRoutingRules.city),
      ),
    )
    .orderBy(sql`(${leadRoutingRules.city} is null)`, asc(leadRoutingRules.priority))
    .limit(1)
    .for('update');
  const rule = rules[0];
  if (!rule || rule.assigneeIds.length === 0) return null;
  const assignee = rule.assigneeIds[rule.cursor % rule.assigneeIds.length]!;
  await tx.update(leadRoutingRules).set({ cursor: rule.cursor + 1 }).where(eq(leadRoutingRules.id, rule.id));
  return assignee;
}

export async function createLead(db: Db, requesterId: string, input: CreateLeadInput): Promise<Lead> {
  const [requester] = await db.select().from(users).where(eq(users.id, requesterId));
  if (!requester) throw AppError.unauthorized();

  const slaMinutes = (await getSetting(db, 'leads.slaMinutes'))[input.rubric] ?? 240;
  const hours = await getSetting(db, 'leads.businessHours');
  const slaDueAt = addBusinessMinutes(new Date(), slaMinutes, hours);

  const lead = await db.transaction(async (tx) => {
    const stage = await stageByKey(tx, 'new');
    const assigneeId = await routeAssignee(tx, input.rubric, input.city);
    const [created] = await tx
      .insert(leads)
      .values({
        reference: newReference(),
        rubric: input.rubric,
        type: input.type,
        requesterId,
        subjectType: input.subjectType ?? null,
        subjectId: input.subjectId ?? null,
        city: input.city ?? null,
        message: input.message ?? null,
        data: input.data,
        source: input.source,
        stageId: stage.id,
        assigneeId,
        partnerConsentAt: input.partnerConsent ? new Date() : null,
        slaDueAt,
      })
      .returning();
    const l = created!;
    await tx.insert(leadEvents).values({ leadId: l.id, type: 'created', actorId: requesterId });
    if (assigneeId) {
      await tx.insert(leadEvents).values({ leadId: l.id, type: 'assigned', meta: { assigneeId, auto: true } });
      await notify(tx, {
        userId: assigneeId,
        type: 'lead.assigned',
        title: `Nouveau lead ${l.reference}`,
        body: `${input.rubric} · ${requester.firstName} ${requester.lastName}`,
        link: `/crm/leads/${l.id}`,
      });
    }
    await notify(tx, {
      userId: requesterId,
      type: 'lead.received',
      title: 'Demande bien reçue',
      body: `Référence ${l.reference}. Un conseiller Wisal vous contacte rapidement.`,
      link: `/mon-espace/demandes`,
    });
    await enqueueTuples(tx, {
      writes: [
        { user: PLATFORM, relation: 'platform', object: leadRef(l.id) },
        { user: userRef(requesterId), relation: 'requester', object: leadRef(l.id) },
        ...(assigneeId ? [{ user: userRef(assigneeId), relation: 'assignee', object: leadRef(l.id) }] : []),
      ],
    });
    return l;
  });

  // Après validation de la transaction : emails et contrôle SLA planifié
  await afterLeadCreated(db, lead, requester).catch((err) => logger.error({ err, leadId: lead.id }, 'Suites de création du lead'));
  return lead;
}

async function afterLeadCreated(db: Db, lead: Lead, requester: { email: string; firstName: string }) {
  const custom = await renderEmailTemplate(db, 'lead_ack', { firstName: requester.firstName, reference: lead.reference, rubric: RUBRIC_LABELS[lead.rubric], link: `${env.WEB_URL}/mon-espace/demandes` });
  await sendMail({ to: requester.email, ...(custom ?? leadAckEmail({ firstName: requester.firstName, reference: lead.reference, rubric: lead.rubric })), tag: 'lead_ack' });
  const recipients = new Set(await getSetting(db, 'leads.teamEmails'));
  if (lead.assigneeId) {
    const [a] = await db.select({ email: users.email }).from(users).where(eq(users.id, lead.assigneeId));
    if (a) recipients.add(a.email);
  }
  for (const to of recipients) {
    await sendMail({ to, ...leadAlertEmail({ reference: lead.reference, rubric: lead.rubric, leadId: lead.id, slaDueAt: lead.slaDueAt }), tag: 'lead_alert' });
  }
  await scheduleSlaCheck(lead.id, lead.slaDueAt);
}

/** Changement d'étape (glisser-déposer du pipeline). « Perdu » exige un motif. */
export async function changeStage(
  db: Db,
  input: { leadId: string; stage: string; lostReason?: string | undefined; note?: string | undefined; actorId: string },
) {
  return db.transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).for('update');
    if (!lead) throw AppError.notFound('Lead introuvable.');
    const stage = await stageByKey(tx, input.stage);
    let lostReasonId: string | null = null;
    if (stage.kind === 'lost') {
      if (!input.lostReason) throw AppError.badRequest('LOST_REASON_REQUIRED', 'Indiquez le motif de perte.');
      const [reason] = await tx.select().from(leadLostReasons).where(and(eq(leadLostReasons.key, input.lostReason), eq(leadLostReasons.active, true)));
      if (!reason) throw AppError.badRequest('UNKNOWN_LOST_REASON', 'Motif de perte inconnu.');
      lostReasonId = reason.id;
    }
    const now = new Date();
    const [updated] = await tx
      .update(leads)
      .set({
        stageId: stage.id,
        lostReasonId,
        firstContactAt: lead.firstContactAt ?? (stage.countsAsContact ? now : null),
        closedAt: stage.kind === 'open' ? null : now,
      })
      .where(eq(leads.id, lead.id))
      .returning();
    await tx.insert(leadEvents).values({
      leadId: lead.id,
      type: 'stage_changed',
      actorId: input.actorId,
      body: input.note ?? null,
      meta: { from: lead.stageId, to: stage.id, stage: stage.key, lostReason: input.lostReason ?? null },
    });
    return updated!;
  });
}

export async function assignLead(db: Db, input: { leadId: string; assigneeId: string | null; actorId: string }) {
  return db.transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).for('update');
    if (!lead) throw AppError.notFound('Lead introuvable.');
    if (input.assigneeId) {
      const [a] = await tx.select({ id: users.id, kind: users.kind }).from(users).where(eq(users.id, input.assigneeId));
      if (!a || a.kind !== 'staff') throw AppError.badRequest('INVALID_ASSIGNEE', 'Le lead doit être attribué à un membre de l’équipe Wisal.');
    }
    const [updated] = await tx.update(leads).set({ assigneeId: input.assigneeId }).where(eq(leads.id, lead.id)).returning();
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'assigned', actorId: input.actorId, meta: { from: lead.assigneeId, to: input.assigneeId } });
    await enqueueTuples(tx, {
      deletes: lead.assigneeId ? [{ user: userRef(lead.assigneeId), relation: 'assignee', object: leadRef(lead.id) }] : [],
      writes: input.assigneeId ? [{ user: userRef(input.assigneeId), relation: 'assignee', object: leadRef(lead.id) }] : [],
    });
    if (input.assigneeId && input.assigneeId !== input.actorId) {
      await notify(tx, { userId: input.assigneeId, type: 'lead.assigned', title: `Lead ${lead.reference} attribué`, link: `/crm/leads/${lead.id}` });
    }
    return updated!;
  });
}

/** Activité (note, appel, email, WhatsApp, transmission). Un échange avec le praticien arrête le chrono SLA. */
export async function addActivity(db: Db, input: { leadId: string; type: 'note' | 'call' | 'email' | 'whatsapp' | 'transferred_to_partner'; body: string; actorId: string }) {
  return db.transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).for('update');
    if (!lead) throw AppError.notFound('Lead introuvable.');
    if (input.type === 'transferred_to_partner' && !lead.partnerConsentAt) {
      throw AppError.badRequest('NO_PARTNER_CONSENT', 'Le praticien n’a pas consenti au partage avec les partenaires.');
    }
    const [event] = await tx.insert(leadEvents).values({ leadId: lead.id, type: input.type, actorId: input.actorId, body: input.body }).returning();
    if (input.type !== 'note' && !lead.firstContactAt) {
      await tx.update(leads).set({ firstContactAt: new Date() }).where(eq(leads.id, lead.id));
    }
    return event!;
  });
}

export async function markInvoiced(db: Db, leadId: string, actorId: string, ip?: string) {
  return db.transaction(async (tx) => {
    const [lead] = await tx.update(leads).set({ invoicedAt: new Date() }).where(and(eq(leads.id, leadId), isNull(leads.invoicedAt))).returning();
    if (!lead) throw AppError.conflict('ALREADY_INVOICED', 'Lead introuvable ou déjà facturé.');
    await tx.insert(leadEvents).values({ leadId, type: 'invoiced', actorId });
    await audit(tx, { actorId, action: 'lead.invoiced', targetType: 'lead', targetId: leadId, ip });
    return lead;
  });
}

// ------------------------------------------------------------------ Lecture

const leadColumns = {
  id: leads.id,
  reference: leads.reference,
  rubric: leads.rubric,
  type: leads.type,
  city: leads.city,
  subjectType: leads.subjectType,
  subjectId: leads.subjectId,
  stage: leadStages.key,
  stageLabel: leadStages.label,
  stageKind: leadStages.kind,
  assigneeId: leads.assigneeId,
  slaDueAt: leads.slaDueAt,
  firstContactAt: leads.firstContactAt,
  closedAt: leads.closedAt,
  invoicedAt: leads.invoicedAt,
  createdAt: leads.createdAt,
  requester: { id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone },
};

export async function listLeads(
  db: Db,
  f: { stage?: string; rubric?: Rubric; assignee?: string; overdue?: boolean; q?: string; limit: number; offset: number },
  restrictToAssignee?: string,
) {
  const where: SQL[] = [];
  if (restrictToAssignee) where.push(eq(leads.assigneeId, restrictToAssignee));
  if (f.stage) where.push(eq(leadStages.key, f.stage));
  if (f.rubric) where.push(eq(leads.rubric, f.rubric));
  if (f.assignee === 'none') where.push(isNull(leads.assigneeId));
  else if (f.assignee) where.push(eq(leads.assigneeId, f.assignee));
  if (f.overdue) where.push(and(isNull(leads.firstContactAt), isNull(leads.closedAt), lt(leads.slaDueAt, new Date()))!);
  if (f.q) {
    const like = `%${f.q.replace(/[%_]/g, '')}%`;
    where.push(or(ilike(leads.reference, like), ilike(users.lastName, like), ilike(users.email, like), ilike(users.phone, like))!);
  }
  const rows = await db
    .select(leadColumns)
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .innerJoin(users, eq(users.id, leads.requesterId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(leads.createdAt))
    .limit(f.limit)
    .offset(f.offset);
  return rows;
}

export async function getLead(db: Db, leadId: string) {
  const [row] = await db
    .select({ ...leadColumns, message: leads.message, data: leads.data, source: leads.source, partnerConsentAt: leads.partnerConsentAt, lostReasonId: leads.lostReasonId })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .innerJoin(users, eq(users.id, leads.requesterId))
    .where(eq(leads.id, leadId));
  if (!row) throw AppError.notFound('Lead introuvable.');
  const events = await db.select().from(leadEvents).where(eq(leadEvents.leadId, leadId)).orderBy(asc(leadEvents.createdAt));
  return { ...row, events };
}

/** Vue praticien : ses demandes avec un statut simple. */
export async function listMyLeads(db: Db, requesterId: string) {
  const rows = await db
    .select({ id: leads.id, reference: leads.reference, rubric: leads.rubric, type: leads.type, stage: leadStages.key, kind: leadStages.kind, firstContactAt: leads.firstContactAt, createdAt: leads.createdAt })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .where(eq(leads.requesterId, requesterId))
    .orderBy(desc(leads.createdAt));
  return rows.map((r) => ({
    id: r.id,
    reference: r.reference,
    rubric: r.rubric,
    type: r.type,
    createdAt: r.createdAt,
    status:
      r.kind !== 'open' ? 'closed' : r.stage === 'transferred' ? 'transferred' : r.stage === 'offer' ? 'answered' : r.firstContactAt ? 'in_progress' : 'received',
  }));
}

/** Indicateurs du tableau de bord CRM. */
export async function leadStats(db: Db, from: Date, to: Date) {
  const range = and(gte(leads.createdAt, from), lte(leads.createdAt, to));
  const [totals] = await db
    .select({
      total: sql<number>`count(*)::int`,
      contacted: sql<number>`count(${leads.firstContactAt})::int`,
      slaOk: sql<number>`count(*) filter (where ${leads.firstContactAt} <= ${leads.slaDueAt})::int`,
      avgFirstContactMin: sql<number | null>`round(avg(extract(epoch from (${leads.firstContactAt} - ${leads.createdAt})) / 60))::int`,
      overdue: sql<number>`count(*) filter (where ${leads.firstContactAt} is null and ${leads.closedAt} is null and ${leads.slaDueAt} < now())::int`,
    })
    .from(leads)
    .where(range);
  const [conv] = await db
    .select({
      won: sql<number>`count(*) filter (where ${leadStages.kind} = 'won')::int`,
      closedCounted: sql<number>`count(*) filter (where ${leadStages.kind} in ('won','lost') and coalesce(${leadLostReasons.excludeFromConversion}, false) = false)::int`,
    })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .leftJoin(leadLostReasons, eq(leadLostReasons.id, leads.lostReasonId))
    .where(range);
  const byRubric = await db.select({ rubric: leads.rubric, n: sql<number>`count(*)::int` }).from(leads).where(range).groupBy(leads.rubric);
  const bySource = await db
    .select({ source: sql<string>`coalesce(${leads.source}->>'utmSource', 'direct')`, n: sql<number>`count(*)::int` })
    .from(leads)
    .where(range)
    .groupBy(sql`1`);
  const byAssignee = await db
    .select({ assigneeId: leads.assigneeId, n: sql<number>`count(*)::int`, won: sql<number>`count(*) filter (where ${leadStages.kind} = 'won')::int` })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .where(range)
    .groupBy(leads.assigneeId);
  const t = totals!;
  return {
    total: t.total,
    overdue: t.overdue,
    avgFirstContactMinutes: t.avgFirstContactMin,
    slaRate: t.contacted ? Math.round((t.slaOk / t.contacted) * 100) : null,
    conversionRate: conv!.closedCounted ? Math.round((conv!.won / conv!.closedCounted) * 100) : null,
    byRubric,
    bySource,
    byAssignee,
  };
}

// ------------------------------------------------------------------ Automatisations

/** Contrôle SLA (job planifié à l'échéance) : sans premier contact, on escalade une seule fois. */
export async function checkSla(db: Db, leadId: string): Promise<boolean> {
  const escalated = await db.transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update');
    if (!lead || lead.firstContactAt || lead.closedAt || lead.escalatedAt || lead.slaDueAt > new Date()) return null;
    await tx.update(leads).set({ escalatedAt: new Date() }).where(eq(leads.id, lead.id));
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'sla_escalated' });
    if (lead.assigneeId) {
      await notify(tx, { userId: lead.assigneeId, type: 'lead.sla', title: `Délai dépassé : ${lead.reference}`, body: 'Le praticien attend votre appel.', link: `/crm/leads/${lead.id}` });
    }
    return lead;
  });
  if (!escalated) return false;
  for (const to of await getSetting(db, 'leads.teamEmails')) {
    await sendMail({ to, ...leadEscalationEmail({ reference: escalated.reference, leadId: escalated.id, rubric: escalated.rubric }), tag: 'lead_sla' });
  }
  return true;
}

/** Leads ouverts en retard (filet de sécurité si un job planifié a été perdu). */
export async function overdueLeadIds(db: Db): Promise<string[]> {
  const rows = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(isNull(leads.firstContactAt), isNull(leads.closedAt), isNull(leads.escalatedAt), lt(leads.slaDueAt, new Date())))
    .limit(500);
  return rows.map((r) => r.id);
}

export async function staffIdsExist(db: DbOrTx, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const rows = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.kind, 'staff')));
  return rows.length === new Set(ids).size;
}
