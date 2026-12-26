/**
 * Règles « valeur business » et « engagement » (#55) : chaque règle trouve ses sujets, envoie via le moteur
 * (garde-fous, unicité) puis vérifie les conversions des relances passées.
 */
import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, lt, lte, notExists, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import {
  automationSends,
  candidateProfiles,
  cvUnlocks,
  jobApplications,
  leadEvents,
  leadRoutingRules,
  leads,
  leadStages,
  listingPromotions,
  listings,
  payments,
  projectForwards,
  projectQuotes,
  projectRequests,
  promotionOrders,
  supplyCartItems,
  supplyCarts,
  supplyOrders,
  supplyQuotes,
  supplyReviews,
  supplyVariants,
  tagLinks,
  users,
} from '../../db/schema.js';
import { escape } from '../../shared/email/templates.js';
import { RUBRIC_LABELS } from '../leads/leads.schema.js';
import { autoAssignLead } from '../leads/leads.service.js';
import { PROFESSIONS } from '../career/career.schema.js';
import { ownerPromotePath } from '../listings/listings.service.js';
import { termLabel } from '../taxonomy/taxonomy.cache.js';
import { RULES_BY_KEY, WELCOME_TIPS_DEFAULT } from './automations.catalog.js';
import { alreadyHandled, dispatch, getAutomationSetting, recordAction, type ConversionCheck, type RunContext, type Target } from './automations.engine.js';

const H = 3600_000;
const D = 24 * H;
const frDate = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Africa/Casablanca' }).format(d);
const mad = (cents: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(cents / 100).replace(/\u202f|\u00a0/g, ' ')} MAD`;
const num = (v: unknown) => Number(v);
const RUBRIC = RUBRIC_LABELS as Record<string, string>;

export type RuleResult = { candidates: number; sent: number; skipped: number; converted: number };
export type RuleRunner = { run: (db: Db, ctx: RunContext) => Promise<RuleResult>; converted?: ConversionCheck };

/** Envoie une liste de sujets et compte les issues. */
async function sendAll(db: Db, key: string, targets: Target[], ctx: RunContext) {
  const done = await alreadyHandled(db, key, targets.map((t) => t.subjectKey));
  let sent = 0;
  let skipped = 0;
  for (const t of targets) {
    if (done.has(t.subjectKey)) continue;
    const r = await dispatch(db, key, t, ctx);
    if (r === 'sent') sent++;
    else if (r !== 'duplicate') skipped++;
  }
  return { candidates: targets.length, sent, skipped };
}

/** Sujets lus à la fois, et nouveaux envois au plus par passage. */
const LOT = 500;

/**
 * Parcourt tous les sujets, page par page (`page` : ordre stable), jusqu'à LOT nouveaux envois. Une limite posée avant d'écarter
 * les sujets déjà traités laisserait les plus anciens cacher les suivants (A06-15).
 */
async function sendPaged<R>(db: Db, key: string, page: (offset: number) => PromiseLike<R[]>, toTargets: (rows: R[]) => Target[] | Promise<Target[]>, ctx: RunContext) {
  const total = { candidates: 0, sent: 0, skipped: 0 };
  for (let offset = 0; total.sent + total.skipped < LOT; offset += LOT) {
    const rows = await page(offset);
    const r = await sendAll(db, key, await toTargets(rows), ctx);
    total.candidates += r.candidates;
    total.sent += r.sent;
    total.skipped += r.skipped;
    if (rows.length < LOT) break;
  }
  return total;
}

// ------------------------------------------------------------------ Leads

const leadUnhandled: RuleRunner = {
  async run(db, ctx) {
    const hours = num(ctx.cfg.params.hours);
    const rows = await db
      .select({ id: leads.id, reference: leads.reference, rubric: leads.rubric, assigneeEmail: users.email, assigneeFirstName: users.firstName })
      .from(leads)
      .leftJoin(users, and(eq(users.id, leads.assigneeId), eq(users.status, 'active')))
      .where(
        and(
          isNull(leads.firstContactAt),
          isNull(leads.closedAt),
          lt(leads.createdAt, new Date(ctx.now.getTime() - hours * H)),
          gt(leads.createdAt, new Date(ctx.now.getTime() - 30 * D)),
          // Déjà relancées : écartées avant la limite, sinon elles cacheraient les suivantes (A06-15)
          notExists(db.select({ x: sql`1` }).from(automationSends).where(and(eq(automationSends.ruleKey, 'lead_unhandled'), eq(automationSends.subjectKey, sql`'lead:' || ${leads.id}`)))),
        ),
      )
      .orderBy(asc(leads.createdAt), asc(leads.id))
      .limit(500);
    const targets: Target[] = rows.map((l) => ({
      subjectKey: `lead:${l.id}`,
      vars: { reference: l.reference, rubric: RUBRIC[l.rubric] ?? l.rubric, hours: String(hours), ...(l.assigneeFirstName ? { firstName: l.assigneeFirstName } : {}) },
      path: `/crm/leads/${l.id}`,
      ...(l.assigneeEmail ? { teamRecipients: [l.assigneeEmail] } : {}),
      meta: { leadId: l.id },
    }));
    return { ...(await sendAll(db, 'lead_unhandled', targets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    const [l] = await db.select({ c: leads.firstContactAt }).from(leads).where(eq(leads.id, String(s.meta.leadId)));
    return Boolean(l?.c);
  },
};

const leadRouting: RuleRunner = {
  async run(db, ctx) {
    const grace = num(ctx.cfg.params.graceMinutes);
    const rows = await db
      .select({ id: leads.id })
      .from(leads)
      .where(
        and(
          isNull(leads.assigneeId),
          isNull(leads.closedAt),
          lt(leads.createdAt, new Date(ctx.now.getTime() - grace * 60_000)),
          gt(leads.createdAt, new Date(ctx.now.getTime() - num(ctx.cfg.params.maxAgeDays) * D)),
          // Sans règle pour la rubrique et la ville, rien à attribuer : ces demandes ne prennent pas la place des autres (A06-15)
          exists(
            db
              .select({ x: sql`1` })
              .from(leadRoutingRules)
              .where(and(eq(leadRoutingRules.rubric, leads.rubric), eq(leadRoutingRules.active, true), or(isNull(leadRoutingRules.city), sql`lower(${leadRoutingRules.city}) = lower(${leads.city})`))),
          ),
        ),
      )
      .orderBy(asc(leads.createdAt), asc(leads.id))
      .limit(5000);
    let sent = 0;
    for (const r of rows) {
      const assignee = await autoAssignLead(db, r.id);
      if (assignee && (await recordAction(db, RULES_BY_KEY.lead_routing!, { subjectKey: `lead:${r.id}`, meta: { leadId: r.id, assigneeId: assignee } }))) sent++;
    }
    return { candidates: rows.length, sent, skipped: rows.length - sent, converted: 0 };
  },
  converted: leadUnhandled.converted!,
};

const quoteFollowupCrm: RuleRunner = {
  async run(db, ctx) {
    const days = num(ctx.cfg.params.days);
    const keys = (ctx.cfg.params.stageKeys as string[]).length ? (ctx.cfg.params.stageKeys as string[]) : ['offer'];
    const since = new Date(ctx.now.getTime() - days * D);
    // Dernier changement d'étape (ou création) plus ancien que le délai
    const lastMove = sql<Date>`coalesce((select max(${leadEvents.createdAt}) from ${leadEvents} where ${leadEvents.leadId} = ${leads.id} and ${leadEvents.type} = 'stage_changed'), ${leads.createdAt})`;
    const page = (offset: number) =>
      db
      .select({ id: leads.id, reference: leads.reference, rubric: leads.rubric, stage: leadStages.label, stageId: leads.stageId, moved: lastMove, email: users.email, firstName: users.firstName })
      .from(leads)
      .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
      .leftJoin(users, eq(users.id, leads.assigneeId))
      .where(and(inArray(leadStages.key, keys), isNull(leads.closedAt), sql`${lastMove} < ${since}`))
      .orderBy(asc(leads.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = (rows: Awaited<ReturnType<typeof page>>): Target[] =>
      rows.map((l) => ({
      subjectKey: `lead:${l.id}:${l.stageId}:${new Date(l.moved).toISOString().slice(0, 10)}`,
      vars: { reference: l.reference, rubric: RUBRIC[l.rubric] ?? l.rubric, stage: l.stage, days: String(days), ...(l.firstName ? { firstName: l.firstName } : {}) },
      path: `/crm/leads/${l.id}`,
      ...(l.email ? { teamRecipients: [l.email] } : {}),
      meta: { leadId: l.id, stageId: l.stageId },
    }));
    return { ...(await sendPaged(db, 'quote_followup_crm', page, toTargets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    const [l] = await db.select({ stageId: leads.stageId }).from(leads).where(eq(leads.id, String(s.meta.leadId)));
    return Boolean(l && l.stageId !== s.meta.stageId);
  },
};

// ------------------------------------------------------------------ Devis

const quoteFollowupSupply: RuleRunner = {
  async run(db, ctx) {
    const days = num(ctx.cfg.params.days);
    const page = (offset: number) =>
      db
      .select({ q: supplyQuotes, email: users.email, firstName: users.firstName })
      .from(supplyQuotes)
      .innerJoin(users, eq(users.id, supplyQuotes.userId))
      .where(
        and(
          lt(supplyQuotes.createdAt, new Date(ctx.now.getTime() - days * D)),
          gt(supplyQuotes.createdAt, new Date(ctx.now.getTime() - (days + 14) * D)),
          gt(supplyQuotes.validUntil, ctx.now),
          eq(users.status, 'active'),
          notExists(db.select({ x: sql`1` }).from(supplyOrders).where(and(eq(supplyOrders.userId, supplyQuotes.userId), gt(supplyOrders.createdAt, supplyQuotes.createdAt)))),
        ),
      )
      .orderBy(asc(supplyQuotes.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = (rows: Awaited<ReturnType<typeof page>>): Target[] =>
      rows.map((r) => ({
      subjectKey: `devis:${r.q.id}`,
      userId: r.q.userId,
      email: r.email,
      vars: { firstName: r.firstName, number: r.q.number, total: mad(r.q.subtotalCents), validUntil: frDate(r.q.validUntil) },
      path: '/espace/commandes',
      meta: { quoteId: r.q.id },
    }));
    return { ...(await sendPaged(db, 'quote_followup_supply', page, toTargets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    if (!s.userId) return false;
    const [o] = await db.select({ id: supplyOrders.id }).from(supplyOrders).where(and(eq(supplyOrders.userId, s.userId), gt(supplyOrders.createdAt, s.createdAt))).limit(1);
    return Boolean(o);
  },
};

const quoteFollowupProject: RuleRunner = {
  async run(db, ctx) {
    const days = num(ctx.cfg.params.days);
    const lastQuote = sql<Date>`max(${projectQuotes.createdAt})`;
    const page = (offset: number) =>
      db
      .select({ id: projectRequests.id, rubric: projectRequests.rubric, userId: leads.requesterId, email: users.email, firstName: users.firstName, n: sql<number>`count(${projectQuotes.id})::int`, last: lastQuote })
      .from(projectRequests)
      .innerJoin(leads, eq(leads.id, projectRequests.leadId))
      .innerJoin(users, eq(users.id, leads.requesterId))
      .innerJoin(projectForwards, eq(projectForwards.requestId, projectRequests.id))
      .innerJoin(projectQuotes, eq(projectQuotes.forwardId, projectForwards.id))
      .where(and(eq(projectRequests.status, 'quoted'), eq(users.status, 'active')))
      .groupBy(projectRequests.id, projectRequests.rubric, leads.requesterId, users.email, users.firstName)
      .having(and(sql`${lastQuote} < ${new Date(ctx.now.getTime() - days * D)}`, sql`${lastQuote} > ${new Date(ctx.now.getTime() - (days + 30) * D)}`))
      .orderBy(asc(projectRequests.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = (rows: Awaited<ReturnType<typeof page>>): Target[] =>
      rows.map((r) => ({
      subjectKey: `projet:${r.id}:${r.n}`,
      userId: r.userId,
      email: r.email,
      vars: { firstName: r.firstName, rubric: r.rubric === 'design' ? 'Conception' : 'Travaux', count: String(r.n) },
      path: `/espace/projets/demandes/${r.id}`,
      meta: { requestId: r.id },
    }));
    return { ...(await sendPaged(db, 'quote_followup_project', page, toTargets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    const [p] = await db.select({ status: projectRequests.status }).from(projectRequests).where(eq(projectRequests.id, String(s.meta.requestId)));
    return Boolean(p && p.status !== 'quoted');
  },
};

// ------------------------------------------------------------------ Panier et paiements

const cartAbandoned: RuleRunner = {
  async run(db, ctx) {
    const hours = num(ctx.cfg.params.hours);
    const last = sql<Date>`max(${supplyCartItems.addedAt})`;
    const page = (offset: number) =>
      db
      .select({ cartId: supplyCarts.id, userId: supplyCarts.userId, email: users.email, firstName: users.firstName, n: sql<number>`sum(${supplyCartItems.qty})::int`, total: sql<number>`sum(${supplyCartItems.qty} * ${supplyVariants.priceCents})::int`, last })
      .from(supplyCarts)
      .innerJoin(users, eq(users.id, supplyCarts.userId))
      .innerJoin(supplyCartItems, eq(supplyCartItems.cartId, supplyCarts.id))
      .innerJoin(supplyVariants, eq(supplyVariants.id, supplyCartItems.variantId))
      .where(and(isNotNull(supplyCarts.userId), eq(users.status, 'active')))
      .groupBy(supplyCarts.id, supplyCarts.userId, users.email, users.firstName)
      .having(and(sql`${last} < ${new Date(ctx.now.getTime() - hours * H)}`, sql`${last} > ${new Date(ctx.now.getTime() - num(ctx.cfg.params.maxAgeDays) * D)}`))
      .orderBy(asc(supplyCarts.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = async (rows: Awaited<ReturnType<typeof page>>) => {
    const targets: Target[] = [];
    for (const r of rows) {
      const lastAt = new Date(r.last);
      const [ordered] = await db.select({ id: supplyOrders.id }).from(supplyOrders).where(and(eq(supplyOrders.userId, r.userId!), gt(supplyOrders.createdAt, lastAt))).limit(1);
      if (ordered) continue;
      targets.push({ subjectKey: `panier:${r.cartId}:${lastAt.toISOString().slice(0, 13)}`, userId: r.userId, email: r.email, vars: { firstName: r.firstName, count: String(r.n), total: mad(r.total) }, path: '/supply/panier', meta: { cartId: r.cartId } });
    }
    return targets;
    };
    return { ...(await sendPaged(db, 'cart_abandoned', page, toTargets, ctx)), converted: 0 };
  },
  converted: quoteFollowupSupply.converted!,
};

const PAYABLE_LABEL: Record<string, string> = { supply_order: 'votre commande', credit_pack: 'votre pack de crédits', promotion: 'votre mise en avant', academy_registration: 'votre inscription à une formation' };

const paymentFailed: RuleRunner = {
  async run(db, ctx) {
    const delay = num(ctx.cfg.params.delayMinutes);
    const page = (offset: number) =>
      db
      .select({ p: payments, firstName: users.firstName })
      .from(payments)
      .leftJoin(users, eq(users.id, payments.userId))
      .where(
        and(
          inArray(payments.status, ['failed', 'expired', 'cancelled']),
          lt(payments.updatedAt, new Date(ctx.now.getTime() - delay * 60_000)),
          gt(payments.createdAt, new Date(ctx.now.getTime() - num(ctx.cfg.params.maxAgeHours) * H)),
          // Pas de paiement réussi ou en cours pour le même objet depuis
          notExists(
            db
              .select({ x: sql`1` })
              .from(sql`payments p2`)
              .where(sql`p2.payable_type = ${payments.payableType} and p2.payable_id = ${payments.payableId} and (p2.status = 'paid' or (p2.status = 'created' and p2.created_at > ${payments.createdAt}))`),
          ),
        ),
      )
      .orderBy(desc(payments.createdAt), asc(payments.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = async (rows: Awaited<ReturnType<typeof page>>) => {
    const targets: Target[] = [];
    for (const r of rows) {
      const p = r.p;
      let path = '/espace';
      if (p.payableType === 'supply_order') {
        const [o] = await db.select({ code: supplyOrders.code, status: supplyOrders.status }).from(supplyOrders).where(eq(supplyOrders.id, p.payableId));
        if (!o || o.status === 'cancelled') continue;
        path = `/supply/commande/${o.code}`;
      } else if (p.payableType === 'credit_pack') path = '/espace/credits';
      else if (p.payableType === 'academy_registration') path = '/espace/academy';
      else if (p.payableType === 'promotion') {
        const [po] = await db
          .select({ status: promotionOrders.status, listingId: promotionOrders.listingId, rubric: listings.rubric })
          .from(promotionOrders)
          .innerJoin(listings, eq(listings.id, promotionOrders.listingId))
          .where(eq(promotionOrders.id, p.payableId));
        // Commande annulée ou annonce supprimée (#56) : plus rien à payer
        if (!po || po.status === 'cancelled') continue;
        path = ownerPromotePath({ id: po.listingId, rubric: po.rubric });
      }
      targets.push({
        // Un seul rappel par objet payable, même après plusieurs échecs
        subjectKey: `paiement:${p.payableType}:${p.payableId}`,
        userId: p.userId,
        email: p.payerEmail,
        vars: { firstName: r.firstName ?? '', amount: mad(p.amountCents), object: PAYABLE_LABEL[p.payableType] ?? 'votre achat' },
        path,
        meta: { payableType: p.payableType, payableId: p.payableId },
      });
    }
    return targets;
    };
    return { ...(await sendPaged(db, 'payment_failed', page, toTargets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    const [p] = await db
      .select({ id: payments.id })
      .from(payments)
      .where(and(sql`${payments.payableType}::text = ${String(s.meta.payableType)}`, eq(payments.payableId, String(s.meta.payableId)), eq(payments.status, 'paid'), gt(payments.paidAt, s.createdAt)))
      .limit(1);
    return Boolean(p);
  },
};

// ------------------------------------------------------------------ Annonces et mises en avant

/** Rubriques dont l'annonceur renouvelle lui-même depuis « Mes annonces ». */
const listingExpiring: RuleRunner = {
  async run(db, ctx) {
    const soon = new Date(ctx.now.getTime() + num(ctx.cfg.params.daysBefore) * D);
    const rows = await db
      .select({ l: listings, email: users.email, firstName: users.firstName })
      .from(listings)
      .innerJoin(users, eq(users.id, listings.ownerId))
      .where(and(eq(listings.status, 'published'), lt(listings.expiresAt, soon), gt(listings.expiresAt, ctx.now), isNull(listings.expiryReminderAt)))
      .limit(500);
    const targets: Target[] = rows.map((r) => ({
      subjectKey: `annonce:${r.l.id}:${r.l.expiresAt!.toISOString().slice(0, 10)}`,
      userId: r.l.ownerId,
      email: r.email,
      vars: { firstName: r.firstName, title: r.l.title, expiresOn: frDate(r.l.expiresAt!) },
      path: `/espace/annonces?renouveler=${r.l.id}`,
      meta: { listingId: r.l.id, expiresAt: r.l.expiresAt!.toISOString() },
    }));
    const res = await sendAll(db, 'listing_expiring', targets, ctx);
    // Marqueur historique de l'annonce (un seul rappel par période de publication)
    if (rows.length) await db.update(listings).set({ expiryReminderAt: ctx.now }).where(inArray(listings.id, rows.map((r) => r.l.id)));
    return { ...res, converted: 0 };
  },
  converted: async (db, s) => {
    const [l] = await db.select({ e: listings.expiresAt }).from(listings).where(eq(listings.id, String(s.meta.listingId)));
    return Boolean(l?.e && l.e.getTime() > new Date(String(s.meta.expiresAt)).getTime() + D);
  },
};

const promotionEnding: RuleRunner = {
  async run(db, ctx) {
    const soon = new Date(ctx.now.getTime() + num(ctx.cfg.params.daysBefore) * D);
    const page = (offset: number) =>
      db
      .select({ p: listingPromotions, title: listings.title, rubric: listings.rubric, ownerId: listings.ownerId, email: users.email, firstName: users.firstName })
      .from(listingPromotions)
      .innerJoin(listings, eq(listings.id, listingPromotions.listingId))
      .innerJoin(users, eq(users.id, listings.ownerId))
      .where(and(eq(listingPromotions.status, 'active'), eq(listingPromotions.kind, 'sponsored'), lt(listingPromotions.endsAt, soon), gt(listingPromotions.endsAt, ctx.now)))
      .orderBy(asc(listingPromotions.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = (rows: Awaited<ReturnType<typeof page>>): Target[] =>
      rows.map((r) => ({
      subjectKey: `promotion:${r.p.id}`,
      userId: r.ownerId,
      email: r.email,
      vars: { firstName: r.firstName, title: r.title, endsOn: frDate(r.p.endsAt) },
      // Liste de l'espace où l'annonce se trouve, avec le choix de formule « À la une » déjà ouvert
      path: ownerPromotePath({ id: r.p.listingId, rubric: r.rubric }),
      meta: { listingId: r.p.listingId },
    }));
    return { ...(await sendPaged(db, 'promotion_ending', page, toTargets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    const [o] = await db
      .select({ id: promotionOrders.id })
      .from(promotionOrders)
      .where(and(eq(promotionOrders.listingId, String(s.meta.listingId)), eq(promotionOrders.status, 'paid'), gt(promotionOrders.updatedAt, s.createdAt)))
      .limit(1);
    return Boolean(o);
  },
};

// ------------------------------------------------------------------ Recrutement

const candidateDigest: RuleRunner = {
  async run(db, ctx) {
    const since = new Date(ctx.now.getTime() - D);
    const minTags = num(ctx.cfg.params.minCommonTags);
    const maxItems = num(ctx.cfg.params.maxItems);
    // Offres publiées × profils CVthèque récents partageant au moins N tags
    const matches = await db.execute<{ owner_id: string; job_title: string; candidate_id: string; profession: string; city: string; years: number; common: number }>(sql`
      select l.owner_id, l.title as job_title, cp.user_id as candidate_id, cp.profession, cp.city, cp.years_experience as years, count(*)::int as common
      from ${listings} l
      join ${tagLinks} tl on tl.listing_id = l.id
      join ${tagLinks} tc on tc.tag_id = tl.tag_id and tc.candidate_id is not null
      join ${candidateProfiles} cp on cp.user_id = tc.candidate_id
      where l.rubric = 'career' and l.status = 'published' and cp.visibility = 'searchable'
        and greatest(cp.created_at, cp.updated_at) >= ${since} and cp.user_id <> l.owner_id
      group by l.owner_id, l.title, cp.user_id, cp.profession, cp.city, cp.years_experience
      having count(*) >= ${minTags}
      order by count(*) desc`);
    const byOwner = new Map<string, Map<string, { profession: string; city: string; years: number; job: string }>>();
    for (const m of matches.rows) {
      const list = byOwner.get(m.owner_id) ?? new Map();
      if (!list.has(m.candidate_id)) list.set(m.candidate_id, { profession: m.profession, city: m.city, years: m.years, job: m.job_title });
      byOwner.set(m.owner_id, list);
    }
    const owners = byOwner.size ? await db.select({ id: users.id, email: users.email, firstName: users.firstName, status: users.status }).from(users).where(inArray(users.id, [...byOwner.keys()])) : [];
    const day = ctx.now.toISOString().slice(0, 10);
    const targets: Target[] = owners
      .filter((o) => o.status === 'active')
      .map((o) => {
        const items = [...byOwner.get(o.id)!.entries()];
        const li = items
          .slice(0, maxItems)
          .map(([, c]) => `<li>${escape(termLabel('career.profession', c.profession, PROFESSIONS))} — ${escape(c.city)}, ${c.years} an(s) d’expérience (pour « ${escape(c.job)} »)</li>`)
          .join('');
        return {
          subjectKey: `digest:${o.id}:${day}`,
          userId: o.id,
          email: o.email,
          vars: { firstName: o.firstName, count: String(items.length), listeHtml: `<ul>${li}</ul>` },
          path: '/espace/career/cvtheque',
          meta: { candidateIds: items.map(([id]) => id) },
        };
      });
    return { ...(await sendAll(db, 'candidate_digest', targets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    const ids = (s.meta.candidateIds as string[] | undefined) ?? [];
    if (!s.userId || ids.length === 0) return false;
    const [u] = await db.select({ id: cvUnlocks.id }).from(cvUnlocks).where(and(eq(cvUnlocks.recruiterId, s.userId), inArray(cvUnlocks.candidateId, ids), gt(cvUnlocks.createdAt, s.createdAt))).limit(1);
    return Boolean(u);
  },
};

// ------------------------------------------------------------------ Engagement

const RUBRIC_PATH: Record<string, string> = { immo: '/immo/publier', transfer: '/transfer/publier', equip: '/equip/publier', career: '/espace/career/offres' };

const draftAbandoned: RuleRunner = {
  async run(db, ctx) {
    const page = (offset: number) =>
      db
      .select({ l: listings, email: users.email, firstName: users.firstName })
      .from(listings)
      .innerJoin(users, eq(users.id, listings.ownerId))
      .where(and(eq(listings.status, 'draft'), lt(listings.updatedAt, new Date(ctx.now.getTime() - num(ctx.cfg.params.hours) * H)), gt(listings.updatedAt, new Date(ctx.now.getTime() - num(ctx.cfg.params.maxAgeDays) * D)), eq(users.status, 'active')))
      .orderBy(asc(listings.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = (rows: Awaited<ReturnType<typeof page>>): Target[] =>
      rows.map((r) => ({
      subjectKey: `brouillon:${r.l.id}`,
      userId: r.l.ownerId,
      email: r.email,
      vars: { firstName: r.firstName, title: r.l.title },
      // Cession : pas de formulaire public de publication, le brouillon se termine dans l'espace (/espace/cessions/:id)
      path: r.l.rubric === 'transfer' ? `/espace/cessions/${r.l.id}` : RUBRIC_PATH[r.l.rubric] ? (r.l.rubric === 'career' ? RUBRIC_PATH.career! : `${RUBRIC_PATH[r.l.rubric]}?annonce=${r.l.slug}`) : '/espace/annonces',
      meta: { listingId: r.l.id },
    }));
    return { ...(await sendPaged(db, 'draft_abandoned', page, toTargets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    const [l] = await db.select({ status: listings.status }).from(listings).where(eq(listings.id, String(s.meta.listingId)));
    return Boolean(l && l.status !== 'draft');
  },
};

function missingOf(p: typeof candidateProfiles.$inferSelect | undefined) {
  if (!p) return ['votre profil candidat'];
  const m: string[] = [];
  if (!p.cvDocumentId) m.push('votre CV');
  if (!p.skills.length) m.push('vos compétences');
  if (!p.summary) m.push('un résumé');
  if (!p.experiences.length && !p.isStudent) m.push('vos expériences');
  return m;
}

const profileIncomplete: RuleRunner = {
  async run(db, ctx) {
    const days = num(ctx.cfg.params.days);
    const page = (offset: number) =>
      db
      .select({ u: users, p: candidateProfiles })
      .from(users)
      .leftJoin(candidateProfiles, eq(candidateProfiles.userId, users.id))
      .where(and(inArray(users.accountType, ['candidate', 'student']), eq(users.status, 'active'), lt(users.createdAt, new Date(ctx.now.getTime() - days * D)), gt(users.createdAt, new Date(ctx.now.getTime() - (days + 30) * D))))
      .orderBy(asc(users.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = async (rows: Awaited<ReturnType<typeof page>>) => {
    const targets: Target[] = [];
    for (const r of rows) {
      const missing = missingOf(r.p ?? undefined);
      if (missing.length === 0) continue;
      const percent = r.p ? Math.round(((4 - Math.min(missing.length, 4)) / 4) * 100) : 0;
      targets.push({ subjectKey: `profil:${r.u.id}`, userId: r.u.id, email: r.u.email, vars: { firstName: r.u.firstName, percent: String(percent), missing: missing.join(', ') }, path: '/espace/career/profil' });
    }
    return targets;
    };
    return { ...(await sendPaged(db, 'profile_incomplete', page, toTargets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    const [p] = await db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, s.userId ?? '00000000-0000-0000-0000-000000000000'));
    return missingOf(p).length === 0;
  },
};

/** Une action concrète depuis le message : annonce, demande, candidature ou commande. */
const actedSince: ConversionCheck = async (db, s) => {
  if (!s.userId) return false;
  const uid = s.userId;
  const checks = await Promise.all([
    db.select({ x: listings.id }).from(listings).where(and(eq(listings.ownerId, uid), gt(listings.createdAt, s.createdAt))).limit(1),
    db.select({ x: leads.id }).from(leads).where(and(eq(leads.requesterId, uid), gt(leads.createdAt, s.createdAt))).limit(1),
    db.select({ x: jobApplications.id }).from(jobApplications).where(and(eq(jobApplications.candidateId, uid), gt(jobApplications.createdAt, s.createdAt))).limit(1),
    db.select({ x: supplyOrders.id }).from(supplyOrders).where(and(eq(supplyOrders.userId, uid), gt(supplyOrders.createdAt, s.createdAt))).limit(1),
  ]);
  return checks.some((c) => c.length > 0);
};

function welcome(key: 'welcome_d3' | 'welcome_d7', step: 'd3' | 'd7'): RuleRunner {
  return {
    async run(db, ctx) {
      const days = num(ctx.cfg.params.days);
      const tips = await getAutomationSetting<typeof WELCOME_TIPS_DEFAULT>(db, 'welcomeTips');
      const page = (offset: number) =>
      db
        .select({ id: users.id, email: users.email, firstName: users.firstName, accountType: users.accountType })
        .from(users)
        .where(and(eq(users.kind, 'customer'), eq(users.status, 'active'), lte(users.createdAt, new Date(ctx.now.getTime() - days * D)), gt(users.createdAt, new Date(ctx.now.getTime() - (days + 3) * D))))
        .orderBy(asc(users.id))
      .limit(LOT)
      .offset(offset);
      const toTargets = (rows: Awaited<ReturnType<typeof page>>): Target[] =>
      rows.map((u) => {
        const tip = tips[u.accountType] ?? tips.default ?? WELCOME_TIPS_DEFAULT.default!;
        return { subjectKey: `accueil:${u.id}`, userId: u.id, email: u.email, vars: { firstName: u.firstName, profil: tip.profil, conseil: tip[step] }, path: tip.link };
      });
      return { ...(await sendPaged(db, key, page, toTargets, ctx)), converted: 0 };
    },
    converted: actedSince,
  };
}

const reviewRequest: RuleRunner = {
  async run(db, ctx) {
    const days = num(ctx.cfg.params.days);
    const page = (offset: number) =>
      db
      .select({ o: supplyOrders, firstName: users.firstName })
      .from(supplyOrders)
      .innerJoin(users, eq(users.id, supplyOrders.userId))
      .where(
        and(
          eq(supplyOrders.status, 'delivered'),
          lt(supplyOrders.updatedAt, new Date(ctx.now.getTime() - days * D)),
          gt(supplyOrders.updatedAt, new Date(ctx.now.getTime() - (days + 30) * D)),
          eq(users.status, 'active'),
          notExists(db.select({ x: sql`1` }).from(supplyReviews).where(and(eq(supplyReviews.userId, supplyOrders.userId), gt(supplyReviews.createdAt, supplyOrders.createdAt)))),
        ),
      )
      .orderBy(asc(supplyOrders.id))
      .limit(LOT)
      .offset(offset);
    const toTargets = (rows: Awaited<ReturnType<typeof page>>): Target[] =>
      rows.map((r) => ({ subjectKey: `avis:${r.o.id}`, userId: r.o.userId, email: r.o.email, vars: { firstName: r.firstName, code: r.o.code }, path: '/espace/commandes', meta: { orderId: r.o.id } }));
    return { ...(await sendPaged(db, 'review_request', page, toTargets, ctx)), converted: 0 };
  },
  converted: async (db, s) => {
    if (!s.userId) return false;
    const [r] = await db.select({ x: supplyReviews.productId }).from(supplyReviews).where(and(eq(supplyReviews.userId, s.userId), gt(supplyReviews.createdAt, s.createdAt))).limit(1);
    return Boolean(r);
  },
};

export const BUSINESS_RUNNERS: Record<string, RuleRunner> = {
  lead_unhandled: leadUnhandled,
  lead_routing: leadRouting,
  quote_followup_crm: quoteFollowupCrm,
  quote_followup_supply: quoteFollowupSupply,
  quote_followup_project: quoteFollowupProject,
  cart_abandoned: cartAbandoned,
  payment_failed: paymentFailed,
  listing_expiring: listingExpiring,
  promotion_ending: promotionEnding,
  candidate_digest: candidateDigest,
  draft_abandoned: draftAbandoned,
  profile_incomplete: profileIncomplete,
  welcome_d3: welcome('welcome_d3', 'd3'),
  welcome_d7: welcome('welcome_d7', 'd7'),
  review_request: reviewRequest,
};
