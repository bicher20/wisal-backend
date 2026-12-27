import { and, asc, desc, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { cabinetProjectEvents, cabinetProjectItems, cabinetProjects, cabinetProjectSteps, documents, leadConsents, leads, listings, projectEvents, projectForwards, projectQuotes, proProfiles, supplyOrders, users } from '../../db/schema.js';
import { apresValidation } from '../../shared/envoi-contexte.js';
import { AppError } from '../../shared/utils/AppError.js';
import { fmt } from '../../shared/utils/message.js';
import { listLabels, textOf } from '../content/content.service.js';
import { notHeld } from '../listings/listings.hold.js';
import { listFavorites } from '../listings/listings.service.js';
import { lockMembers } from '../organizations/organizations.members.js';
import { LOCK_PERSON } from '../organizations/organizations.practice.js';
import { trackServerEventInScope } from '../stats/stats.collect.js';
import { attachLead, keepItem, lockProject, logProject, projectNotFound, type ProjectRow } from './projets.attach.js';
import { BLOCK_MOTIVES, ITEM_STEPS, KINDS, MAX_OPEN_PROJECTS, ORDER, RUBRIC_STEP, STEPS, USEFUL, usefulSteps, type BlockMotive, type Kind, type Mark, type ProjectStatus, type RefKind, type Step } from './projets.constants.js';
import { cardKey, cardsFor, freeLeads, loadProjects, readable, type Loaded, type LoadedItem, type LoadedLead } from './projets.load.js';
import type { CreateProject, ItemInput, PatchProject, StepInput } from './projets.schema.js';
import { budgetOf } from './projets.budget.js';
import { nextActions, progressOf, projectPage, waitingFor } from './projets.steps.js';

// ------------------------------------------------------------------ Lecture

/** Étapes utiles de chaque type, dans l'ordre conseillé, et motifs de blocage : la seule définition, lue par le site. */
export const projectModel = () => ({ kinds: KINDS.map((kind) => ({ kind, steps: usefulSteps(kind) })), blockMotives: [...BLOCK_MOTIVES] });

// @dictionnaire statut.demande
const LEAD_STATUSES: Record<string, string> = { received: 'Reçue', in_progress: 'En cours', answered: 'Offre envoyée', transferred: 'Transmise au partenaire', closed: 'Clôturée' };

function summary({ p, facts, states, leads: ls, items }: Loaded) {
  const owner = p.role === 'owner';
  const actions = owner ? nextActions(facts, states) : [];
  return {
    id: p.id,
    name: p.name,
    kind: p.kind as Kind,
    status: p.status as ProjectStatus,
    city: p.city,
    role: p.role,
    steps: states,
    progress: progressOf(states),
    nextAction: actions[0] ?? null,
    /** Rien à faire : ce qui est attendu, et depuis quand. */
    waiting: owner ? waitingFor(facts, states, actions) : null,
    openingDate: owner ? p.openingDate : null,
    // Membre : dernier mouvement parmi ce qu'il voit, sinon une démarche de cession ou de financement se devinerait
    updatedAt: owner ? p.updatedAt : new Date(Math.max(...[p, ...ls, ...items].map((x) => x.createdAt.getTime()))),
  };
}

const leadView = (l: LoadedLead, owner: boolean, projectId = l.projectId) => ({
  id: l.id,
  reference: l.reference,
  rubric: l.rubric,
  type: l.type,
  title: owner ? l.title : null,
  step: l.step,
  status: l.status,
  statusLabel: listLabels('statut.demande', LEAD_STATUSES)[l.status] ?? l.status,
  closed: l.closed,
  ...(l.inProgress ? { inProgress: true as const } : {}),
  createdAt: l.createdAt,
  // La page d'une demande est réservée à son auteur
  href: owner ? l.href : projectPage(projectId),
  ...(owner && l.requestId ? { quotes: { total: l.quotes, chosen: l.chosen } } : {}),
});

function itemView({ id, kind, refId, step, createdAt, card: { rubric: _r, ...card } }: LoadedItem) {
  return { id, kind, refId, step, ...card, createdAt };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Évènements d'une demande d'aménagement ou de travaux repris dans l'historique du projet. */
const REQUEST_EVENTS: Record<string, string> = { forwarded: 'demande_transmise', quote_received: 'devis_recu', quote_chosen: 'devis_choisi', in_progress: 'demande_en_cours', completed: 'demande_terminee', cancelled: 'demande_annulee' };
const MAX_TIMELINE = 50;

type TimelineEntry = { at: Date; key: string; step: Step | null; vars: Record<string, string | number>; href: string | null; /** Geste de la personne elle-même : absent de « Depuis votre dernière visite ». */ mine: boolean };
/** Deux lectures à moins de 30 minutes d'écart sont la même visite. */
const VISIT_GAP = 30 * 60_000;
const visitStart = (p: Pick<ProjectRow, 'lastVisitAt' | 'previousVisitAt'>) => (p.lastVisitAt && Date.now() - p.lastVisitAt.getTime() > VISIT_GAP ? p.lastVisitAt : p.previousVisitAt);

/** Pièces, professionnels acceptés, dates et historique : pour le propriétaire seulement. */
async function ownerDetail(db: DbOrTx, { p, rows, states, formalities, items, leads: ls }: Loaded) {
  const byId = new Map(ls.map((l) => [l.id, l]));
  const byRequest = new Map(ls.flatMap((l) => (l.requestId ? [[l.requestId, l] as const] : [])));
  const requestIds = [...byRequest.keys()];
  const financeIds = ls.filter((l) => l.rubric === 'finance').map((l) => l.id);
  const context = (type: string, ids: string[]) => (ids.length ? and(eq(documents.contextType, type), inArray(documents.contextId, ids)) : undefined);
  const contexts = [context('lead', financeIds), context('project_request', requestIds)].filter((c) => c !== undefined);

  const docs = contexts.length ? await db.select({ id: documents.id, filename: documents.filename, contextId: documents.contextId, createdAt: documents.createdAt }).from(documents).where(or(...contexts)).orderBy(desc(documents.createdAt)).limit(100) : [];
  const accepted = ls.length ? await db.select({ leadId: leadConsents.leadId, name: leadConsents.partnerName, consentAt: leadConsents.grantedAt }).from(leadConsents).where(and(inArray(leadConsents.leadId, [...byId.keys()]), isNull(leadConsents.withdrawnAt))).orderBy(asc(leadConsents.grantedAt)) : [];
  const quotes = requestIds.length ? await db.select({ requestId: projectForwards.requestId, forwardId: projectForwards.id, amountMad: projectQuotes.amountMad, until: projectQuotes.validUntil }).from(projectQuotes).innerJoin(projectForwards, eq(projectForwards.id, projectQuotes.forwardId)).where(inArray(projectForwards.requestId, requestIds)) : [];
  const followed = requestIds.length ? await db.select({ type: projectEvents.type, requestId: projectEvents.requestId, actorId: projectEvents.actorId, at: projectEvents.createdAt }).from(projectEvents).where(and(inArray(projectEvents.requestId, requestIds), inArray(projectEvents.type, Object.keys(REQUEST_EVENTS)))).orderBy(desc(projectEvents.createdAt)).limit(MAX_TIMELINE) : [];
  const own = await db.select().from(cabinetProjectEvents).where(eq(cabinetProjectEvents.projectId, p.id)).orderBy(desc(cabinetProjectEvents.createdAt)).limit(MAX_TIMELINE);

  const ofLead = (l: LoadedLead, at: Date, key: string, mine = false): TimelineEntry => ({ at, key, step: l.step, vars: { reference: l.reference }, href: l.href, mine });
  const timeline: TimelineEntry[] = [
    ...own.flatMap((e): TimelineEntry[] => {
      if (e.type !== 'demande_rattachee') return [{ at: e.createdAt, key: e.type, step: e.step as Step | null, vars: {}, href: null, mine: e.actorId === p.ownerId }];
      const l = byId.get((e.meta as { leadId?: string }).leadId ?? '');
      // Demande supprimée ou détachée : rien. Rattachée dès le formulaire : « demande envoyée » suffit
      return l && l.createdAt.getTime() !== e.createdAt.getTime() ? [ofLead(l, e.createdAt, e.type, true)] : [];
    }),
    ...ls.flatMap((l) => [
      ofLead(l, l.createdAt, 'demande_envoyee', true),
      // Un devis a déjà sa ligne, par l'évènement de la demande
      ...(l.status === 'answered' && !l.quotes && l.answeredAt ? [ofLead(l, l.answeredAt, 'offre_recue')] : []),
      ...(l.consentAsked && !l.closed && l.consentAskedAt ? [ofLead(l, l.consentAskedAt, 'accord_demande')] : []),
      ...(l.firstContactAt ? [ofLead(l, l.firstContactAt, 'demande_prise_en_charge')] : []),
      ...(l.closedAt && !l.requestId ? [ofLead(l, l.closedAt, 'demande_cloturee')] : []),
    ]),
    ...followed.map((e) => ofLead(byRequest.get(e.requestId)!, e.at, REQUEST_EVENTS[e.type]!, e.actorId === p.ownerId)),
  ];
  const dates = [
    ...(p.openingDate ? [{ date: p.openingDate, key: 'ouverture', step: 'opening' as Step | null, vars: {} as Record<string, string | number> }] : []),
    ...rows.flatMap((r) => (r.dueDate ? [{ date: r.dueDate, key: 'echeance', step: r.step as Step, vars: {} }] : [])),
    ...quotes.filter((v) => v.until).map((v) => ({ date: iso(v.until!), key: 'devis_valable', step: byRequest.get(v.requestId)!.step, vars: { reference: byRequest.get(v.requestId)!.reference } })),
  ];
  timeline.sort((a, b) => b.at.getTime() - a.at.getTime());
  const since = visitStart(p);
  const news = since ? timeline.filter((t) => !t.mine && t.at > since) : [];
  const [linked] = await db.select({ id: leads.id }).from(leads).where(eq(leads.cabinetProjectId, p.id)).limit(1);
  const shown = ({ mine: _m, ...t }: TimelineEntry) => t;
  return {
    /** `null` : première visite. */
    sinceLastVisit: since ? { at: since, total: news.length, items: news.slice(0, 10).map(shown) } : null,
    budget: budgetOf(p, states, new Map(rows.map((r) => [r.step, r.plannedMad])), ls, items, quotes),
    formalities: { published: formalities !== null, items: formalities ?? [] },
    /** Vrai dès qu'une demande est liée : la fiche du CRM montre alors les étapes, et la raison d'un blocage. */
    teamSees: !!linked,
    // Ouverture depuis la page de la demande, qui relit le droit et donne un lien court : jamais d'adresse signée ici
    documents: docs.map(({ contextId, ...d }) => {
      const l = byId.get(contextId) ?? byRequest.get(contextId)!;
      return { ...d, leadId: l.id, step: l.step, href: l.href };
    }),
    partners: accepted.map((c) => ({ ...c, step: byId.get(c.leadId)!.step })),
    dates: dates.sort((a, b) => a.date.localeCompare(b.date)),
    timeline: timeline.slice(0, MAX_TIMELINE).map(shown),
  };
}

export async function listProjects(db: Db, userId: string) {
  return (await loadProjects(db, await readable(db, userId))).map(summary);
}

/** Ce que la personne a dit de l'étape, les pièces que ses dossiers demandent, et la date du dernier changement (le sien ou celui d'une démarche). */
function ownerStep({ rows, leads: ls, items }: Loaded, step: Step) {
  const row = rows.find((r) => r.step === step);
  const here = ls.filter((l) => l.step === step);
  const moves = [row?.updatedAt, ...here.flatMap((l) => [l.createdAt, l.firstContactAt, l.answeredAt, l.closedAt]), ...items.filter((i) => i.step === step).map((i) => i.createdAt)].flatMap((d) => d?.getTime() ?? []);
  return {
    blockMotive: (row?.blockMotive ?? null) as BlockMotive | null,
    blockReason: row?.blockReason ?? null,
    plannedMad: row?.plannedMad ?? null,
    updatedAt: moves.length ? new Date(Math.max(...moves)) : null,
    // Les fichiers ne disent pas à quelle pièce ils répondent : « à compléter » seulement quand rien n'est déposé
    requiredDocuments: here.flatMap((l) => (l.expected && !l.closed ? [{ leadId: l.id, reference: l.reference, href: l.href, items: l.expected, sent: l.sent ?? 0, toComplete: l.sent === 0 }] : [])),
  };
}

export async function getProject(db: DbOrTx, userId: string, id: string) {
  const [loaded] = await loadProjects(db, await readable(db, userId, id));
  if (!loaded) throw projectNotFound();
  const { p, facts, states, rows, leads: ls, items } = loaded;
  const owner = p.role === 'owner';
  return {
    ...summary(loaded),
    chairs: owner ? p.chairs : null,
    surfaceM2: owner ? p.surfaceM2 : null,
    budgetMad: owner ? p.budgetMad : null,
    sharedWith: p.sharedOrganizationId ? { id: p.sharedOrganizationId, name: p.sharedName! } : null,
    createdAt: p.createdAt,
    steps: states.map((s) => {
      const row = rows.find((r) => r.step === s.key);
      return {
        ...s,
        mark: (row?.mark ?? null) as Mark | null,
        dueDate: owner ? (row?.dueDate ?? null) : null,
        note: owner ? (row?.note ?? null) : null,
        ...(owner ? ownerStep(loaded, s.key) : {}),
        leads: ls.filter((l) => l.step === s.key).map((l) => leadView(l, owner)),
        items: items.filter((i) => i.step === s.key).map(itemView),
      };
    }),
    nextActions: owner ? nextActions(facts, states) : [],
    ...(owner ? await ownerDetail(db, loaded) : { documents: [], partners: [], dates: [], timeline: [], sinceLastVisit: null, budget: null, formalities: null, teamSees: false }),
  };
}

/**
 * Projet lié à une demande, pour la fiche du CRM : les mêmes états que l'espace client, sans montant, note ni pièce. La raison d'un blocage
 * n'est rendue que si une demande est liée au projet, comme il est dit à la personne. Accès contrôlé par l'appelant.
 */
export async function projectForStaff(db: DbOrTx, id: string) {
  const [p] = await db.select().from(cabinetProjects).where(eq(cabinetProjects.id, id));
  const [loaded] = p ? await loadProjects(db, [{ ...p, role: 'owner', sharedName: null }]) : [];
  if (!loaded) return null;
  const block = (step: Step) => {
    const row = loaded.leads.length ? loaded.rows.find((r) => r.step === step) : undefined;
    return { blockMotive: (row?.blockMotive ?? null) as BlockMotive | null, blockReason: row?.blockReason ?? null };
  };
  return {
    id: loaded.p.id,
    name: loaded.p.name,
    kind: loaded.p.kind as Kind,
    city: loaded.p.city,
    steps: loaded.states.map(({ key, state, inProgress, reply }) => ({ key, state, ...(inProgress ? { inProgress } : {}), ...(reply ? { reply } : {}), ...(state === 'blocked' ? block(key) : {}) })),
  };
}

/** Démarches et éléments du propriétaire, pas encore dans ce projet : `ItemInput` prêts à envoyer, sauf les demandes. */
export async function candidates(db: Db, userId: string, id: string) {
  const [p] = await readable(db, userId, id);
  if (!p || p.role !== 'owner') throw projectNotFound();
  const kept = await db.select({ kind: cabinetProjectItems.kind, refId: cabinetProjectItems.refId }).from(cabinetProjectItems).where(eq(cabinetProjectItems.projectId, id));
  const keptIds = kept.flatMap((k) => k.refId ?? []);
  const favorites = (await listFavorites(db, userId)).filter((f) => f.available && (f.rubric === 'immo' || f.rubric === 'transfer'));
  const orders = await db.select({ id: supplyOrders.id }).from(supplyOrders).where(and(eq(supplyOrders.userId, userId), keptIds.length ? notInArray(supplyOrders.id, keptIds) : undefined)).orderBy(desc(supplyOrders.createdAt)).limit(50);
  const offers = await db.select({ id: listings.id }).from(listings).where(and(eq(listings.ownerId, userId), eq(listings.rubric, 'career'), notHeld, keptIds.length ? notInArray(listings.id, keptIds) : undefined)).orderBy(desc(listings.updatedAt)).limit(50);
  const refs = (kind: RefKind, ids: string[]) => ids.filter((x) => !keptIds.includes(x)).map((refId) => ({ kind, refId, step: ITEM_STEPS[kind][0]!, ownerId: userId }));
  const wanted = { listings: refs('listing', favorites.map((f) => f.id)), orders: refs('order', orders.map((o) => o.id)), offers: refs('job_offer', offers.map((o) => o.id)) };
  const cards = await cardsFor(db, Object.values(wanted).flat());
  const view = (list: ReturnType<typeof refs>) =>
    list.flatMap(({ ownerId, ...r }) => {
      const card = cards.get(`${ownerId} ${cardKey(r)}`);
      if (!card) return [];
      const { rubric: _r, ...shown } = card;
      return [{ ...r, ...shown }];
    });
  return {
    // `sentAsGuest` : envoyée sans connexion avec son adresse ; rien ne prouve que c'est lui, il le confirme en la rattachant
    leads: (await freeLeads(db, userId)).map((l) => ({ ...leadView(l, true), sentAsGuest: l.guest })),
    listings: view(wanted.listings),
    orders: view(wanted.orders),
    offers: view(wanted.offers),
  };
}

// ------------------------------------------------------------------ Écriture

const defaultName = (kind: string, city: string | null) => {
  const base = { creation: 'api.projet.nom_creation', takeover: 'api.projet.nom_reprise', extension: 'api.projet.nom_agrandissement', equipment: 'api.projet.nom_materiel' }[kind as Kind];
  return city ? textOf(`${base}_ville`, { ville: city }) : textOf(base);
};

/** Compte verrouillé (deux créations simultanées : la seconde attend et compte la première), encore actif, et sous la limite. */
async function assertRoom(tx: DbOrTx, ownerId: string): Promise<void> {
  const [u] = await tx.select({ deletedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, ownerId)).for(LOCK_PERSON);
  if (!u || u.deletedAt) throw AppError.unauthorized();
  const open = await tx.select({ id: cabinetProjects.id }).from(cabinetProjects).where(and(eq(cabinetProjects.ownerId, ownerId), sql`${cabinetProjects.status} <> 'archived'`));
  if (open.length >= MAX_OPEN_PROJECTS) throw AppError.conflict('TOO_MANY_PROJECTS', fmt('Vous avez déjà {max} projets en cours : archivez-en un pour en créer un autre.', { max: MAX_OPEN_PROJECTS }));
}

function assertWritable(p: ProjectRow): ProjectRow {
  if (p.status === 'archived') throw AppError.conflict('PROJECT_ARCHIVED', 'Ce projet est archivé : reprenez-le pour le modifier.');
  return p;
}

const itemMissing = () => AppError.notFound('Élément introuvable.');

/** Élément vérifié au moment de l'ajout : visible au public, ou à soi (commande, offre d'emploi). */
async function addOne(tx: DbOrTx, p: ProjectRow, input: ItemInput): Promise<boolean> {
  const keep = async (item: Parameters<typeof keepItem>[2]) => {
    const r = await keepItem(tx, p, item);
    if (r === 'full') throw AppError.conflict('PROJECT_FULL', 'Ce projet contient déjà beaucoup d’éléments : retirez-en avant d’en ajouter.');
    return r === 'kept';
  };
  if (input.kind === 'simulation') return keep({ kind: 'simulation', step: 'finance', data: input.data });
  const { kind, refId } = input;
  if (input.step && !ITEM_STEPS[kind].includes(input.step)) throw AppError.badRequest('INVALID_STEP', 'Cet élément ne se range pas dans cette étape.');
  let step = input.step ?? ITEM_STEPS[kind][0]!;
  if (kind === 'professional' && !input.step) {
    const [pro] = await tx.select({ rubrics: proProfiles.rubrics }).from(proProfiles).where(eq(proProfiles.id, refId));
    if (pro && !(pro.rubrics as string[]).includes(step)) step = 'build';
  }
  const ref = { kind, refId, step, ownerId: p.ownerId };
  // Offre d'emploi : la sienne, même encore en brouillon
  const card = (await cardsFor(tx, [ref])).get(`${p.ownerId} ${cardKey(ref)}`);
  if (!card || (kind !== 'job_offer' && !card.available)) throw itemMissing();
  return keep({ kind, refId, step });
}

const trackStep = (etape: Step, mark: Mark | null) => trackServerEventInScope('projet_etape', { etape, marque: mark ?? 'rouverte' });

export async function createProject(db: Db, userId: string, input: CreateProject) {
  const { steps, items, name, ...fields } = input;
  const marks = new Map<Step, Mark | null>(STEPS.filter((s) => !USEFUL[input.kind].includes(s)).map((s) => [s, 'skipped']));
  for (const s of steps) marks.set(s.step, s.mark);
  const id = await db.transaction(async (tx) => {
    await assertRoom(tx, userId);
    const [p] = await tx.insert(cabinetProjects).values({ ...fields, ownerId: userId, name: name || defaultName(input.kind, input.city ?? null) }).returning();
    const rows = [...marks].flatMap(([step, mark]) => (mark ? [{ projectId: p!.id, step, mark, markedAt: new Date() }] : []));
    if (rows.length) await tx.insert(cabinetProjectSteps).values(rows);
    await logProject(tx, p!.id, 'projet_cree', { actorId: userId });
    for (const i of items) await addOne(tx, p!, i);
    return p!.id;
  });
  // Avec une clé d'envoi, compté une fois l'écriture validée
  await apresValidation(db, async () => trackServerEventInScope('projet_cree', { type: input.kind, etapes: ORDER[input.kind].filter((s) => marks.get(s) !== 'skipped').join(',') }));
  return getProject(db, userId, id);
}

/**
 * Autre type de projet : les étapes que l'ancien type écartait d'office et que le nouveau demande se rouvrent ; celles que le nouveau
 * n'utilise pas sont écartées, sauf si une marque, une demande ou un élément y est déjà.
 */
async function changeKind(tx: DbOrTx, p: ProjectRow, kind: Kind): Promise<void> {
  const before = USEFUL[p.kind as Kind];
  const reopen = USEFUL[kind].filter((s) => !before.includes(s));
  if (reopen.length) await tx.update(cabinetProjectSteps).set({ mark: null, markedAt: null }).where(and(eq(cabinetProjectSteps.projectId, p.id), inArray(cabinetProjectSteps.step, reopen), eq(cabinetProjectSteps.mark, 'skipped')));
  const used = new Set<string | undefined>([
    ...(await tx.select({ rubric: leads.rubric }).from(leads).where(eq(leads.cabinetProjectId, p.id))).map((l) => RUBRIC_STEP[l.rubric]),
    ...(await tx.select({ step: cabinetProjectItems.step }).from(cabinetProjectItems).where(eq(cabinetProjectItems.projectId, p.id))).map((i) => i.step),
  ]);
  const drop = before.filter((s) => !USEFUL[kind].includes(s) && !used.has(s));
  if (drop.length)
    await tx
      .insert(cabinetProjectSteps)
      .values(drop.map((step) => ({ projectId: p.id, step, mark: 'skipped', markedAt: new Date() })))
      .onConflictDoUpdate({ target: [cabinetProjectSteps.projectId, cabinetProjectSteps.step], set: { mark: sql`coalesce(${cabinetProjectSteps.mark}, 'skipped')`, markedAt: sql`coalesce(${cabinetProjectSteps.markedAt}, now())` } });
}

const STATUS_EVENTS: Record<ProjectStatus, string> = { active: 'projet_repris', paused: 'projet_en_pause', completed: 'projet_termine', archived: 'projet_archive' };

export async function patchProject(db: Db, userId: string, id: string, patch: PatchProject) {
  await db.transaction(async (tx) => {
    // Compte avant projet, comme partout ; l'état lu ici est relu sous verrou
    const [seen] = await tx.select({ status: cabinetProjects.status }).from(cabinetProjects).where(and(eq(cabinetProjects.id, id), eq(cabinetProjects.ownerId, userId)));
    if (!seen) throw projectNotFound();
    const reopened = seen.status === 'archived' && patch.status !== undefined && patch.status !== 'archived';
    if (reopened) await assertRoom(tx, userId);
    const p = await lockProject(tx, userId, id);
    if (!reopened) assertWritable(p);
    const { name, ...fields } = patch;
    const [kind, city] = [patch.kind ?? p.kind, patch.city === undefined ? p.city : patch.city];
    // Nom composé par l'API et jamais changé : il suit la ville et le type
    const keepsName = name === undefined && p.name !== defaultName(p.kind, p.city);
    if (patch.kind && patch.kind !== p.kind) await changeKind(tx, p, patch.kind);
    await tx.update(cabinetProjects).set({ ...fields, name: keepsName ? p.name : name || defaultName(kind, city), updatedAt: new Date() }).where(eq(cabinetProjects.id, id));
    if (patch.status && patch.status !== p.status) await logProject(tx, id, STATUS_EVENTS[patch.status], { actorId: userId });
  });
  return getProject(db, userId, id);
}

/** Le projet disparaît, pas les démarches : les demandes restent, détachées, avec leurs accords. */
export async function deleteProject(db: Db, userId: string, id: string): Promise<void> {
  const [gone] = await db.delete(cabinetProjects).where(and(eq(cabinetProjects.id, id), eq(cabinetProjects.ownerId, userId))).returning({ id: cabinetProjects.id });
  if (!gone) throw projectNotFound();
}

const MARK_EVENTS: Record<Mark, string> = { in_progress: 'etape_en_cours', blocked: 'etape_bloquee', done: 'etape_reglee', skipped: 'etape_ecartee' };

export async function setStep(db: Db, userId: string, id: string, step: Step, input: StepInput) {
  const changed = await db.transaction(async (tx) => {
    const p = assertWritable(await lockProject(tx, userId, id));
    const [row] = await tx.select().from(cabinetProjectSteps).where(and(eq(cabinetProjectSteps.projectId, p.id), eq(cabinetProjectSteps.step, step)));
    const keep = <T>(sent: T | undefined, had: T | undefined) => (sent === undefined ? (had ?? null) : sent);
    const mark = keep(input.mark, row?.mark as Mark | null | undefined);
    if (mark !== 'blocked' && (input.blockMotive || input.blockReason)) throw AppError.badRequest('NOT_BLOCKED', 'Une raison de blocage se donne seulement pour une étape bloquée.');
    const next = {
      mark,
      // Dire de nouveau la même chose compte : la personne répond à ce qui est arrivé depuis
      markedAt: input.mark === undefined ? (row?.markedAt ?? null) : input.mark && new Date(),
      // Débloquée : la raison est effacée, elle ne reste ni dans le CRM ni dans l'historique
      blockMotive: mark === 'blocked' ? keep(input.blockMotive, row?.blockMotive as BlockMotive | null | undefined) : null,
      blockReason: mark === 'blocked' ? keep(input.blockReason, row?.blockReason) || null : null,
      dueDate: keep(input.dueDate, row?.dueDate),
      note: keep(input.note, row?.note) || null,
      plannedMad: keep(input.plannedMad, row?.plannedMad),
    };
    await tx.insert(cabinetProjectSteps).values({ projectId: p.id, step, ...next }).onConflictDoUpdate({ target: [cabinetProjectSteps.projectId, cabinetProjectSteps.step], set: { ...next, updatedAt: new Date() } });
    const marked = next.mark !== (row?.mark ?? null);
    const events = [
      ...(marked ? [next.mark ? MARK_EVENTS[next.mark] : 'etape_rouverte'] : []),
      ...(next.dueDate !== (row?.dueDate ?? null) ? ['etape_datee'] : []),
      ...(next.plannedMad !== (row?.plannedMad ?? null) ? ['etape_montant'] : []),
    ];
    for (const type of events) await logProject(tx, p.id, type, { actorId: userId, step });
    if (!events.length) await tx.update(cabinetProjects).set({ updatedAt: new Date() }).where(eq(cabinetProjects.id, p.id));
    return marked;
  });
  if (changed) trackStep(step, input.mark ?? null);
  return getProject(db, userId, id);
}

/**
 * Visite du propriétaire : appelée par la page une fois affichée, jamais par une lecture. Moins de 30 minutes après la précédente, c'est la
 * même visite : le point de comparaison ne bouge pas. En une seule instruction : deux onglets ouverts ensemble ne comptent qu'une visite.
 */
export async function recordVisit(db: Db, userId: string, id: string): Promise<void> {
  const [seen] = await db
    .update(cabinetProjects)
    .set({
      previousVisitAt: sql`case when ${cabinetProjects.lastVisitAt} < now() - make_interval(secs => ${VISIT_GAP / 1000}) then ${cabinetProjects.lastVisitAt} else ${cabinetProjects.previousVisitAt} end`,
      lastVisitAt: sql`now()`,
      // Regarder un projet ne le fait pas avancer
      updatedAt: sql`${cabinetProjects.updatedAt}`,
    })
    .where(and(eq(cabinetProjects.id, id), eq(cabinetProjects.ownerId, userId)))
    .returning({ id: cabinetProjects.id });
  if (!seen) throw projectNotFound();
}

export async function addItem(db: Db, userId: string, id: string, input: ItemInput) {
  const added = await db.transaction(async (tx) => addOne(tx, assertWritable(await lockProject(tx, userId, id)), input));
  if (added && input.kind === 'order') trackServerEventInScope('projet_demande_rattachee', { etape: 'equip' });
  return { added, project: await getProject(db, userId, id) };
}

export async function removeItem(db: Db, userId: string, id: string, itemId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const p = assertWritable(await lockProject(tx, userId, id));
    const [gone] = await tx.delete(cabinetProjectItems).where(and(eq(cabinetProjectItems.id, itemId), eq(cabinetProjectItems.projectId, p.id))).returning({ step: cabinetProjectItems.step });
    if (!gone) throw itemMissing();
    await logProject(tx, p.id, 'element_retire', { actorId: userId, step: gone.step as Step });
  });
}

const ownLead = (tx: DbOrTx, userId: string, leadId: string) => tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.requesterId, userId))).for('update');
const leadMissing = () => AppError.notFound('Demande introuvable.');

export async function linkLead(db: Db, userId: string, id: string, leadId: string) {
  const etape = await db.transaction(async (tx) => {
    const p = assertWritable(await lockProject(tx, userId, id));
    const [lead] = await ownLead(tx, userId, leadId);
    if (!lead) throw leadMissing();
    return attachLead(tx, p, lead);
  });
  if (etape) trackServerEventInScope('projet_demande_rattachee', { etape });
  return getProject(db, userId, id);
}

export async function unlinkLead(db: Db, userId: string, id: string, leadId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const p = assertWritable(await lockProject(tx, userId, id));
    const [lead] = await ownLead(tx, userId, leadId);
    if (!lead || lead.cabinetProjectId !== p.id) throw leadMissing();
    await tx.update(leads).set({ cabinetProjectId: null, updatedAt: sql`${leads.updatedAt}` }).where(eq(leads.id, lead.id));
    await logProject(tx, p.id, 'demande_detachee', { actorId: userId, step: RUBRIC_STEP[lead.rubric]! });
  });
}

/**
 * Partage en lecture avec une structure dont le propriétaire est membre, ou fin du partage. Jamais un accord pour un partenaire.
 * Adhésions verrouillées avant le projet, comme un départ : partir au même instant ne laisse pas un partage derrière soi.
 */
export async function shareProject(db: Db, userId: string, id: string, organizationId: string | null) {
  await db.transaction(async (tx) => {
    if (organizationId && !(await lockMembers(tx, organizationId)).some((m) => m.userId === userId)) throw AppError.notFound('Structure introuvable.');
    const p = await lockProject(tx, userId, id);
    if (organizationId) assertWritable(p);
    if (p.sharedOrganizationId === organizationId) return;
    await tx.update(cabinetProjects).set({ sharedOrganizationId: organizationId }).where(eq(cabinetProjects.id, p.id));
    await logProject(tx, p.id, organizationId ? 'projet_partage' : 'partage_arrete', { actorId: userId });
  });
  return getProject(db, userId, id);
}

// ------------------------------------------------------------------ Export du compte

/** Tout ce que la personne a écrit dans ses projets ; les demandes liées sont citées, leur contenu est ailleurs dans l'export. */
export async function exportCabinetProjects(db: Db, userId: string) {
  const rows = await db.select().from(cabinetProjects).where(eq(cabinetProjects.ownerId, userId)).orderBy(desc(cabinetProjects.createdAt));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const steps = await db.select().from(cabinetProjectSteps).where(inArray(cabinetProjectSteps.projectId, ids));
  const items = await db.select().from(cabinetProjectItems).where(inArray(cabinetProjectItems.projectId, ids)).orderBy(asc(cabinetProjectItems.createdAt));
  const events = await db.select().from(cabinetProjectEvents).where(inArray(cabinetProjectEvents.projectId, ids)).orderBy(asc(cabinetProjectEvents.createdAt));
  const linked = await db.select({ projectId: leads.cabinetProjectId, reference: leads.reference }).from(leads).where(and(inArray(leads.cabinetProjectId, ids), eq(leads.requesterId, userId)));
  return rows.map(({ ownerId: _o, ...p }) => {
    const of = <T extends { projectId: string | null }>(list: T[]) => list.filter((x) => x.projectId === p.id).map(({ projectId: _p, ...x }) => x);
    return { ...p, steps: of(steps), items: of(items), requests: of(linked).map((l) => l.reference), history: of(events).map(({ actorId: _a, meta: _m, ...e }) => e) };
  });
}
