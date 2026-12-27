/**
 * Suivi d'une demande ouverte (décision du 27/12/2026) : prévenir le responsable, rappels datés, priorité, auteur lisible d'un évènement,
 * preuve de transmission. Sans import de leads.service.ts ni de designbuild : les deux s'en servent.
 */
import { and, asc, eq, isNull, lte, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { leadEvents, leadLostReasons, leads, leadStages, users, type Lead } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { listLabels, refreshContentCache, textOf } from '../content/content.service.js';
import { FINANCE_OBJECTS, FINANCE_TYPES, SITUATIONS } from '../finance/finance.schema.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { termLabels } from '../taxonomy/taxonomy.cache.js';
import { mailTeam, recordTeamEvent, type TeamCategory } from '../team-notifications/team-notifications.service.js';
import { leadUpdateEmail } from './leads.emails.js';

const DAY_MS = 24 * 3600_000;

/** Date de relance d'un lead perdu : maintenant + N jours, ou null si le motif ne prévoit pas de relance. */
export function recontactDate(from: Date, days: number | null): Date | null {
  return days && days > 0 ? new Date(from.getTime() + days * DAY_MS) : null;
}

/** Motif de clôture, obligatoire et encore proposé par l'équipe. */
export async function closingReason(tx: DbOrTx, key: string | undefined) {
  if (!key) throw AppError.badRequest('LOST_REASON_REQUIRED', 'Indiquez le motif de perte.');
  const [reason] = await tx.select().from(leadLostReasons).where(and(eq(leadLostReasons.key, key), eq(leadLostReasons.active, true)));
  if (!reason) throw AppError.badRequest('UNKNOWN_LOST_REASON', 'Motif de perte inconnu.');
  return reason;
}

/**
 * Demande déplacée par ce qui arrive au projet (devis, choix, clôture), demande déjà verrouillée. Vers « Devis / offre » : seulement si elle est
 * en amont. Déjà close dans le même sens : rien. Rend `true` si l'étape a changé.
 */
export async function moveLead(
  tx: DbOrTx,
  lead: Lead,
  key: 'offer' | 'won' | 'lost',
  o: { actorId: string | null; body?: string | null; reason?: { id: string; key: string; recontactAfterDays: number | null }; meta?: Record<string, unknown> },
): Promise<boolean> {
  const [stage] = await tx.select().from(leadStages).where(eq(leadStages.key, key));
  const [current] = await tx.select().from(leadStages).where(eq(leadStages.id, lead.stageId));
  if (!stage || !current) throw new Error(`Étape « ${key} » absente (migration 0002)`);
  if (key === 'offer' ? current.kind !== 'open' || current.position >= stage.position : current.kind === stage.kind) return false;
  const now = new Date();
  const recontactAt = recontactDate(now, o.reason?.recontactAfterDays ?? null);
  await tx
    .update(leads)
    .set({ stageId: stage.id, lostReasonId: o.reason?.id ?? null, recontactAt, ...(key === 'offer' ? {} : { closedAt: now, ...NO_FOLLOW_UP }) })
    .where(eq(leads.id, lead.id));
  await tx.insert(leadEvents).values({
    leadId: lead.id,
    type: 'stage_changed',
    actorId: o.actorId,
    body: o.body ?? null,
    meta: { from: lead.stageId, to: stage.id, stage: stage.key, lostReason: o.reason?.key ?? null, ...(recontactAt ? { recontactAt: recontactAt.toISOString() } : {}), ...o.meta },
  });
  return true;
}

// ------------------------------------------------------------------ Prévenir le responsable

type LeadRef = Pick<Lead, 'id' | 'reference' | 'rubric' | 'assigneeId'>;
export type TeamAlert = { category: TeamCategory; lead: LeadRef; recorded: Awaited<ReturnType<typeof recordTeamEvent>>; title: string; summary: string } | null;

/**
 * Responsable de la demande prévenu dans la transaction du fait. Sans responsable : centre de notifications de l'équipe, et l'e-mail aux
 * destinataires réglés, à envoyer après validation avec `mailAlert`.
 */
export async function tellOwner(tx: DbOrTx, lead: LeadRef, type: string, name: string, vars: Record<string, string | number>, o: { category?: TeamCategory; body?: string | null } = {}): Promise<TeamAlert> {
  const text = await notifText(tx, name, { reference: lead.reference, ...vars });
  const title = text.title;
  const summary = o.body || (text.body ?? '');
  const link = `/crm/leads/${lead.id}`;
  if (lead.assigneeId) {
    await notify(tx, { userId: lead.assigneeId, type, title, body: summary, link });
    return null;
  }
  const category = o.category ?? 'new_lead';
  return { category, lead, title, summary, recorded: await recordTeamEvent(tx, category, { title, summary, link, payload: { kind: type, leadId: lead.id, reference: lead.reference, rubric: lead.rubric } }) };
}

/** E-mail de `tellOwner`, après validation. Ne lève jamais : l'alerte est déjà au centre de notifications. */
export async function mailAlert(db: Db, a: TeamAlert): Promise<void> {
  if (!a) return;
  try {
    await mailTeam(db, a.category, a.recorded, { email: { ...(await leadUpdateEmail(db, { reference: a.lead.reference, rubric: a.lead.rubric, leadId: a.lead.id, title: a.title, summary: a.summary })), tag: 'lead_update' } });
  } catch (err) {
    logger.error({ err, leadId: a.lead.id }, 'E-mail de suivi d’une demande');
  }
}

// ------------------------------------------------------------------ Rappels et priorité

/** Demande close : son rappel n'a plus d'objet. */
export const NO_FOLLOW_UP = { followUpAt: null, followUpNote: null, followUpNotifiedAt: null } as const;

async function openLead(tx: DbOrTx, input: { leadId: string; actorId: string; assignedOnly?: boolean }): Promise<Lead> {
  const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).for('update');
  if (!lead) throw AppError.notFound('Lead introuvable.');
  if (input.assignedOnly && lead.assigneeId !== input.actorId) throw AppError.forbidden();
  if (lead.closedAt) throw AppError.conflict('LEAD_CLOSED', 'Cette demande est clôturée.');
  return lead;
}

const followUpOf = (l: Lead) => ({ id: l.id, followUpAt: l.followUpAt, followUpNote: l.followUpNote, priority: l.priority });
const when = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(d);

/** Rappel daté (« rappeler jeudi »). `at` nul : retiré. Note absente : inchangée. Nouvelle date : le responsable sera prévenu de nouveau. */
export async function setFollowUp(db: Db, input: { leadId: string; at: Date | null; note?: string | null | undefined; seenAt?: Date | null | undefined; actorId: string; assignedOnly?: boolean }) {
  if (input.at && input.at <= new Date()) throw AppError.badRequest('FOLLOW_UP_PAST', 'Choisissez une date à venir pour ce rappel.');
  return db.transaction(async (tx) => {
    const lead = await openLead(tx, input);
    const note = input.at ? (input.note === undefined ? lead.followUpNote : input.note || null) : null;
    const moved = input.at?.getTime() !== lead.followUpAt?.getTime();
    if (!moved && note === lead.followUpNote) return followUpOf(lead);
    if (input.seenAt !== undefined && input.seenAt?.getTime() !== lead.followUpAt?.getTime()) throw AppError.conflict('FOLLOW_UP_CHANGED', 'Le rappel de cette demande a changé depuis son affichage : rechargez la page.');
    const [saved] = await tx.update(leads).set({ followUpAt: input.at, followUpNote: note, ...(moved ? { followUpNotifiedAt: null } : {}) }).where(eq(leads.id, lead.id)).returning();
    await refreshContentCache(tx);
    const body = input.at ? [textOf('historique.crm.rappel', { date: when(input.at) }), note].filter(Boolean).join('\n') : textOf('historique.crm.rappel_retire');
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'note', actorId: input.actorId, body, meta: { kind: 'follow_up', at: input.at?.toISOString() ?? null } });
    return followUpOf(saved!);
  });
}

export async function setPriority(db: Db, input: { leadId: string; priority: 0 | 1; actorId: string; assignedOnly?: boolean }) {
  return db.transaction(async (tx) => {
    const lead = await openLead(tx, input);
    if (lead.priority === input.priority) return followUpOf(lead);
    const [saved] = await tx.update(leads).set({ priority: input.priority }).where(eq(leads.id, lead.id)).returning();
    await refreshContentCache(tx);
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'note', actorId: input.actorId, body: textOf(input.priority ? 'historique.crm.priorite_haute' : 'historique.crm.priorite_normale'), meta: { kind: 'priority', priority: input.priority } });
    return followUpOf(saved!);
  });
}

/** Filtres communs à la liste, au pipeline et à l'export. */
export function followUpFilters(f: { followUp?: 'due' | 'planned' | undefined; priority?: number | undefined }): SQL[] {
  const out: SQL[] = [];
  if (f.followUp) out.push(isNull(leads.closedAt), f.followUp === 'due' ? sql`${leads.followUpAt} <= now()` : sql`${leads.followUpAt} > now()`);
  if (f.priority !== undefined) out.push(eq(leads.priority, f.priority));
  return out;
}

/** Tâche `leads-follow-up` : chaque rappel échu est annoncé une fois. Marque et avis dans la même transaction ; deux passages ensemble : un seul avis. */
export async function runDueFollowUps(db: Db, now = new Date()): Promise<number> {
  const due = and(lte(leads.followUpAt, now), isNull(leads.followUpNotifiedAt), isNull(leads.closedAt));
  let n = 0;
  for (const { id } of await db.select({ id: leads.id }).from(leads).where(due).orderBy(asc(leads.followUpAt)).limit(200)) {
    try {
      const told = await db.transaction(async (tx) => {
        const [lead] = await tx.select().from(leads).where(and(eq(leads.id, id), due)).for('update');
        if (!lead) return null;
        await tx.update(leads).set({ followUpNotifiedAt: now }).where(eq(leads.id, id));
        return { alert: await tellOwner(tx, lead, 'lead.follow_up', 'lead_rappel', {}, { category: 'overdue_callback', body: lead.followUpNote }) };
      });
      if (!told) continue;
      n++;
      await mailAlert(db, told.alert);
    } catch (err) {
      // Les autres rappels partent ; celui-ci reste à annoncer au prochain passage
      logger.error({ err, leadId: id }, 'Rappel d’une demande');
    }
  }
  return n;
}

// ------------------------------------------------------------------ Lecture

/** Historique du CRM avec son auteur : l'équipe, le demandeur, un professionnel, ou le système. */
export async function leadHistory(db: DbOrTx, lead: { id: string; requesterId: string | null }) {
  const rows = await db
    .select({ e: leadEvents, firstName: users.firstName, lastName: users.lastName, kind: users.kind })
    .from(leadEvents)
    .leftJoin(users, eq(users.id, leadEvents.actorId))
    .where(eq(leadEvents.leadId, lead.id))
    .orderBy(asc(leadEvents.createdAt));
  return rows.map(({ e, firstName, lastName, kind }) => {
    const proName = (e.meta as { proName?: unknown } | null)?.proName;
    const actorKind = !e.actorId ? 'system' : kind === 'staff' ? 'team' : e.actorId === lead.requesterId ? 'client' : 'professional';
    return { ...e, actorKind, actorName: actorKind === 'professional' && typeof proName === 'string' ? proName : [firstName, lastName].filter(Boolean).join(' ') || null };
  });
}

/** Durée d'un prêt en années, les mois en complément comme sur le site : « 5 ans (60 mois) », « 1 an 6 mois (18 mois) ». */
export function loanDuration(months: number): string {
  const mois = (n: number) => textOf('api.demande.duree_mois', { nombre: n });
  const years = Math.floor(months / 12);
  if (!years) return mois(months);
  const rest = months % 12;
  return textOf('api.demande.duree_annees', { duree: [textOf(years > 1 ? 'site.financement.duree_n_ans' : 'site.financement.duree_n_an', { n: years }), rest ? mois(rest) : ''].filter(Boolean).join(' '), mois: months });
}

/**
 * Financement : les réponses du formulaire (`object`, `amount`, `financingType`…) aussi sous les clés que la page de la demande affiche
 * (`montant`, `objet`…), avec leurs libellés. Calculé à la lecture : vaut pour les demandes déjà envoyées.
 */
export function financeDetail(data: Record<string, unknown>): Record<string, unknown> {
  const label = (labels: Record<string, string>, v: unknown) => (typeof v === 'string' ? labels[v] : undefined);
  const shown = {
    montant: typeof data.amount === 'number' ? data.amount : undefined,
    objet: label(termLabels('finance.object', FINANCE_OBJECTS), data.object),
    financement: label(listLabels('option.type_financement', FINANCE_TYPES), data.financingType),
    duree: typeof data.durationMonths === 'number' ? loanDuration(data.durationMonths) : undefined,
    situation: label(listLabels('option.situation_financement', SITUATIONS), data.situation),
  };
  return { ...data, ...Object.fromEntries(Object.entries(shown).filter(([, v]) => v !== undefined)) };
}
