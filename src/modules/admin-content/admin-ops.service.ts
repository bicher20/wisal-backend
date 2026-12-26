/**
 * Écrans opérationnels de l'admin (agent ADMIN-CRUD-2, 18/12/2026) : export CSV « ce que je vois » (filtres appliqués
 * ou lignes cochées) et actions groupées sur le CRM, les commandes Fournitures, les inscriptions Academy,
 * les candidatures et les paiements, et journal d'audit global filtré pour les rôles de modération.
 *
 * Minimisation (loi 09-08) : les exports ne contiennent que ce que l'écran affiche déjà au rôle concerné ;
 * candidatures sans lettre, CV ni note du recruteur ; paiements sans identifiant de transaction bancaire.
 */
import { followUpFilters } from '../leads/leads.suivi.js';
import { and, desc, eq, gte, ilike, inArray, isNull, lt, lte, not, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import {
  academyCourses,
  academyRegistrations,
  academySessions,
  auditLogs,
  jobApplications,
  leads,
  leadStages,
  listings,
  organizations,
  payments,
  supplyOrders,
  users,
} from '../../db/schema.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { CONTENT_INDEX } from '../content/content.registry.js';
import { LEAD_RUBRICS } from '../leads/leads.schema.js';
import { parseIds } from './admin-accounts.service.js';
import { toCsv } from './admin-content.service.js';

const like = (q: string) => `%${likeEscape(q)}%`;
const MAX_EXPORT = 5000;
const ids = z.string().trim().max(8000).optional();
const cents = (v: number | null | undefined) => (v === null || v === undefined ? null : (v / 100).toFixed(2).replace('.', ','));

// ======================================================================= CRM (leads)

export const leadsExportQuery = z.object({
  stage: z.string().max(40).optional(),
  rubric: z.enum(LEAD_RUBRICS).optional(),
  assignee: z.union([z.uuid(), z.literal('none'), z.literal('me')]).optional(),
  overdue: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(100).optional(),
  label: z.uuid().optional(),
  followUp: z.enum(['due', 'planned']).optional(),
  priority: z.coerce.number().int().min(0).max(1).optional(),
  ids,
});

export async function leadsCsv(db: Db, q: z.infer<typeof leadsExportQuery>) {
  const sel = parseIds(q.ids);
  const where: (SQL | undefined)[] = [
    ...followUpFilters(q),
    sel ? inArray(leads.id, sel) : undefined,
    q.stage ? eq(leadStages.key, q.stage) : undefined,
    q.rubric ? eq(leads.rubric, q.rubric) : undefined,
    q.assignee === 'none' ? isNull(leads.assigneeId) : q.assignee ? eq(leads.assigneeId, q.assignee) : undefined,
    q.label ? sql`exists (select 1 from crm_label_links cl where cl.lead_id = ${leads.id} and cl.label_id = ${q.label}::uuid)` : undefined,
    q.overdue === 'true' ? and(isNull(leads.firstContactAt), isNull(leads.closedAt), lt(leads.slaDueAt, new Date())) : undefined,
    q.q ? or(ilike(leads.reference, like(q.q)), ilike(users.lastName, like(q.q)), ilike(users.email, like(q.q)), ilike(leads.guestName, like(q.q)), ilike(leads.guestEmail, like(q.q))) : undefined,
  ];
  const rows = await db
    .select({
      l: leads,
      stage: leadStages.label,
      requester: sql<string | null>`${users.firstName} || ' ' || ${users.lastName}`,
      email: users.email,
      phone: users.phone,
      assignee: sql<string | null>`(select a.first_name || ' ' || a.last_name from users a where a.id = ${leads.assigneeId})`,
      labels: sql<string | null>`(select string_agg(cl2.name, ', ') from crm_label_links ll join crm_labels cl2 on cl2.id = ll.label_id where ll.lead_id = ${leads.id})`,
    })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .leftJoin(users, eq(users.id, leads.requesterId))
    .where(and(...where))
    .orderBy(desc(leads.createdAt))
    .limit(MAX_EXPORT);
  return toCsv(
    ['Référence', 'Rubrique', 'Type', 'Étape', 'Ville', 'Demandeur', 'Email', 'Téléphone', 'Attribué à', 'Étiquettes', 'Créé le', 'Premier contact', 'Échéance SLA', 'Clôturé le', 'Facturé le'],
    rows.map((r) => [r.l.reference, r.l.rubric, r.l.type, r.stage, r.l.city, ...(r.l.guestEmail ? [r.l.guestName, r.l.guestEmail, r.l.guestPhone] : [r.requester, r.email, r.phone]), r.assignee, r.labels, r.l.createdAt, r.l.firstContactAt, r.l.slaDueAt, r.l.closedAt, r.l.invoicedAt]),
  );
}

export const leadsBulkBody = z
  .strictObject({
    ids: z.array(z.uuid()).min(1).max(100),
    action: z.enum(['assign', 'stage']),
    assigneeId: z.uuid().nullable().optional(),
    stage: z.string().trim().max(40).optional(),
    lostReason: z.string().trim().max(40).optional(),
    note: z.string().trim().max(3000).optional(),
  })
  .refine((v) => (v.action === 'assign' ? v.assigneeId !== undefined : !!v.stage), { message: 'Précisez le destinataire ou l’étape.', path: ['action'] });

// ======================================================================= Commandes Fournitures

export const ordersExportQuery = z.object({
  status: z.enum(['pending', 'confirmed', 'shipped', 'delivered', 'cancelled']).optional(),
  paiement: z.enum(['cod', 'cmi']).optional(),
  q: z.string().trim().max(100).optional(),
  ids,
});

export async function ordersCsv(db: Db, q: z.infer<typeof ordersExportQuery>) {
  const sel = parseIds(q.ids);
  const rows = await db
    .select({ o: supplyOrders, items: sql<number>`(select coalesce(sum(i.qty), 0)::int from supply_order_items i where i.order_id = "supply_orders"."id")` })
    .from(supplyOrders)
    .where(
      and(
        sel ? inArray(supplyOrders.id, sel) : undefined,
        q.status ? eq(supplyOrders.status, q.status) : undefined,
        q.paiement ? eq(supplyOrders.paymentMethod, q.paiement) : undefined,
        q.q ? or(ilike(supplyOrders.code, like(q.q)), ilike(supplyOrders.email, like(q.q)), ilike(supplyOrders.lastName, like(q.q)), ilike(supplyOrders.phone, like(q.q))) : undefined,
      ),
    )
    .orderBy(desc(supplyOrders.createdAt))
    .limit(MAX_EXPORT);
  return toCsv(
    ['Commande', 'Date', 'Statut', 'Paiement', 'État du paiement', 'Client', 'Email', 'Téléphone', 'Ville', 'Articles', 'Sous-total (MAD)', 'Remise (MAD)', 'Livraison (MAD)', 'Total TTC (MAD)', 'Code promo', 'Suivi colis', 'Motif d’annulation'],
    rows.map(({ o, items }) => [o.code, o.createdAt, o.status, o.paymentMethod, o.paymentState, `${o.firstName} ${o.lastName}`, o.email, o.phone, o.city, items, cents(o.subtotalCents), cents(o.discountCents), cents(o.shippingCents), cents(o.totalCents), o.promoCode, o.trackingNumber, o.cancelReason]),
  );
}

export const ordersBulkBody = z.strictObject({
  codes: z.array(z.string().trim().regex(/^[A-Za-z0-9-]{4,40}$/)).min(1).max(100),
  status: z.enum(['confirmed', 'shipped', 'delivered', 'cancelled']),
  note: z.string().trim().max(500).optional(),
});

// ======================================================================= Inscriptions Academy

export const registrationsQuery = z.object({
  status: z.enum(['pending_payment', 'confirmed', 'waitlisted', 'attended', 'no_show', 'cancelled']).optional(),
  courseId: z.uuid().optional(),
  sessionId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  ids,
  limit: z.coerce.number().int().min(1).max(200).default(20),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type RegistrationsQuery = z.infer<typeof registrationsQuery>;

function registrationsWhere(q: RegistrationsQuery) {
  const sel = parseIds(q.ids);
  return and(
    sel ? inArray(academyRegistrations.id, sel) : undefined,
    q.status ? sql`${academyRegistrations.status} = ${q.status}` : undefined,
    q.courseId ? eq(academyRegistrations.courseId, q.courseId) : undefined,
    q.sessionId ? eq(academyRegistrations.sessionId, q.sessionId) : undefined,
    q.q ? or(ilike(academyCourses.title, like(q.q)), ilike(users.email, like(q.q)), ilike(users.lastName, like(q.q))) : undefined,
  );
}

const registrationSelect = {
  id: academyRegistrations.id,
  status: academyRegistrations.status,
  createdAt: academyRegistrations.createdAt,
  cancelledAt: academyRegistrations.cancelledAt,
  paidOnline: academyRegistrations.paidOnline,
  paymentDueAt: academyRegistrations.paymentDueAt,
  courseId: academyCourses.id,
  courseTitle: academyCourses.title,
  organizationName: sql<string>`coalesce(${organizations.name}, 'Wisal')`,
  sessionId: academySessions.id,
  sessionStartsAt: academySessions.startsAt,
  sessionCity: academySessions.city,
  participantName: sql<string>`${users.firstName} || ' ' || ${users.lastName}`,
  participantEmail: users.email,
  participantPhone: users.phone,
};

function registrationsBase(db: Db) {
  return db
    .select(registrationSelect)
    .from(academyRegistrations)
    .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .leftJoin(academySessions, eq(academySessions.id, academyRegistrations.sessionId))
    .innerJoin(users, eq(users.id, academyRegistrations.userId));
}

export async function listRegistrations(db: Db, q: RegistrationsQuery) {
  const where = registrationsWhere(q);
  const [items, [total]] = await Promise.all([
    registrationsBase(db).where(where).orderBy(desc(academyRegistrations.createdAt)).limit(q.limit).offset(q.offset),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(academyRegistrations)
      .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
      .innerJoin(users, eq(users.id, academyRegistrations.userId))
      .where(where),
  ]);
  return { items, total: total?.n ?? 0 };
}

export async function registrationsCsv(db: Db, q: RegistrationsQuery) {
  const rows = await registrationsBase(db).where(registrationsWhere(q)).orderBy(desc(academyRegistrations.createdAt)).limit(MAX_EXPORT);
  return toCsv(
    ['Identifiant', 'Formation', 'Organisme', 'Session (début)', 'Ville', 'Participant', 'Email', 'Téléphone', 'Statut', 'Payée en ligne', 'Paiement attendu avant', 'Inscrit le', 'Annulée le'],
    rows.map((r) => [r.id, r.courseTitle, r.organizationName, r.sessionStartsAt, r.sessionCity, r.participantName, r.participantEmail, r.participantPhone, r.status, r.paidOnline ? 'oui' : 'non', r.paymentDueAt, r.createdAt, r.cancelledAt]),
  );
}

export const registrationsBulkBody = z.strictObject({
  ids: z.array(z.uuid()).min(1).max(100),
  status: z.enum(['confirmed', 'attended', 'no_show', 'cancelled']),
});

// ======================================================================= Candidatures (Emploi, Campus)

export const applicationsQuery = z.object({
  status: z.string().trim().regex(/^[a-z_]{2,30}$/).optional(),
  listingId: z.uuid().optional(),
  organizationId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  ids,
  limit: z.coerce.number().int().min(1).max(200).default(20),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type ApplicationsQuery = z.infer<typeof applicationsQuery>;

function applicationsWhere(q: ApplicationsQuery) {
  const sel = parseIds(q.ids);
  return and(
    sel ? inArray(jobApplications.id, sel) : undefined,
    q.status ? sql`${jobApplications.status}::text = ${q.status}` : undefined,
    q.listingId ? eq(jobApplications.listingId, q.listingId) : undefined,
    q.organizationId ? eq(listings.organizationId, q.organizationId) : undefined,
    q.q ? or(ilike(listings.title, like(q.q)), ilike(users.lastName, like(q.q)), ilike(users.email, like(q.q)), ilike(organizations.name, like(q.q))) : undefined,
  );
}

/** Vue d'ensemble de l'équipe : jamais la lettre, le CV ni la note du recruteur (minimisation). */
const applicationSelect = {
  id: jobApplications.id,
  status: jobApplications.status,
  createdAt: jobApplications.createdAt,
  statusChangedAt: jobApplications.statusChangedAt,
  listingId: listings.id,
  listingTitle: listings.title,
  listingSlug: listings.slug,
  transaction: listings.transaction,
  city: listings.city,
  organizationName: organizations.name,
  candidateName: sql<string>`${users.firstName} || ' ' || ${users.lastName}`,
  candidateEmail: users.email,
};

function applicationsBase(db: Db) {
  return db
    .select(applicationSelect)
    .from(jobApplications)
    .innerJoin(listings, eq(listings.id, jobApplications.listingId))
    .leftJoin(organizations, eq(organizations.id, listings.organizationId))
    .innerJoin(users, eq(users.id, jobApplications.candidateId));
}

export async function listApplications(db: Db, q: ApplicationsQuery) {
  const where = applicationsWhere(q);
  const [items, [total]] = await Promise.all([
    applicationsBase(db).where(where).orderBy(desc(jobApplications.createdAt)).limit(q.limit).offset(q.offset),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(jobApplications)
      .innerJoin(listings, eq(listings.id, jobApplications.listingId))
      .leftJoin(organizations, eq(organizations.id, listings.organizationId))
      .innerJoin(users, eq(users.id, jobApplications.candidateId))
      .where(where),
  ]);
  return { items, total: total?.n ?? 0 };
}

export async function applicationsCsv(db: Db, q: ApplicationsQuery) {
  const rows = await applicationsBase(db).where(applicationsWhere(q)).orderBy(desc(jobApplications.createdAt)).limit(MAX_EXPORT);
  return toCsv(
    ['Identifiant', 'Offre', 'Contrat', 'Ville', 'Structure', 'Candidat', 'Email du candidat', 'Statut', 'Envoyée le', 'Statut changé le'],
    rows.map((r) => [r.id, r.listingTitle, r.transaction, r.city, r.organizationName, r.candidateName, r.candidateEmail, r.status, r.createdAt, r.statusChangedAt]),
  );
}

// ======================================================================= Paiements

export const paymentsExportQuery = z.object({
  status: z.enum(['created', 'paid', 'failed', 'expired', 'cancelled', 'refunded']).optional(),
  payableType: z.enum(['supply_order', 'credit_pack', 'promotion', 'academy_registration']).optional(),
  q: z.string().trim().min(2).max(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  ids,
});

export async function paymentsCsv(db: Db, q: z.infer<typeof paymentsExportQuery>) {
  const sel = parseIds(q.ids);
  const rows = await db
    .select()
    .from(payments)
    .where(
      and(
        sel ? inArray(payments.id, sel) : undefined,
        q.status ? eq(payments.status, q.status) : undefined,
        q.payableType ? eq(payments.payableType, q.payableType) : undefined,
        q.q ? or(ilike(payments.reference, like(q.q)), ilike(payments.payerEmail, like(q.q))) : undefined,
        q.from ? gte(payments.createdAt, q.from) : undefined,
        q.to ? lte(payments.createdAt, q.to) : undefined,
      ),
    )
    .orderBy(desc(payments.createdAt))
    .limit(MAX_EXPORT);
  return toCsv(
    ['Référence', 'Créé le', 'Objet', 'Identifiant de l’objet', 'Payeur', 'Montant (MAD)', 'Devise', 'Statut', 'Payé le', 'Remboursé le', 'Note de remboursement', 'Motif d’échec'],
    rows.map((p) => [p.reference, p.createdAt, p.payableType, p.payableId, p.payerEmail, cents(p.amountCents), p.currency, p.status, p.paidAt, p.refundedAt, p.refundNote, p.failureReason]),
  );
}

// ======================================================================= Journal d'audit global (rôles de modération)

export const journalQuery = z.object({
  action: z.string().trim().regex(/^[a-z_.]{2,80}$/).optional(),
  targetType: z.string().trim().regex(/^[a-z_]{2,40}$/).optional(),
  targetId: z.uuid().optional(),
  actorId: z.uuid().optional(),
  byStaff: z.enum(['true']).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

/** Actions réservées au super admin (sécurité des comptes, droits de l'équipe, paiements) : jamais dans le journal filtré. */
const RESTRICTED_PREFIXES = ['auth.', 'mfa.', 'staff.', 'role.', 'session.', 'payment.', 'payments.', 'settings.', 'secret'];
/** Clés retirées des détails (données personnelles ou techniques sensibles), à toute profondeur. */
const SENSITIVE_KEY = /(email|phone|telephone|password|hash|totp|secret|token|code|ip$|^ip|address|adresse|professionalnumber|cin|iban|rib|card|cv|coverletter|note|message|birth)/i;

export function sanitizeMeta(v: unknown, depth = 0): unknown {
  if (depth > 4) return '…';
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => sanitizeMeta(x, depth + 1));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = SENSITIVE_KEY.test(k) ? '[masqué]' : sanitizeMeta(x, depth + 1);
    return out;
  }
  if (typeof v === 'string') return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  return v;
}

/**
 * admin-16 : libellé lisible de la cible quand l'identifiant est technique (clé du dictionnaire « erreur.18850f7dca ») :
 * texte par défaut du message d'erreur, sinon libellé de la clé. Null pour les autres cibles (identifiant affiché).
 */
export function targetLabel(type: string | null, id: string | null): string | null {
  if (type !== 'content' || !id) return null;
  const def = CONTENT_INDEX.get(id);
  if (!def) return null;
  if (def.group === 'errors' && def.kind === 'text') return `« ${def.default.length > 120 ? `${def.default.slice(0, 120)}…` : def.default} »`;
  return def.label;
}

export async function journal(db: Db, q: z.infer<typeof journalQuery>) {
  if (q.action && RESTRICTED_PREFIXES.some((p) => q.action!.startsWith(p))) throw AppError.forbidden('Ces actions sont visibles par le super admin seulement.');
  const restricted = or(...RESTRICTED_PREFIXES.map((p) => ilike(auditLogs.action, `${likeEscape(p)}%`)))!;
  const where = and(
    not(restricted),
    q.action ? ilike(auditLogs.action, `${likeEscape(q.action)}%`) : undefined,
    q.targetType ? eq(auditLogs.targetType, q.targetType) : undefined,
    q.targetId ? eq(auditLogs.targetId, q.targetId) : undefined,
    q.actorId ? eq(auditLogs.actorId, q.actorId) : undefined,
    q.byStaff ? sql`(${auditLogs.meta}->>'byStaff')::boolean is true` : undefined,
    q.from ? gte(auditLogs.createdAt, q.from) : undefined,
    q.to ? lte(auditLogs.createdAt, q.to) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        targetType: auditLogs.targetType,
        targetId: auditLogs.targetId,
        meta: auditLogs.meta,
        createdAt: auditLogs.createdAt,
        actorId: auditLogs.actorId,
        actorName: sql<string | null>`(select u.first_name || ' ' || u.last_name from users u where u.id = "audit_logs"."actor_id")`,
        actorIsStaff: sql<boolean>`coalesce((select u.kind = 'staff' from users u where u.id = "audit_logs"."actor_id"), false)`,
      })
      .from(auditLogs)
      .where(where)
      .orderBy(desc(auditLogs.createdAt))
      .limit(q.limit)
      .offset(q.offset),
    db.select({ n: sql<number>`count(*)::int` }).from(auditLogs).where(where),
  ]);
  // Pas d'adresse IP ; nom de l'auteur seulement s'il est de l'équipe (un client est désigné par « Client »)
  return {
    items: rows.map(({ actorIsStaff, actorName, meta, ...r }) => ({ ...r, targetLabel: targetLabel(r.targetType, r.targetId), actorName: r.actorId ? (actorIsStaff ? actorName : 'Client') : 'Système', meta: sanitizeMeta(meta) })),
    total: total?.n ?? 0,
  };
}
