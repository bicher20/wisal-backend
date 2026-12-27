/**
 * Lecture des projets de cabinet : un nombre fixe de requêtes, quel que soit le nombre de projets, de demandes ou d'éléments. Tout est relu
 * à chaque affichage : un projet ne garde que des liens, donc une annonce retirée ou un accord retiré ne laisse rien derrière lui.
 */
import { and, asc, desc, eq, getTableColumns, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { cabinetProjectItems, cabinetProjects, cabinetProjectSteps, leads, leadStages, listings, organizations, documents, proPhotos, projectForwards, projectQuotes, projectRequests, proProfiles, supplyOrders, users } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { consentAskedSql } from '../consents/consents.service.js';
import { EXEMPLE } from '../confiance/confiance.js';
import { productCards } from '../equip/equip.service.js';
import type { LeadStep } from '../leads/leads.constants.js';
import { journeys, legacyStatus } from '../leads/leads.parcours.js';
import { leadTitle } from '../leads/leads.service.js';
import { notHeld } from '../listings/listings.hold.js';
import { carteColonnes, isLive, photosFor, publicCard } from '../listings/listings.service.js';
import type { ProjectRow } from './projets.attach.js';
import { RUBRIC_STEP, type BlockMotive, type ItemKind, type Kind, type Mark, type ProjectStatus, type Step } from './projets.constants.js';
import { getSetting, type SettingValue } from '../settings/settings.service.js';
import { leadPage, stepStates, type Facts, type ItemFact, type LeadFact, type StepView } from './projets.steps.js';

/** Au-delà, les plus anciens projets partagés avec une grande structure ne sont pas listés. */
const MAX_LISTED = 100;

/**
 * Projets que cette personne peut lire : les siens, et ceux partagés avec une structure dont elle est membre. Adhésions relues en base
 * (pas dans OpenFGA, qui suit avec retard) ; le propriétaire doit aussi en être encore membre, et son compte actif. Une seule condition pour la
 * liste et le détail : `stillActsFor`, un appel par projet, rendrait vrai pour toute l'équipe Wisal.
 */
const readableBy = (userId: string): SQL => {
  const member = (who: unknown) => sql`exists (select 1 from memberships m where m.organization_id = ${cabinetProjects.sharedOrganizationId} and m.user_id = ${who})`;
  return or(eq(cabinetProjects.ownerId, userId), and(member(userId), member(cabinetProjects.ownerId), eq(users.status, 'active')))!;
};

export type Viewed = ProjectRow & { role: 'owner' | 'member'; sharedName: string | null };

export async function readable(db: DbOrTx, userId: string, id?: string): Promise<Viewed[]> {
  const rows = await db
    .select({ p: getTableColumns(cabinetProjects), sharedName: organizations.name })
    .from(cabinetProjects)
    .innerJoin(users, eq(users.id, cabinetProjects.ownerId))
    .leftJoin(organizations, eq(organizations.id, cabinetProjects.sharedOrganizationId))
    .where(and(readableBy(userId), id ? eq(cabinetProjects.id, id) : undefined))
    .orderBy(sql`(${cabinetProjects.ownerId} = ${userId}) desc`, sql`array_position(array['active', 'paused', 'completed', 'archived'], ${cabinetProjects.status})`, desc(cabinetProjects.updatedAt), asc(cabinetProjects.id))
    .limit(MAX_LISTED);
  return rows.map((r) => ({ ...r.p, sharedName: r.sharedName, role: r.p.ownerId === userId ? 'owner' : 'member' }));
}

// ------------------------------------------------------------------ Demandes rattachées

export type LoadedLead = LeadFact & { projectId: string; reference: string; rubric: string; title: string; journeyStep: LeadStep; statusLabel: string; createdAt: Date; answeredAt: Date | null; consentAskedAt: Date | null; firstContactAt: Date | null; closedAt: Date | null; chosenForwardId: string | null; href: string };

const quotesOf = sql<number>`(select count(*)::int from ${projectQuotes} q join ${projectForwards} f on f.id = q.forward_id where f.request_id = ${projectRequests.id})`;

/** Dernière réponse : devis reçu, ou passage à l'étape « offre » par l'équipe. Sans trace, aucune date n'est inventée. */
const answeredAtOf = sql<Date | null>`greatest((select max(q.created_at) from ${projectQuotes} q join ${projectForwards} f on f.id = q.forward_id where f.request_id = ${projectRequests.id}), (select max(ev.created_at) from lead_events ev where ev.lead_id = ${leads.id} and ev.type = 'stage_changed' and ev.meta->>'stage' = 'offer'))`.mapWith(leads.createdAt);
const consentAskedAtOf = sql<Date | null>`(select max(ev.created_at) from lead_events ev where ev.lead_id = ${leads.id} and ev.meta->>'kind' = 'consent_requested')`.mapWith(leads.createdAt);
const piecesOf = sql<number>`(select count(*)::int from ${documents} d where d.context_type = 'lead' and d.context_id = ${leads.id})`;
type Checklist = SettingValue<'finance.documentsChecklist'>;
const situationOf = (data: unknown) => String((data as { situation?: unknown } | null)?.situation ?? '') as keyof Checklist;

/** Demandes au nom de `ownerId` : montrées comme dans « Mes demandes », jamais avec leurs données brutes (prix de cession masqué). */
async function leadsWhere(db: DbOrTx, where: SQL | undefined, checklist?: Checklist): Promise<(LoadedLead & { guest: boolean })[]> {
  const rows = await db
    .select({
      id: leads.id,
      projectId: leads.cabinetProjectId,
      reference: leads.reference,
      rubric: leads.rubric,
      type: leads.type,
      data: leads.data,
      kind: leadStages.kind,
      createdAt: leads.createdAt,
      firstContactAt: leads.firstContactAt,
      closedAt: leads.closedAt,
      guest: sql<boolean>`${leads.guestEmail} is not null`,
      requestId: projectRequests.id,
      requestStatus: projectRequests.status,
      chosenForwardId: projectRequests.chosenForwardId,
      answeredAt: answeredAtOf,
      consentAskedAt: consentAskedAtOf,
      sent: piecesOf,
      quotes: quotesOf,
      consentAsked: consentAskedSql(leads.id),
    })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .leftJoin(projectRequests, eq(projectRequests.leadId, leads.id))
    .leftJoin(cabinetProjects, eq(cabinetProjects.id, leads.cabinetProjectId))
    .where(and(inArray(leads.rubric, Object.keys(RUBRIC_STEP) as (typeof leads.$inferSelect)['rubric'][]), where))
    .orderBy(desc(leads.createdAt), asc(leads.id));
  const suites = await journeys(db, rows.map((r) => r.id));
  return rows.map(({ data, kind, requestStatus, projectId, sent, answeredAt, ...r }) => {
    const { step: journeyStep, stepLabel } = suites.get(r.id)!;
    const status = legacyStatus(journeyStep);
    const closed = status === 'closed';
    const chosen = r.chosenForwardId !== null;
    // Seul le formulaire de financement demande des pièces, selon la situation donnée
    const expected = r.type === 'demande_financement' ? checklist?.[situationOf(data)] : undefined;
    return { ...r, chosen, answeredAt: status === 'answered' || r.quotes > 0 ? answeredAt : null, ...(expected?.length ? { expected, sent } : {}), projectId: projectId ?? '', step: RUBRIC_STEP[r.rubric]!, title: leadTitle({ rubric: r.rubric, type: r.type, data }), status, journeyStep, statusLabel: stepLabel, closed, inProgress: !closed && (chosen || requestStatus === 'in_progress'), succeeded: closed && requestStatus !== 'cancelled' && (kind === 'won' || requestStatus === 'completed'), href: leadPage(r) };
  });
}

/** Demandes des projets : seulement si elles sont toujours celles du propriétaire. */
const leadsOf = (db: DbOrTx, ids: string[], checklist: Checklist) => leadsWhere(db, and(inArray(leads.cabinetProjectId, ids), eq(leads.requesterId, cabinetProjects.ownerId)), checklist);
export const freeLeads = (db: DbOrTx, ownerId: string) => leadsWhere(db, and(eq(leads.requesterId, ownerId), sql`${leads.cabinetProjectId} is null`, sql`${leads.type} <> 'commande_supply'`));

// ------------------------------------------------------------------ Éléments gardés

type Ref = { kind: ItemKind; refId: string | null; ownerId: string; step: Step };
export type Card = { title: string | null; subtitle: string | null; href: string | null; imageUrl: string | null; available: boolean; /** Contenu d'exemple : le site écrit « Exemple ». */ isExample?: boolean; rubric?: string; data?: object };
/** Retiré, dépublié, supprimé, ou plus à cette personne : rien de son contenu n'est rendu. */
const GONE: Card = { title: null, subtitle: null, href: null, imageUrl: null, available: false };
export const cardKey = (r: Pick<Ref, 'kind' | 'refId' | 'step'>) => `${r.kind} ${r.refId} ${r.kind === 'professional' ? r.step : ''}`;

/** Fiches actuelles des éléments, avec les règles du site public ; commande et offre d'emploi : seulement celles du propriétaire. */
export async function cardsFor(db: DbOrTx, refs: Ref[]): Promise<Map<string, Card>> {
  const out = new Map<string, Card>();
  const ids = (...kinds: ItemKind[]) => [...new Set(refs.flatMap((r) => (kinds.includes(r.kind) && r.refId ? [r.refId] : [])))];
  const put = (kind: ItemKind, refId: string, card: Card, ok: (r: Ref) => boolean = () => true) => refs.filter((r) => r.kind === kind && r.refId === refId && ok(r)).forEach((r) => out.set(`${r.ownerId} ${cardKey(r)}`, { ...card, href: kind === 'professional' ? `/${r.step}${card.href}` : card.href }));

  const listingIds = ids('listing', 'job_offer');
  if (listingIds.length) {
    const rows = await db
      .select({ ...carteColonnes, live: sql<boolean>`${isLive()}` })
      .from(listings)
      .leftJoin(organizations, eq(organizations.id, listings.organizationId))
      .where(and(inArray(listings.id, listingIds), notHeld));
    const photos = await photosFor(db, rows.map((r) => r.l.id));
    for (const { live, ...r } of rows) {
      const { l } = r;
      const c = publicCard(r, photos.get(l.id));
      const { price, priceUnit, surfaceM2, transaction, category, district } = c;
      const card = { title: c.title, subtitle: c.city, imageUrl: c.photo, available: live, isExample: c.isExample, rubric: l.rubric };
      if (live && (l.rubric === 'immo' || l.rubric === 'transfer')) put('listing', l.id, { ...card, href: `/${l.rubric}/annonce/${l.slug}`, data: { rubric: l.rubric, price, priceUnit, surfaceM2, transaction, category, district } });
      // La sienne : en brouillon, en vérification ou à corriger, elle n'est pas retirée
      const mine = live || ['draft', 'pending_review', 'rejected'].includes(l.status);
      if (l.rubric === 'career') put('job_offer', l.id, { ...card, available: mine, href: `/espace/career/offres/${l.id}`, data: { status: l.status } }, (r) => r.ownerId === l.ownerId);
    }
  }
  for (const p of await productCards(db, ids('product'))) put('product', p.id, { title: p.name, subtitle: p.brand, href: `/equip/${p.slug}`, imageUrl: p.photo, available: true, isExample: p.isExample, data: { price: p.price, priceMode: p.priceMode, condition: p.condition } });

  const proIds = ids('professional');
  if (proIds.length) {
    const cover = sql<string | null>`(select ph.storage_key from ${proPhotos} ph where ph.profile_id = ${proProfiles.id} and ph.origine in ('photo', 'partenaire') order by ph.position, ph.created_at limit 1)`;
    const rows = await db
      .select({ id: proProfiles.id, slug: proProfiles.slug, name: organizations.name, headline: proProfiles.headline, rubrics: proProfiles.rubrics, cover, isExample: EXEMPLE.pro() })
      .from(proProfiles)
      .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
      .where(and(inArray(proProfiles.id, proIds), eq(proProfiles.status, 'published')));
    for (const p of rows) put('professional', p.id, { title: p.name, subtitle: p.headline, href: `/pro/${p.slug}`, imageUrl: p.cover && storage.publicUrl(`${p.cover}-sm.webp`), available: true, isExample: p.isExample }, (r) => (p.rubrics as string[]).includes(r.step));
  }
  const orderIds = ids('order');
  if (orderIds.length)
    for (const o of await db.select().from(supplyOrders).where(inArray(supplyOrders.id, orderIds)))
      put('order', o.id, { title: o.code, subtitle: null, href: `/supply/commande/${o.code}`, imageUrl: null, available: true, data: { status: o.status, orderedAt: o.createdAt, paymentState: o.paymentState, totalCents: o.totalCents } }, (r) => r.ownerId === o.userId);
  return out;
}

export type LoadedItem = typeof cabinetProjectItems.$inferSelect & { kind: ItemKind; step: Step; card: Card };

async function itemsOf(db: DbOrTx, rows: ProjectRow[]): Promise<LoadedItem[]> {
  const items = (await db.select().from(cabinetProjectItems).where(inArray(cabinetProjectItems.projectId, rows.map((p) => p.id))).orderBy(desc(cabinetProjectItems.createdAt), asc(cabinetProjectItems.id))) as Omit<LoadedItem, 'card'>[];
  const owner = new Map(rows.map((p) => [p.id, p.ownerId]));
  const refs = items.map((i) => ({ kind: i.kind, refId: i.refId, step: i.step, ownerId: owner.get(i.projectId)! }));
  const cards = await cardsFor(db, refs);
  return items.map((i, n) => ({ ...i, card: i.kind === 'simulation' ? { ...GONE, available: true, data: i.data as object } : (cards.get(`${refs[n]!.ownerId} ${cardKey(i)}`) ?? GONE) }));
}

// ------------------------------------------------------------------ Projets avec leurs états

type StepRow = typeof cabinetProjectSteps.$inferSelect;
type Formalities = SettingValue<'projects.formalities'>;
export type Loaded = { p: Viewed; facts: Facts; formalities: ReturnType<typeof pointsFor>; states: (StepView & { hidden?: true })[]; rows: StepRow[]; leads: LoadedLead[]; items: LoadedItem[] };

/** Points publiés d'une liste publiée, pour ce type de projet ; `null` tant qu'un professionnel ne l'a pas validée. */
export const pointsFor = (f: Formalities, kind: Kind) =>
  f.published ? f.items.filter((i) => i.published && i.kinds.includes(kind)).map(({ title, description, authority, url, verifiedAt }) => ({ title, description, authority, url, verifiedAt })) : null;

/** Étapes dont un membre ne voit rien, pas même l'état : l'argent et les démarches administratives. */
const PRIVATE_STEPS: readonly string[] = ['finance', 'formalities'];

/** Rubriques des demandes qu'un membre de la structure voit : référence et statut seulement. */
const SHARED_LEADS = ['design', 'build', 'equip'];
const SHARED_ITEMS: ItemKind[] = ['listing', 'product', 'professional'];

/**
 * Ce que ce lecteur peut voir, AVANT tout calcul : pour un membre, ni cession ni financement n'entrent dans les états, les compteurs ou les
 * actions. Une annonce de cession gardée ne laisse pas même une ligne vide.
 */
function visibleTo(p: Viewed, all: Pick<Loaded, 'rows' | 'leads' | 'items'>) {
  if (p.role === 'owner') return all;
  return {
    // « En cours » et « bloqué » sont dits pour soi : un membre lit l'état que donnent les demandes
    rows: all.rows.filter((r) => !PRIVATE_STEPS.includes(r.step)).map((r) => (r.mark === 'blocked' || r.mark === 'in_progress' ? { ...r, mark: null } : r)),
    leads: all.leads.filter((l) => l.rubric !== 'transfer' && l.rubric !== 'finance'),
    items: all.items.filter((i) => !PRIVATE_STEPS.includes(i.step) && (i.kind !== 'listing' || i.card.rubric === 'immo')),
  };
}

export async function loadProjects(db: DbOrTx, viewed: Viewed[]): Promise<Loaded[]> {
  if (!viewed.length) return [];
  const ids = viewed.map((p) => p.id);
  const steps = await db.select().from(cabinetProjectSteps).where(inArray(cabinetProjectSteps.projectId, ids));
  const leadRows = await leadsOf(db, ids, await getSetting(db, 'finance.documentsChecklist'));
  const formalities = await getSetting(db, 'projects.formalities');
  const items = await itemsOf(db, viewed);
  return viewed.map((p) => {
    const of = <T extends { projectId: string }>(rows: T[]) => rows.filter((r) => r.projectId === p.id);
    const seen = visibleTo(p, { rows: of(steps), leads: of(leadRows), items: of(items) });
    const points = pointsFor(formalities, p.kind as Kind);
    const facts: Facts = {
      id: p.id,
      kind: p.kind as Kind,
      status: p.status as ProjectStatus,
      city: p.city,
      chairs: p.chairs,
      surfaceM2: p.surfaceM2,
      budgetMad: p.budgetMad,
      marks: Object.fromEntries(seen.rows.map((r) => [r.step, r.mark as Mark | null])),
      // Membre : une marque dépassée par une réponse ne lui est pas signalée
      ...(p.role === 'owner' ? { marked: Object.fromEntries(seen.rows.map((r) => [r.step, { at: r.markedAt ?? r.updatedAt, motive: r.blockMotive as BlockMotive | null }])), formalities: points?.length ?? 0 } : {}),
      leads: seen.leads,
      items: seen.items.map((i): ItemFact => ({ kind: i.kind, step: i.step, available: i.card.available, href: i.card.href, orderStatus: i.kind === 'order' ? (i.card.data as { status?: string } | undefined)?.status : undefined, orderedAt: (i.card.data as { orderedAt?: Date } | undefined)?.orderedAt, simulation: i.kind === 'simulation' ? (i.data as ItemFact['simulation']) : undefined })),
    };
    const states = stepStates(facts);
    if (p.role === 'owner') return { p, facts, states, formalities: points, ...seen };
    return {
      p,
      facts,
      formalities: null,
      states: states.map((s) => (PRIVATE_STEPS.includes(s.key) ? { ...s, hidden: true as const } : s)),
      rows: seen.rows,
      leads: seen.leads.filter((l) => SHARED_LEADS.includes(l.rubric)),
      items: seen.items.filter((i) => SHARED_ITEMS.includes(i.kind)),
    };
  });
}
