import { randomInt } from 'node:crypto';
import { listLabels, refreshContentCache, textOf } from '../content/content.service.js';
import { and, arrayOverlaps, asc, desc, eq, exists, gt, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { leadEvents, leadLostReasons, leadRoutingRules, leads, leadStages, organizations, projectRequests, staffGrants, staffRoleMembers, staffRoles, users, type Lead } from '../../db/schema.js';
import { panneBase } from '../../db/panne.js';
import { envoyerInscrits, inscrireMail, type Mail } from '../../shared/email/mailer.js';
import { guestLeadAckEmail, leadAckEmail, leadAlertEmail, leadEscalationEmail, leadRecontactEmail } from './leads.emails.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { addBusinessMinutes } from '../../shared/utils/businessHours.js';
import { mailTeam, notifyTeam, recordTeamEvent } from '../team-notifications/team-notifications.service.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, PLATFORM, userRef } from '../authz/authz.service.js';
import { notifText, notify, teamText } from '../notifications/notifications.service.js';
import { publishingOrganization } from '../organizations/organizations.members.js';
import { getSetting } from '../settings/settings.service.js';
import { scheduleSlaCheck } from './leads.jobs.js';
import { LEAD_TYPE_LABELS, RUBRIC_LABELS, type CreateLeadInput, type LeadRubric as Rubric, type StageInput } from './leads.schema.js';
import { listDocuments } from '../documents/documents.service.js';
import { activeConsents, askHolder, assertConsented, consentLink, consentsOf, ensurePartner, grantConsents, resolveShare, withdrawConsents, type Share } from '../consents/consents.service.js';
import { attachLead, lockOpenProject } from '../projets/projets.attach.js';
import { env } from '../../config/env.js';
import { businessMinutesSql, firstResponses, partnerResponses, RESPONSE_MIN_SAMPLE, summarizeResponses, toDate } from './leads.response.js';
import { trackServerEventInScope } from '../stats/stats.collect.js';
import { closedRequest, isClosed, projectForLead, syncProject } from '../designbuild/designbuild.lien.js';
import { projectForStaff } from '../projets/projets.service.js';
import { journeyFor, journeys, legacyStatus, promisedCallback } from './leads.parcours.js';
import { NO_CALLBACK_TYPES } from './leads.constants.js';
import { callbackBy as promisedBy } from './leads.promesse.js';
import { closingReason, financeDetail, followUpFilters, leadHistory, NO_FOLLOW_UP, recontactDate } from './leads.suivi.js';

export { recontactDate } from './leads.suivi.js';

const leadRef = (id: string) => `lead:${id}`;

function newReference(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[randomInt(0, alphabet.length)];
  return `WSL-${new Date().getFullYear()}-${s}`;
}

/** Étape d'arrivée des demandes, même masquée du pipeline : une demande n'est jamais refusée pour un réglage (A10-1). */
async function firstStage(db: DbOrTx) {
  const [stage] = await db.select().from(leadStages).where(eq(leadStages.key, 'new'));
  if (!stage) throw new Error('Étape « new » absente (migration 0002)');
  return stage;
}

async function stageByKey(db: DbOrTx, key: string) {
  const [stage] = await db.select().from(leadStages).where(and(eq(leadStages.key, key), eq(leadStages.active, true)));
  if (!stage) throw AppError.badRequest('UNKNOWN_STAGE', 'Étape inconnue.');
  return stage;
}

/** Relations qui donnent `can_manage_leads` (authz/model.fga). */
const SALES_RELATIONS = ['sales', 'super_admin'];

/**
 * Parmi `ids`, ceux qui peuvent recevoir une demande : comptes de l'équipe actifs, commerciaux (droit direct ou rôle
 * personnalisé). Lu en base, miroir des droits OpenFGA : aucun appel réseau dans la transaction de création.
 * Comptes verrouillés en partage : une désactivation ou un changement de rôle simultané attend l'attribution, puis libère la demande
 * (R8, T9). Droits lus après le verrou : ce sont ceux d'après le changement attendu.
 */
export async function activeSales(tx: DbOrTx, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  await tx.select({ id: users.id }).from(users).where(inArray(users.id, ids)).orderBy(asc(users.id)).for('share');
  const direct = tx.select({ x: sql`1` }).from(staffGrants).where(and(eq(staffGrants.userId, users.id), inArray(staffGrants.relation, SALES_RELATIONS)));
  const byRole = tx
    .select({ x: sql`1` })
    .from(staffRoleMembers)
    .innerJoin(staffRoles, eq(staffRoles.id, staffRoleMembers.roleId))
    .where(and(eq(staffRoleMembers.userId, users.id), arrayOverlaps(staffRoles.relations, SALES_RELATIONS)));
  const rows = await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.kind, 'staff'), eq(users.status, 'active'), or(exists(direct), exists(byRole))));
  return new Set(rows.map((r) => r.id));
}

/**
 * Attribution automatique : tour de rôle dans la première règle qui a une personne valable (ville exacte avant règle
 * générale, puis priorité). Aucune : null, la demande reste à attribuer (A06-2).
 */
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
    .orderBy(sql`(${leadRoutingRules.city} is null)`, asc(leadRoutingRules.priority), asc(leadRoutingRules.id))
    .for('update');
  const valid = await activeSales(tx, [...new Set(rules.flatMap((r) => r.assigneeIds))]);
  for (const rule of rules) {
    for (let i = 0; i < rule.assigneeIds.length; i++) {
      const assignee = rule.assigneeIds[(rule.cursor + i) % rule.assigneeIds.length]!;
      if (!valid.has(assignee)) continue;
      await tx.update(leadRoutingRules).set({ cursor: rule.cursor + i + 1 }).where(eq(leadRoutingRules.id, rule.id));
      return assignee;
    }
  }
  return null;
}

/** Compte de l'équipe désactivé : ses demandes ouvertes reviennent « à attribuer » (reprises par l'automatisation lead_routing). */
export async function releaseLeads(tx: DbOrTx, userId: string, actorId: string, reason: 'account_disabled' | 'access_removed' = 'account_disabled'): Promise<number> {
  const released = await tx.update(leads).set({ assigneeId: null }).where(and(eq(leads.assigneeId, userId), isNull(leads.closedAt))).returning({ id: leads.id });
  if (!released.length) return 0;
  await tx.insert(leadEvents).values(released.map((l) => ({ leadId: l.id, type: 'assigned' as const, actorId, meta: { from: userId, to: null, reason } })));
  // OpenFGA refuse plus de 100 droits par écriture
  for (let i = 0; i < released.length; i += 100) await enqueueTuples(tx, { deletes: released.slice(i, i + 100).map((l) => ({ user: userRef(userId), relation: 'assignee', object: leadRef(l.id) })) });
  return released.length;
}

/**
 * Accès modifiés : ceux de `before` (droit commercial avant le changement) qui ne l'ont plus rendent leurs demandes ouvertes. Une demande
 * confiée à la main à quelqu'un qui n'a jamais eu ce droit lui reste.
 */
export async function releaseLostSales(tx: DbOrTx, before: Set<string>, actorId: string): Promise<void> {
  const ids = [...before].sort();
  const valid = await activeSales(tx, ids);
  for (const id of ids) if (!valid.has(id)) await releaseLeads(tx, id, actorId, 'access_removed');
}

/**
 * Demande de cession : au nom de qui, vérifié et nommé pour l'équipe, qui le reprend en créant l'annonce. Ces clés ne sont jamais
 * reprises de ce qu'envoie le navigateur. Sans choix (ancien site, visiteur), rien n'est écrit : l'équipe le demande.
 */
export async function saleData(db: Db, userId: string | null, sent: Record<string, unknown>, organizationId: string | null | undefined): Promise<Record<string, unknown>> {
  const { onBehalfOf: _b, organizationId: _i, organizationName: _n, ...data } = sent;
  if (organizationId === undefined || !userId) return data;
  if (organizationId === null) return { ...data, onBehalfOf: 'self' };
  await publishingOrganization(db, userId, organizationId, true);
  const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, organizationId));
  return { ...data, onBehalfOf: 'organization', organizationId, organizationName: org!.name };
}

/** Rôle relu dans la transaction de la demande : retiré entre-temps, la demande n'est pas enregistrée au nom de la structure. */
export const assertSellsFor = async (tx: DbOrTx, userId: string, organizationId: string): Promise<void> => void (await publishingOrganization(tx, userId, organizationId, true));

/** Coordonnées d'un visiteur sans compte. */
export type GuestContact = { name: string; email: string; phone: string };

type LeadInput = Omit<CreateLeadInput, 'rubric'> & { rubric: Rubric };
type LeadOptions = {
  ownerId?: string;
  silentAck?: boolean;
  /** Structures acceptées dès le formulaire (professionnels souhaités) : accord nommé, comme un partenaire coché. */
  shareWith?: { organizationId: string; consentVersion: string }[] | undefined;
  /**
   * Doublons (A06-6) : `false` pour un parcours qui a sa propre règle d'unicité ; ou une condition sur la demande retrouvée.
   * Sans objet avec `silentAck` (commande, inscription : chacune est un fait distinct).
   */
  repeat?: false | ((tx: DbOrTx, previous: Lead) => Promise<boolean>);
  /** Dossier lié à la demande, écrit dans la même transaction : s'il échoue, ni demande ni e-mail (A06-9). Pas appelé pour un doublon. */
  within?: (tx: DbOrTx, lead: Lead) => Promise<void>;
};

/**
 * Demande identique encore ouverte et récente (réglage `leads.duplicateWindowHours`, 24 h) : la nouvelle la rejoint, avec un
 * événement et une notification au responsable, au lieu d'ouvrir un second dossier. Même personne, rubrique, type, objet,
 * ville et données ; sans objet désigné, même message aussi. Un visiteur ne rejoint que ce qui a été envoyé sans compte avec
 * exactement les mêmes coordonnées, jamais la demande du titulaire de l'adresse.
 *
 * Consentement au partage (R5) : le dernier choix compte. Case décochée au nouvel envoi : l'accord donné avant est retiré, avec une
 * trace, et chacun est prévenu. Case cochée : l'accord s'ajoute pour un compte connecté ; un visiteur, dont l'identité n'est pas
 * vérifiée, ne peut pas en ajouter un à une demande existante : une nouvelle s'ouvre. S'il alterne la case, au-delà de deux demandes
 * ouvertes la dernière est rejointe sans enregistrer l'accord, que le commercial confirme (S4).
 * La demande n'est verrouillée qu'une fois choisie : en créer une verrouille d'abord les commerciaux, comme une désactivation (S8).
 */
type Envoye = { general: boolean; partners: string[] };
/**
 * Accords cochés par le visiteur dans ses envois pour cette demande, enregistrés ou non. À l'adresse d'un compte, rien n'est accordé : le
 * doublon se décide quand même sur ce qu'il a ENVOYÉ, sinon une référence rendue ou non dirait que l'adresse a un compte.
 */
async function envoyes(tx: DbOrTx, l: Lead, held: boolean): Promise<Envoye> {
  const [e] = held ? await tx.select({ envoye: sql<Envoye>`${leadEvents.meta}->'sent'` }).from(leadEvents).where(and(eq(leadEvents.leadId, l.id), sql`${leadEvents.meta} ? 'sent'`)).orderBy(desc(leadEvents.createdAt)).limit(1) : [];
  return e?.envoye ?? { general: !!l.partnerConsentAt, partners: (await activeConsents(tx, l.id)).map((c) => c.partnerId) };
}

async function joinRepeated(tx: DbOrTx, who: string | GuestContact, input: LeadInput, share: Share, held: boolean, hours: number, accept?: (tx: DbOrTx, previous: Lead) => Promise<boolean>): Promise<Lead | null> {
  // Deux envois simultanés : le second attend la validation du premier, puis le retrouve
  const key = JSON.stringify([who, input.rubric, input.type, input.subjectType, input.subjectId]);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wisal.lead:${key}`}, 0))`);
  const same = (column: SQLWrapper, value: string | undefined) => sql`${column} is not distinct from ${value ?? null}`;
  const similar = await tx
    .select()
    .from(leads)
    .where(
      and(
        typeof who === 'string' ? and(eq(leads.requesterId, who), isNull(leads.guestEmail)) : and(eq(leads.guestEmail, who.email), eq(leads.guestName, who.name), eq(leads.guestPhone, who.phone)),
        eq(leads.rubric, input.rubric),
        eq(leads.type, input.type),
        same(leads.subjectType, input.subjectType),
        input.subjectId ? eq(leads.subjectId, input.subjectId) : same(leads.message, input.message),
        same(leads.city, input.city),
        sql`${leads.data} = ${JSON.stringify(input.data ?? {})}::jsonb`,
        isNull(leads.closedAt),
        gt(leads.createdAt, new Date(Date.now() - hours * 3600_000)),
      ),
    )
    .orderBy(desc(leads.createdAt))
    .limit(10);
  const open: Lead[] = [];
  for (const l of similar) if (!accept || (await accept(tx, l))) open.push(l);
  const wanted = share?.partners ?? [];
  const unverified = typeof who !== 'string' && (input.partnerConsent || wanted.length > 0);
  // Accords demandés déjà donnés : rien à ajouter
  const covered = new Set<string>();
  if (unverified)
    for (const l of open) {
      const given = await envoyes(tx, l, held);
      if ((!input.partnerConsent || given.general) && wanted.every((p) => given.partners.includes(p.id))) covered.add(l.id);
    }
  const chosen = (unverified && open.find((l) => covered.has(l.id))) || open[0];
  const toConfirm = unverified && !!chosen && !covered.has(chosen.id);
  if (!chosen || (toConfirm && open.length < 2)) return null;
  const [previous] = await tx.select().from(leads).where(and(eq(leads.id, chosen.id), isNull(leads.closedAt))).for('update');
  // Relu : `accept` retient aussi le dossier lié à la demande choisie
  if (!previous || (accept && !(await accept(tx, previous)))) return null;
  if (held) {
    // Adresse d'un compte : un visiteur n'y ajoute ni n'y retire aucun accord, seul ce qu'il a coché est noté
    const avant = await envoyes(tx, previous, held);
    const sent: Envoye = { general: input.partnerConsent && !toConfirm, partners: !share ? avant.partners : wanted.map((p) => p.id).filter((id) => !toConfirm || avant.partners.includes(id)) };
    await tx.insert(leadEvents).values({ leadId: previous.id, type: 'note', body: input.message ?? null, meta: { kind: 'repeated_request', sent }, createdAt: sql`clock_timestamp()` });
    if (previous.assigneeId) await notify(tx, { userId: previous.assigneeId, type: 'lead.repeated', ...(await notifText(tx, 'lead_repete', { reference: previous.reference })), link: `/crm/leads/${previous.id}` });
    return previous;
  }
  const consentAt = input.partnerConsent && !toConfirm ? (previous.partnerConsentAt ?? new Date()) : null;
  const withdrawn = input.partnerConsent ? null : previous.partnerConsentAt;
  if (consentAt !== previous.partnerConsentAt) await tx.update(leads).set({ partnerConsentAt: consentAt }).where(eq(leads.id, previous.id));
  const by = { origin: 'form' as const, userId: typeof who === 'string' ? who : null };
  // Accords nommés : ceux du dernier envoi. Formulaire qui n'en parle pas (ancien site) : inchangés
  const granted = share && !toConfirm ? await grantConsents(tx, previous, share, by) : [];
  const dropped = share ? (await activeConsents(tx, previous.id)).filter((c) => !wanted.some((p) => p.id === c.partnerId)).map((c) => c.partnerId) : [];
  const named = await withdrawConsents(tx, { ...previous, assigneeId: null }, by, dropped);
  await tx.insert(leadEvents).values({ leadId: previous.id, type: 'note', actorId: typeof who === 'string' ? who : null, body: input.message ?? null, meta: { kind: 'repeated_request', partnerConsent: input.partnerConsent, ...(withdrawn ? { consentWithdrawn: withdrawn.toISOString() } : {}), ...(toConfirm ? { consentToConfirm: true } : {}) } });
  const { reference } = previous;
  const [type, text] = withdrawn || named
    ? (['lead.consent_withdrawn', 'lead_accord_retire'] as const)
    : toConfirm
      ? (['lead.consent_to_confirm', 'lead_accord_a_confirmer'] as const)
      : granted.length
        ? (['lead.consent_given', 'lead_accord_donne'] as const)
        : (['lead.repeated', 'lead_repete'] as const);
  if (previous.assigneeId) await notify(tx, { userId: previous.assigneeId, type, ...(await notifText(tx, text, { reference })), link: `/crm/leads/${previous.id}` });
  if ((withdrawn || named) && previous.requesterId) await notify(tx, { userId: previous.requesterId, type: 'lead.consent_withdrawn', ...(await notifText(tx, 'demande_accord_retire', { reference })), link: '/espace/demandes' });
  return { ...previous, partnerConsentAt: consentAt };
}

/**
 * Création d'un lead. Le demandeur est soit un compte (identifiant), soit un visiteur sans compte.
 * Un visiteur dont l'email correspond à un compte existant est rattaché à ce compte (sans connexion
 * et sans le révéler dans la réponse) ; sinon le lead sera rattaché à son inscription.
 */
/**
 * Accord coché par un visiteur à l'adresse d'un compte existant (E1) : rien ne prouve que c'est le titulaire. Il n'est pas enregistré, le
 * titulaire le trouve dans son espace et décide. L'équipe lit les coordonnées saisies, jamais celles du compte.
 *
 * `opts.silentAck` : pas d'accusé de réception « demande reçue » au demandeur, quand le parcours d'origine envoie déjà
 * son propre e-mail (commande Fournitures, inscription Academy) : un seul e-mail par action (admin-13).
 */
export async function createLead(db: Db, who: string | GuestContact, input: LeadInput, opts: LeadOptions = {}): Promise<Lead> {
  const guest = typeof who === 'string' ? null : { ...who, email: who.email.trim().toLowerCase() };
  let requester: { id: string; email: string; firstName: string; lastName: string } | null = null;
  let held = false;
  if (typeof who === 'string') {
    const [u] = await db.select().from(users).where(eq(users.id, who));
    if (!u) throw AppError.unauthorized();
    requester = u;
  } else {
    const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${guest!.email}`);
    // Compte existant (hors annonceur lui-même) : la demande apparaîtra dans son espace
    // Adresse non confirmée : la demande sera rattachée à la confirmation (`attachGuestLeads`), pas avant (S7)
    if (u && u.status === 'active' && u.id !== opts.ownerId) requester = u;
    held = Boolean(u);
  }
  const requesterId = requester?.id ?? null;
  const displayName = guest?.name ?? `${requester!.firstName} ${requester!.lastName}`.trim();

  const slaMinutes = (await getSetting(db, 'leads.slaMinutes'))[input.rubric] ?? 240;
  const hours = await getSetting(db, 'leads.businessHours');
  const alertAt = addBusinessMinutes(new Date(), slaMinutes, hours);
  // Jamais après l'heure promise au client : les deux écrans donnaient des heures différentes pour la même demande (27/12/2026)
  const promisedAt = NO_CALLBACK_TYPES.includes(input.type) ? null : promisedBy(new Date(), await getSetting(db, 'leads.responseHours'));
  const slaDueAt = promisedAt && promisedAt < alertAt ? promisedAt : alertAt;

  const repeatHours = opts.silentAck || opts.repeat === false ? 0 : await getSetting(db, 'leads.duplicateWindowHours');

  for (const o of opts.shareWith ?? []) await ensurePartner(db, o.organizationId);

  const contact = { name: displayName, email: guest?.email ?? requester!.email, phone: guest?.phone ?? null };
  const { lead, repeated, inscrites, etape } = await db.transaction(async (tx) => {
    // Compte supprimé depuis sa lecture : son nom et son adresse ne sont pas réécrits après l'effacement
    if (!guest) {
      const [u] = await tx.select({ supprime: users.deletionRequestedAt }).from(users).where(eq(users.id, requesterId!)).for('share');
      if (!u || u.supprime) throw AppError.unauthorized();
    }
    // Verrouillé avant la demande. Pas de compte, pas le sien ou archivé : 404, rien n'est créé
    const project = input.cabinetProjectId ? await lockOpenProject(tx, guest ? null : requesterId, input.cabinetProjectId) : null;
    const share = await resolveShare(tx, input.rubric, input, opts.shareWith);
    const previous = repeatHours ? await joinRepeated(tx, guest ?? requesterId!, input, share, held, repeatHours, opts.repeat || undefined) : null;
    if (previous) return { lead: previous, repeated: true, inscrites: null, etape: project && (await attachLead(tx, project, previous)) };
    const stage = await firstStage(tx);
    const assigneeId = await routeAssignee(tx, input.rubric, input.city);
    const [created] = await tx
      .insert(leads)
      .values({
        reference: newReference(),
        rubric: input.rubric,
        type: input.type,
        requesterId,
        guestName: guest?.name ?? null,
        guestEmail: guest?.email ?? null,
        guestPhone: guest?.phone ?? null,
        subjectType: input.subjectType ?? null,
        subjectId: input.subjectId ?? null,
        city: input.city ?? null,
        message: input.message ?? null,
        data: input.data,
        source: input.source,
        stageId: stage.id,
        assigneeId,
        partnerConsentAt: input.partnerConsent && !held ? new Date() : null,
        slaDueAt,
      })
      .returning();
    const l = created!;
    await tx.insert(leadEvents).values({ leadId: l.id, type: 'created', actorId: guest ? null : requesterId, meta: guest ? { guest: true, ...(held ? { sent: { general: input.partnerConsent, partners: share?.partners.map((p) => p.id) ?? [] } satisfies Envoye } : {}) } : {} });
    if (assigneeId) {
      await tx.insert(leadEvents).values({ leadId: l.id, type: 'assigned', meta: { assigneeId, auto: true } });
      await notify(tx, {
        userId: assigneeId,
        type: 'lead.assigned',
        ...(await notifText(tx, requesterId ? 'lead_nouveau' : 'lead_nouveau_invite', { reference: l.reference, rubrique: input.rubric, nom: displayName })),
        link: `/crm/leads/${l.id}`,
      });
    }
    if (requesterId) {
      await notify(tx, {
        userId: requesterId,
        type: 'lead.received',
        ...(await notifText(tx, 'demande_recue', { reference: l.reference })),
        link: `/espace/demandes`,
      });
    }
    await enqueueTuples(tx, {
      writes: [
        { user: PLATFORM, relation: 'platform', object: leadRef(l.id) },
        ...(requesterId ? [{ user: userRef(requesterId), relation: 'requester', object: leadRef(l.id) }] : []),
        ...(assigneeId ? [{ user: userRef(assigneeId), relation: 'assignee', object: leadRef(l.id) }] : []),
      ],
    });
    if (share && held) await askHolder(tx, l, share);
    else if (share) await grantConsents(tx, { ...l, assigneeId }, share, { origin: 'form', userId: typeof who === 'string' ? who : null });
    await opts.within?.(tx, l);
    const etape = project && (await attachLead(tx, project, l));
    return { lead: l, repeated: false, etape, inscrites: await inscrireSuites(tx, l, requester, contact, opts.silentAck ?? false) };
  });
  if (etape) trackServerEventInScope('projet_demande_rattachee', { etape });
  // Déjà accusée, signalée à l'équipe et comptée la première fois
  if (repeated) return lead;

  // Après validation de la transaction : emails et contrôle SLA planifié
  await afterLeadCreated(db, lead, requester, contact, inscrites!);
  // Mesure d'audience : toute demande (toutes rubriques et routes), sans aucune donnée du demandeur
  trackServerEventInScope('demande_envoyee', { rubrique: lead.rubric, type: lead.type, invite: !requesterId });
  return lead;
}

type Demandeur = { id: string; email: string; firstName: string } | null;
type Contact = { name: string; email: string; phone: string | null };
type Inscrites = { accuse: Mail | null; alerte: Awaited<ReturnType<typeof recordTeamEvent>> | null };

/**
 * Accusé et alerte de l'équipe écrits avec la demande : API arrêtée ou base coupée juste après la validation, l'accusé part du journal
 * (emails.reprise.ts) et l'équipe voit la demande dans ses notifications. Chacun dans son point de reprise : un modèle d'e-mail en erreur ne
 * fait pas perdre la demande.
 */
async function inscrireSuites(tx: DbOrTx, lead: Lead, requester: Demandeur, contact: Contact, silentAck: boolean): Promise<Inscrites> {
  const essayer = <T>(suite: string, faire: (sp: DbOrTx) => Promise<T>): Promise<T | null> =>
    tx.transaction(faire).catch((err: unknown) => {
      // Base coupée : la demande n'est pas enregistrée non plus, la personne reçoit 503
      if (panneBase(err)) throw err;
      logger.error({ err, leadId: lead.id, suite }, 'Suites de création du lead');
      return null;
    });
  return {
    // Sans accusé : le parcours d'origine a déjà confirmé par e-mail (commande, inscription)
    accuse: silentAck ? null : await essayer('accuse', (sp) => acknowledgeLead(sp, lead, requester, contact)),
    alerte: await essayer('equipe', async (sp) => recordTeamEvent(sp, 'new_lead', await teamEvent(sp, lead, !!requester, contact))),
  };
}

/** Trois suites indépendantes : l'échec de l'une ne prive ni le demandeur ni l'équipe des autres (A06-4). Ne lève jamais. */
async function afterLeadCreated(db: Db, lead: Lead, requester: Demandeur, contact: Contact, { accuse, alerte }: Inscrites): Promise<void> {
  const suites = { accuse: () => envoyerInscrits(accuse ? [accuse] : []), equipe: async () => alerte && mailLeadAlert(db, lead, !!requester, contact, alerte), delai: () => scheduleSlaCheck(lead.id, lead.slaDueAt) };
  for (const [suite, run] of Object.entries(suites)) await run().catch((err: unknown) => logger.error({ err, leadId: lead.id, suite }, 'Suites de création du lead'));
}

async function acknowledgeLead(tx: DbOrTx, lead: Lead, requester: Demandeur, contact: Contact): Promise<Mail | null> {
  const callbackBy = await promisedCallback(tx, lead);
  if (requester) return inscrireMail(tx, { to: requester.email, ...(await leadAckEmail(tx, { firstName: requester.firstName, reference: lead.reference, rubric: lead.rubric, callbackBy })), tag: 'lead_ack', userId: requester.id });
  // Visiteur sans compte : accusé de réception + invitation à créer un compte pour suivre la demande
  const link = `${env.WEB_URL}/inscription`;
  return inscrireMail(tx, { to: contact.email, ...(await guestLeadAckEmail(tx, { name: contact.name, reference: lead.reference, rubric: lead.rubric, link, consentLink: consentLink(lead) ?? '', callbackBy })), tag: 'guest_lead_ack', userId: null });
}

const teamEvent = async (tx: DbOrTx, lead: Lead, hasAccount: boolean, contact: Contact) => ({
  ...(await teamText(tx, hasAccount ? 'equipe.nouveau_lead' : 'equipe.nouveau_lead_invite', { rubrique: RUBRIC_LABELS[lead.rubric], reference: lead.reference, nom: contact.name })),
  link: `/crm/leads/${lead.id}`,
  payload: { leadId: lead.id, reference: lead.reference, rubric: lead.rubric, hasAccount },
});

async function mailLeadAlert(db: Db, lead: Lead, hasAccount: boolean, contact: Contact, alerte: NonNullable<Inscrites['alerte']>) {
  const extra: string[] = [];
  if (lead.assigneeId) {
    const [a] = await db.select({ email: users.email }).from(users).where(eq(users.id, lead.assigneeId));
    if (a) extra.push(a.email);
  }
  await mailTeam(db, 'new_lead', alerte, {
    email: { ...(await leadAlertEmail(db, { reference: lead.reference, rubric: lead.rubric, leadId: lead.id, slaDueAt: lead.slaDueAt, contact, hasAccount })), tag: 'lead_alert' },
    extraRecipients: extra,
  });
}

/**
 * À l'activation d'un compte (email confirmé ou inscription Google) : les demandes faites sans compte
 * avec la même adresse rejoignent son espace. Renvoie le nombre de demandes rattachées.
 */
export async function attachGuestLeads(tx: DbOrTx, user: { id: string; email: string }): Promise<number> {
  const attached = await tx
    .update(leads)
    .set({ requesterId: user.id })
    .where(and(isNull(leads.requesterId), eq(leads.guestEmail, user.email.trim().toLowerCase())))
    .returning({ id: leads.id });
  if (attached.length) {
    await enqueueTuples(tx, { writes: attached.map((l) => ({ user: userRef(user.id), relation: 'requester', object: leadRef(l.id) })) });
  }
  return attached.length;
}

/**
 * Étape du pipeline créée ou modifiée. Une étape dont le code dépend (`is_system`) ou qui contient des demandes ouvertes ne se
 * désactive pas : les demandes seraient refusées ou disparaîtraient du pipeline (A10-1). Le type (ouverte, gagnée, perdue)
 * d'une étape existante ne change jamais.
 */
export async function upsertStage(db: Db, input: StageInput, actorId: string) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(leadStages).where(eq(leadStages.key, input.key)).for('update');
    if (current?.active && !input.active) {
      if (current.isSystem) throw AppError.conflict('STAGE_REQUIRED', 'Cette étape est indispensable au fonctionnement du CRM : elle ne peut pas être désactivée. Vous pouvez la renommer.');
      const [busy] = await tx.select({ id: leads.id }).from(leads).where(and(eq(leads.stageId, current.id), isNull(leads.closedAt))).limit(1);
      if (busy) throw AppError.conflict('STAGE_IN_USE', 'Des demandes ouvertes sont à cette étape : déplacez-les avant de la désactiver.');
    }
    const { label, position, active, countsAsContact } = input;
    const [row] = await tx.insert(leadStages).values(input).onConflictDoUpdate({ target: leadStages.key, set: { label, position, active, countsAsContact } }).returning();
    await audit(tx, { actorId, action: 'crm.stage_upserted', targetType: 'lead_stage', targetId: row!.id, meta: input });
    return row!;
  });
}

/** Geste déjà enregistré (double clic, réponse perdue) : dernier changement d'étape identique, motif, note et partenaire compris. */
async function sameStageChange(tx: DbOrTx, leadId: string, input: { partnerId?: string | undefined; lostReason?: string | undefined; note?: string | undefined }): Promise<boolean> {
  const [last] = await tx.select({ body: leadEvents.body, meta: leadEvents.meta }).from(leadEvents).where(and(eq(leadEvents.leadId, leadId), eq(leadEvents.type, 'stage_changed'))).orderBy(desc(leadEvents.createdAt)).limit(1);
  const meta = (last?.meta ?? {}) as { partnerId?: string; lostReason?: string | null };
  return (last?.body ?? null) === (input.note ?? null) && (meta.lostReason ?? null) === (input.lostReason ?? null) && (!input.partnerId || meta.partnerId === input.partnerId);
}

/** Changement d'étape (glisser-déposer du pipeline). « Perdu » exige un motif. */
export async function changeStage(
  db: Db,
  input: { leadId: string; stage: string; partnerId?: string | undefined; seenStage?: string | undefined; lostReason?: string | undefined; note?: string | undefined; actorId: string; assignedOnly?: boolean },
) {
  return db.transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).for('update');
    if (!lead) throw AppError.notFound('Lead introuvable.');
    // Demande confiée à quelqu'un d'autre pendant le geste : relu sous le verrou, comme les autres écritures de la fiche
    if (input.assignedOnly && lead.assigneeId !== input.actorId) throw AppError.forbidden();
    const [target] = await tx.select({ id: leadStages.id }).from(leadStages).where(eq(leadStages.key, input.stage));
    if (target?.id === lead.stageId && (await sameStageChange(tx, lead.id, input))) return lead;
    // Étape affichée à l'écran au moment du geste (facultative) : une autre personne a pu déplacer la demande depuis (A10-9)
    if (input.seenStage) {
      const [current] = await tx.select({ key: leadStages.key }).from(leadStages).where(eq(leadStages.id, lead.stageId));
      if (current?.key !== input.seenStage) throw AppError.conflict('STAGE_CHANGED', 'Cette demande a changé d’étape depuis son affichage : rechargez la page.');
    }
    const stage = await stageByKey(tx, input.stage);
    // Aucune transmission, ni l'étape qui l'annonce au demandeur, sans son accord pour ce partenaire (A01-14, A06-1)
    const partner = stage.key === 'transferred' ? await assertConsented(tx, lead.id, input.partnerId) : null;
    let lostReasonId: string | null = null;
    let recontactAfterDays: number | null = null;
    if (stage.kind === 'lost') {
      const reason = await closingReason(tx, input.lostReason);
      lostReasonId = reason.id;
      recontactAfterDays = reason.recontactAfterDays;
    }
    // Aménagement et travaux : la demande du praticien suit, dans la même transaction
    await syncProject(tx, lead, stage.kind, input.actorId);
    const now = new Date();
    // Relance programmée : J+N pour un motif « Relancer après N jours » ; tout autre changement d'étape l'annule
    const recontactAt = recontactDate(now, recontactAfterDays);
    const [updated] = await tx
      .update(leads)
      .set({
        stageId: stage.id,
        lostReasonId,
        firstContactAt: lead.firstContactAt ?? (stage.countsAsContact ? now : null),
        closedAt: stage.kind === 'open' ? null : now,
        recontactAt,
        ...(stage.kind === 'open' ? {} : NO_FOLLOW_UP),
      })
      .where(eq(leads.id, lead.id))
      .returning();
    await tx.insert(leadEvents).values({
      leadId: lead.id,
      type: 'stage_changed',
      actorId: input.actorId,
      body: input.note ?? null,
      meta: { from: lead.stageId, to: stage.id, stage: stage.key, lostReason: input.lostReason ?? null, ...(partner ? { partnerId: partner.partnerId, partnerName: partner.partnerName } : {}), ...(recontactAt ? { recontactAt: recontactAt.toISOString() } : {}) },
    });
    return updated!;
  });
}

export async function assignLead(db: Db, input: { leadId: string; assigneeId: string | null; seenAssigneeId?: string | null | undefined; actorId: string }) {
  return db.transaction(async (tx) => {
    // Compte verrouillé avant la demande, dans l'ordre de la désactivation : elle attend, puis libère la demande (S2)
    // Tout membre actif de l'équipe : sans droit commercial, il ne voit que cette demande (décision du 17/12/2026)
    const [assignee] = input.assigneeId ? await tx.select({ kind: users.kind, status: users.status }).from(users).where(eq(users.id, input.assigneeId)).for('share') : [];
    const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).for('update');
    if (!lead) throw AppError.notFound('Lead introuvable.');
    if (input.assigneeId && (assignee?.kind !== 'staff' || assignee.status !== 'active')) throw AppError.badRequest('INVALID_ASSIGNEE', 'Le lead doit être attribué à un membre de l’équipe Wisal.');
    // Même responsable (geste rejoué) : ni historique, ni notification, ni changement de droits
    if (lead.assigneeId === input.assigneeId) return lead;
    // Deux personnes attribuent en même temps : la seconde apprend que quelqu'un suit déjà la demande, au lieu de la reprendre sans le savoir
    if (input.seenAssigneeId !== undefined && input.seenAssigneeId !== lead.assigneeId) throw AppError.conflict('ASSIGNEE_CHANGED', 'Le responsable de cette demande a changé depuis son affichage : rechargez la page.');
    const [updated] = await tx.update(leads).set({ assigneeId: input.assigneeId }).where(eq(leads.id, lead.id)).returning();
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'assigned', actorId: input.actorId, meta: { from: lead.assigneeId, to: input.assigneeId } });
    await enqueueTuples(tx, {
      deletes: lead.assigneeId ? [{ user: userRef(lead.assigneeId), relation: 'assignee', object: leadRef(lead.id) }] : [],
      writes: input.assigneeId ? [{ user: userRef(input.assigneeId), relation: 'assignee', object: leadRef(lead.id) }] : [],
    });
    if (input.assigneeId && input.assigneeId !== input.actorId) {
      await notify(tx, { userId: input.assigneeId, type: 'lead.assigned', ...(await notifText(tx, 'lead_attribue', { reference: lead.reference })), link: `/crm/leads/${lead.id}` });
    }
    return updated!;
  });
}

/**
 * Rattrapage de l'attribution (automatisation « Répartition automatique des leads ») : un lead resté sans commercial
 * (aucune règle à sa création, règle ajoutée depuis) est attribué en tour de rôle. Renvoie le commercial, ou null.
 */
export async function autoAssignLead(db: Db, leadId: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update');
    if (!lead || lead.assigneeId || lead.closedAt) return null;
    const assigneeId = await routeAssignee(tx, lead.rubric, lead.city ?? undefined);
    if (!assigneeId) return null;
    await tx.update(leads).set({ assigneeId }).where(eq(leads.id, lead.id));
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'assigned', actorId: null, meta: { from: null, to: assigneeId, auto: true } });
    await enqueueTuples(tx, { writes: [{ user: userRef(assigneeId), relation: 'assignee', object: leadRef(lead.id) }] });
    await notify(tx, { userId: assigneeId, type: 'lead.assigned', ...(await notifText(tx, 'lead_attribue', { reference: lead.reference })), link: `/crm/leads/${lead.id}` });
    return assigneeId;
  });
}

/** Activité (note, appel, email, WhatsApp, transmission). Un échange avec le praticien arrête le chrono SLA. */
export async function addActivity(db: Db, input: { leadId: string; type: 'note' | 'call' | 'email' | 'whatsapp' | 'transferred_to_partner'; body: string; partnerId?: string | undefined; actorId: string; assignedOnly?: boolean }) {
  return db.transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).for('update');
    if (!lead) throw AppError.notFound('Lead introuvable.');
    if (input.assignedOnly && lead.assigneeId !== input.actorId) throw AppError.forbidden();
    const partner = input.type === 'transferred_to_partner' ? await assertConsented(tx, lead.id, input.partnerId) : null;
    const [event] = await tx.insert(leadEvents).values({ leadId: lead.id, type: input.type, actorId: input.actorId, body: input.body, ...(partner ? { meta: { partnerId: partner.partnerId, partnerName: partner.partnerName } } : {}) }).returning();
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
  isExample: leads.isExample,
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
  /** Relance programmée d'un lead perdu (null sinon). */
  recontactAt: leads.recontactAt,
  /** Rappel daté et priorité d'une demande ouverte. */
  followUpAt: leads.followUpAt,
  followUpNote: leads.followUpNote,
  priority: leads.priority,
  createdAt: leads.createdAt,
  requester: { id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone },
  guest: { name: leads.guestName, email: leads.guestEmail, phone: leads.guestPhone },
};

type Coordonnees = { name: string | null; email: string | null; phone: string | null };
/**
 * Coordonnées à utiliser par l'équipe : celles saisies dans le formulaire (`form`), qui font foi même si l'adresse est celle d'un compte ;
 * sinon celles du compte connecté (`account`).
 */
function crmContact({ guest: g, requester: u }: { guest: Coordonnees | null; requester: { firstName: string; lastName: string; email: string; phone: string | null } | null }) {
  if (g && (g.name || g.email || g.phone)) return { ...g, source: 'form' as const };
  return u ? { name: `${u.firstName} ${u.lastName}`.trim(), email: u.email, phone: u.phone, source: 'account' as const } : null;
}

/**
 * Champs additifs du délai de première réponse (décision du 22/12/2026, voir leads.response.ts) :
 * `firstResponseAt` (première réponse appel / e-mail / WhatsApp de l'équipe), `firstResponseMinutes` (minutes ouvrées
 * depuis la création) et `firstResponseOnTime` (dans l'objectif du réglage `leads.responseHours`), null sans réponse.
 */
function withResponse<T extends { firstResponseAt: Date | string | null; firstResponseMinutes: number | null }>(row: T, targetMinutes: number) {
  return {
    ...row,
    firstResponseAt: toDate(row.firstResponseAt),
    firstResponseOnTime: row.firstResponseMinutes == null ? null : row.firstResponseMinutes <= targetMinutes,
  };
}

/** Tri de la liste du CRM : par date de création (défaut) ou par délai de première réponse (leads sans réponse en dernier). */
export type LeadSort = 'created_desc' | 'first_response_asc' | 'first_response_desc';

export async function listLeads(
  db: Db,
  f: { stage?: string; rubric?: Rubric; assignee?: string; overdue?: boolean; q?: string; label?: string; sort?: LeadSort; followUp?: 'due' | 'planned'; priority?: number; limit: number; offset: number },
  restrictToAssignee?: string,
) {
  const hours = await getSetting(db, 'leads.responseHours');
  const fr = firstResponses(db);
  const minutes = businessMinutesSql(leads.createdAt, fr.at, hours);
  const where: SQL[] = followUpFilters(f);
  if (restrictToAssignee) where.push(eq(leads.assigneeId, restrictToAssignee));
  if (f.stage) where.push(eq(leadStages.key, f.stage));
  if (f.rubric) where.push(eq(leads.rubric, f.rubric));
  if (f.assignee === 'none') where.push(isNull(leads.assigneeId));
  else if (f.assignee) where.push(eq(leads.assigneeId, f.assignee));
  if (f.label) where.push(sql`exists (select 1 from crm_label_links cl where cl.lead_id = ${leads.id} and cl.label_id = ${f.label}::uuid)`);
  if (f.overdue) where.push(and(isNull(leads.firstContactAt), isNull(leads.closedAt), lt(leads.slaDueAt, new Date()))!);
  if (f.q) {
    const like = `%${likeEscape(f.q)}%`;
    where.push(or(ilike(leads.reference, like), ilike(users.lastName, like), ilike(users.email, like), ilike(users.phone, like), ilike(leads.guestName, like), ilike(leads.guestEmail, like), ilike(leads.guestPhone, like))!);
  }
  const cond = where.length ? and(...where) : undefined;
  const bySort =
    f.sort === 'first_response_asc' ? [sql`${minutes} asc nulls last`]
    : f.sort === 'first_response_desc' ? [sql`${minutes} desc nulls last`]
    : [];
  const rows = await db
    .select({ ...leadColumns, firstResponseAt: fr.at, firstResponseMinutes: minutes })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .leftJoin(users, eq(users.id, leads.requesterId))
    .leftJoin(fr, eq(fr.leadId, leads.id))
    .where(cond)
    // Identifiant en dernier critère : ordre stable d'une page à l'autre (« Charger plus » sans doublon ni trou)
    .orderBy(...bySort, desc(leads.createdAt), desc(leads.id))
    .limit(f.limit)
    .offset(f.offset);
  // Total avec les mêmes filtres (mêmes jointures : le filtre d'étape et la recherche portent sur les tables jointes)
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .leftJoin(users, eq(users.id, leads.requesterId))
    .where(cond);
  return { items: rows.map((r) => ({ ...withResponse(r, hours.targetMinutes), contact: crmContact(r) })), total: count?.n ?? 0 };
}

/** `files` : droit d'ouvrir les pièces du projet (droit CRM). */
export async function getLead(db: Db, leadId: string, files = true) {
  const hours = await getSetting(db, 'leads.responseHours');
  const fr = firstResponses(db);
  const [found] = await db
    .select({
      ...leadColumns,
      message: leads.message,
      data: leads.data,
      source: leads.source,
      partnerConsentAt: leads.partnerConsentAt,
      lostReasonId: leads.lostReasonId,
      requesterId: leads.requesterId,
      cabinetProjectId: leads.cabinetProjectId,
      firstResponseAt: fr.at,
      firstResponseMinutes: businessMinutesSql(leads.createdAt, fr.at, hours),
    })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .leftJoin(users, eq(users.id, leads.requesterId))
    .leftJoin(fr, eq(fr.leadId, leads.id))
    .where(eq(leads.id, leadId));
  if (!found) throw AppError.notFound('Lead introuvable.');
  const { requesterId, cabinetProjectId, ...row } = found;
  const { generalConsentAt: _g, ...accords } = await consentsOf(db, row);
  const projectRequest = await projectForLead(db, leadId, files);
  return {
    ...withResponse(row, hours.targetMinutes),
    contact: crmContact(row),
    ...accords,
    events: await leadHistory(db, { id: leadId, requesterId }),
    projectRequest,
    /** Où en est la demande, telle que le client la lit. */
    journey: await journeyFor(db, leadId),
    /** Fiche ouverte dans le CRM (relance automatique), demande d'aménagement du praticien toujours close : « Rouvrir la demande ». */
    clientRequestClosed: !row.closedAt && projectRequest !== null && isClosed(projectRequest.status),
    cabinetProject: cabinetProjectId ? await projectForStaff(db, cabinetProjectId) : null,
  };
}

/** Vue praticien : ses demandes avec un statut simple. */
export function leadTitle(r: { rubric: Rubric; type: string; data: unknown }) {
  const d = (r.data ?? {}) as { listingTitle?: unknown; products?: { name?: unknown }[]; title?: unknown };
  const label = listLabels('option.type_demande', LEAD_TYPE_LABELS)[r.type] ?? textOf('api.demande.titre_rubrique', { rubrique: RUBRIC_LABELS[r.rubric] });
  const subject =
    typeof d.listingTitle === 'string' ? d.listingTitle
    : Array.isArray(d.products) && typeof d.products[0]?.name === 'string' ? d.products[0].name + (d.products.length > 1 ? ` (+${d.products.length - 1})` : '')
    : typeof d.title === 'string' ? d.title
    : null;
  return subject ? `${label} — ${subject}`.slice(0, 200) : label;
}

/**
 * Données de la demande montrées au demandeur (détail de la demande, export du compte) : jamais les identifiants internes
 * (annonceur, vendeur), ni le prix d'une cession que le cédant a masqué. Sans indicateur (demandes d'avant le 23/12/2026),
 * le prix est traité comme masqué.
 */
export function publicLeadData(data: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = { ...((data ?? {}) as Record<string, unknown>) };
  delete out.ownerId;
  if (out.askingPriceVisible !== true) delete out.askingPrice;
  delete out.askingPriceVisible;
  if (Array.isArray(out.products)) out.products = (out.products as Record<string, unknown>[]).map((p) => ({ id: p.id, name: p.name, brand: p.brand }));
  return out;
}

/**
 * Données d'une demande envoyées par le navigateur : le prix d'une cession n'y est jamais repris, seul le serveur l'écrit
 * (« Financer cette reprise »). Sinon, une demande recopiée avec un prix deviné rejoindrait la vraie (`joinRepeated`, même
 * référence) seulement quand le prix est juste : le prix masqué se devinerait par essais.
 */
export function clientLeadData(sent: Record<string, unknown>): Record<string, unknown> {
  const { askingPrice: _p, askingPriceVisible: _v, ...data } = sent;
  return data;
}

export async function listMyLeads(db: Db, requesterId: string) {
  const rows = await db
    .select({ id: leads.id, reference: leads.reference, rubric: leads.rubric, type: leads.type, data: leads.data, createdAt: leads.createdAt })
    .from(leads)
    .where(eq(leads.requesterId, requesterId))
    .orderBy(desc(leads.createdAt));
  const suites = await journeys(db, rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id,
    reference: r.reference,
    rubric: r.rubric,
    rubricLabel: RUBRIC_LABELS[r.rubric],
    type: r.type,
    title: leadTitle(r),
    createdAt: r.createdAt,
    status: legacyStatus(suites.get(r.id)!.step),
    /** Étape de la suite commune au client et à l'équipe, et son libellé. */
    step: suites.get(r.id)!.step,
    stepLabel: suites.get(r.id)!.stepLabel,
    callbackBy: suites.get(r.id)!.callbackBy,
    /** L'équipe attend sa réponse pour transmettre la demande à un partenaire. */
    consentAsked: suites.get(r.id)!.steps.some((s) => s.state === 'waiting'),
  }));
}

/** Détail d'une demande pour son auteur (espace personnel). */
export async function getMyLead(db: Db, requesterId: string, id: string) {
  const [r] = await db
    .select({ l: leads, requestId: projectRequests.id })
    .from(leads)
    .leftJoin(projectRequests, eq(projectRequests.leadId, leads.id))
    .where(and(eq(leads.id, id), eq(leads.requesterId, requesterId)));
  if (!r) throw AppError.notFound('Demande introuvable.');
  const l = r.l;
  const journey = await journeyFor(db, l.id);
  const status = legacyStatus(journey.step);
  return {
    id: l.id,
    reference: l.reference,
    rubric: l.rubric,
    rubricLabel: RUBRIC_LABELS[l.rubric],
    type: l.type,
    title: leadTitle(l),
    status,
    journey,
    /** Demande d'aménagement ou de travaux : page où comparer les propositions et accepter un professionnel. */
    projectRequestId: r.requestId,
    city: l.city,
    message: l.message,
    data: l.rubric === 'finance' ? financeDetail(publicLeadData(l.data)) : publicLeadData(l.data),
    createdAt: l.createdAt,
    firstContactAt: l.firstContactAt,
    closedAt: l.closedAt,
    documents: await listDocuments(db, 'lead', l.id),
    // Pièces complémentaires : demandes de financement encore ouvertes
    canAddDocuments: l.rubric === 'finance' && status !== 'closed',
    ...(await consentsOf(db, l)),
  };
}

/**
 * Indicateurs du tableau de bord CRM : demandes créées dans la période, hors exemples. Définitions : docs/rubriques/statistiques.md.
 * « Premier contact » = premier appel, e-mail ou WhatsApp enregistré par l'équipe ; une carte déplacée ne compte pas.
 */
export async function leadStats(db: Db, from: Date, to: Date) {
  const range = and(eq(leads.isExample, false), gte(leads.createdAt, from), lte(leads.createdAt, to));
  const fr = firstResponses(db);
  const [totals] = await db
    .select({
      total: sql<number>`count(*)::int`,
      slaOk: sql<number>`count(*) filter (where ${fr.at} <= ${leads.slaDueAt})::int`,
      // Base du taux « rappel dans le délai » (admin-06) : demandes contactées + demandes dont l'échéance est passée sans
      // contact (sauf celles clôturées avant l'échéance). Avant : seules les contactées, d'où « 100 % » avec 68 en retard.
      slaBase: sql<number>`count(*) filter (where ${fr.at} is not null or (${leads.slaDueAt} < now() and not (${leads.closedAt} is not null and ${leads.closedAt} <= ${leads.slaDueAt})))::int`,
      avgFirstContactMin: sql<number | null>`round(avg(${businessMinutesSql(leads.createdAt, fr.at, await getSetting(db, 'leads.responseHours'))}))::int`,
      overdue: sql<number>`count(*) filter (where ${leads.firstContactAt} is null and ${leads.closedAt} is null and ${leads.slaDueAt} < now())::int`,
    })
    .from(leads)
    .leftJoin(fr, eq(fr.leadId, leads.id))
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
    slaRate: t.slaBase ? Math.round((t.slaOk / t.slaBase) * 100) : null,
    conversionRate: conv!.closedCounted ? Math.round((conv!.won / conv!.closedCounted) * 100) : null,
    byRubric,
    bySource,
    byAssignee,
    // Délai de première réponse en heures ouvrées (ajout rétrocompatible du 22/12/2026)
    firstResponse: await firstResponseStats(db, from, to),
    partnerResponses: await partnerResponses(db, from, to),
  };
}

/**
 * Délai de première réponse des leads créés sur la période : global, par rubrique et par source (même source que
 * `bySource` : `utmSource`, sinon « direct »). Calcul des délais en SQL, médiane / centile / part en mémoire
 * (voir summarizeResponses).
 */
export async function firstResponseStats(db: Db, from: Date, to: Date) {
  const hours = await getSetting(db, 'leads.responseHours');
  const fr = firstResponses(db);
  const rows = await db
    .select({
      rubric: leads.rubric,
      source: sql<string>`coalesce(${leads.source}->>'utmSource', 'direct')`,
      minutes: businessMinutesSql(leads.createdAt, fr.at, hours),
      // Temps ouvré déjà écoulé, seulement pour un lead encore ouvert et sans réponse
      elapsed: businessMinutesSql(leads.createdAt, sql`(case when ${fr.at} is null and ${leads.closedAt} is null then now() end)`, hours),
    })
    .from(leads)
    .leftJoin(fr, eq(fr.leadId, leads.id))
    .where(and(eq(leads.isExample, false), gte(leads.createdAt, from), lte(leads.createdAt, to)));
  const group = <K extends string>(key: (r: (typeof rows)[number]) => K) => {
    const m = new Map<K, typeof rows>();
    // Ajout au tableau en place : le recopier à chaque demande figeait l'API plusieurs secondes sur une longue période
    for (const r of rows) {
      const k = key(r);
      const deja = m.get(k);
      if (deja) deja.push(r);
      else m.set(k, [r]);
    }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  };
  return {
    targetMinutes: hours.targetMinutes,
    minSample: RESPONSE_MIN_SAMPLE,
    hours: { days: hours.days, timeZone: hours.timeZone },
    ...summarizeResponses(rows, hours.targetMinutes),
    byRubric: group((r) => r.rubric).map(([rubric, rs]) => ({ rubric, ...summarizeResponses(rs, hours.targetMinutes) })),
    bySource: group((r) => r.source).map(([source, rs]) => ({ source, ...summarizeResponses(rs, hours.targetMinutes) })),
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
      await notify(tx, { userId: lead.assigneeId, type: 'lead.sla', ...(await notifText(tx, 'lead_delai', { reference: lead.reference })), link: `/crm/leads/${lead.id}` });
    }
    // Alerte interne et marquage ensemble : jamais de demande « escaladée » que l'équipe n'a pas vue (A06-16)
    const alert = await recordTeamEvent(tx, 'overdue_callback', {
      ...(await teamText(tx, 'equipe.lead_delai', { reference: lead.reference, rubrique: RUBRIC_LABELS[lead.rubric] })),
      link: `/crm/leads/${lead.id}`,
      payload: { leadId: lead.id, reference: lead.reference, rubric: lead.rubric },
    });
    return { lead, alert };
  });
  if (!escalated) return false;
  const { lead, alert } = escalated;
  // L'alerte est au centre de notifications ; la tâche ne reviendra pas pour l'e-mail, l'essai est donc répété ici (A09-7)
  for (let essai = 1; ; essai++) {
    try {
      await mailTeam(db, 'overdue_callback', alert, { email: { ...(await leadEscalationEmail(db, { reference: lead.reference, leadId: lead.id, rubric: lead.rubric })), tag: 'lead_sla' } });
      return true;
    } catch (err) {
      if (essai >= 3) throw err;
      logger.warn({ err, leadId: lead.id, essai }, 'Alerte de délai dépassé : nouvel essai');
      await new Promise((r) => setTimeout(r, essai * 1000));
    }
  }
}

/** Étape où revient un lead relancé : « Contacté », ou à défaut la première étape ouverte active. */
async function recontactStage(tx: DbOrTx) {
  const [contacted] = await tx.select().from(leadStages).where(and(eq(leadStages.key, 'contacted'), eq(leadStages.active, true), eq(leadStages.kind, 'open')));
  if (contacted) return contacted;
  const [first] = await tx.select().from(leadStages).where(and(eq(leadStages.kind, 'open'), eq(leadStages.active, true))).orderBy(asc(leadStages.position)).limit(1);
  return first ?? null;
}

/**
 * Relance d'un lead perdu arrivée à échéance (décision du 22/12/2026) : le lead revient à l'étape « Contacté »
 * (rouvert, motif de perte effacé), un événement `recontact_due` est ajouté à son historique, son commercial est
 * notifié (cloche) et l'équipe aussi (centre de notifications, catégorie « Rappels en retard »).
 * Idempotent : ligne verrouillée, échéance relue et effacée dans la même transaction ; un lead qui a changé d'étape
 * entre-temps n'a plus d'échéance (changeStage l'efface) et n'est donc jamais relancé.
 */
export async function recontactLead(db: Db, leadId: string, now = new Date()): Promise<boolean> {
  const done = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ lead: leads, kind: leadStages.kind, reason: leadLostReasons.label })
      .from(leads)
      .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
      .leftJoin(leadLostReasons, eq(leadLostReasons.id, leads.lostReasonId))
      .where(eq(leads.id, leadId))
      .for('update', { of: leads });
    const dueAt = row?.lead.recontactAt;
    if (!row || !dueAt || dueAt > now) return null;
    const lead = row.lead;
    const closed = await closedRequest(tx, lead);
    const stage = row.kind === 'lost' && closed !== 'client' ? await recontactStage(tx) : null;
    if (!stage) {
      // Lead sorti de « Perdu » sans passer par le CRM, demande annulée par son auteur (ou aucune étape ouverte) : l'échéance n'a plus d'objet
      await tx.update(leads).set({ recontactAt: null }).where(eq(leads.id, lead.id));
      return null;
    }
    await tx.update(leads).set({ stageId: stage.id, lostReasonId: null, closedAt: null, recontactAt: null }).where(eq(leads.id, lead.id));
    const reason = row.reason ?? '';
    await refreshContentCache(tx);
    // Relance pour l'équipe seulement : la demande d'aménagement reste close, coordonnées fermées, jusqu'à « Rouvrir la demande »
    const reste = closed ? textOf('historique.crm.relance_close') : null;
    await tx.insert(leadEvents).values({
      leadId: lead.id,
      type: 'recontact_due',
      actorId: null,
      body: reste,
      meta: { ...(closed ? { clientRequestClosed: true } : {}), from: lead.stageId, to: stage.id, stage: stage.key, lostReasonId: lead.lostReasonId, reason, dueAt: dueAt.toISOString() },
    });
    if (lead.assigneeId) {
      const avis = await notifText(tx, 'lead_relance', { reference: lead.reference, motif: reason });
      await notify(tx, { userId: lead.assigneeId, type: 'lead.recontact', title: avis.title, body: [avis.body, reste].filter(Boolean).join(' '), link: `/crm/leads/${lead.id}` });
    }
    return { lead, reason };
  });
  if (!done) return false;
  const { lead, reason } = done;
  const extra: string[] = [];
  if (lead.assigneeId) {
    const [a] = await db.select({ email: users.email }).from(users).where(and(eq(users.id, lead.assigneeId), eq(users.status, 'active')));
    if (a) extra.push(a.email);
  }
  await notifyTeam(db, 'overdue_callback', {
    ...(await teamText(db, 'equipe.lead_relance', { reference: lead.reference, rubrique: RUBRIC_LABELS[lead.rubric], motif: reason })),
    link: `/crm/leads/${lead.id}`,
    payload: { leadId: lead.id, reference: lead.reference, rubric: lead.rubric, recontact: true },
    email: { ...(await leadRecontactEmail(db, { reference: lead.reference, rubric: lead.rubric, leadId: lead.id, reason })), tag: 'lead_recontact' },
    extraRecipients: extra,
  });
  return true;
}

/** Balayage des relances échues (tâche BullMQ `leads-recontact`, toutes les heures). Renvoie le nombre de leads rouverts. */
export async function runDueRecontacts(db: Db, now = new Date()): Promise<number> {
  const due = await db.select({ id: leads.id }).from(leads).where(lte(leads.recontactAt, now)).orderBy(asc(leads.recontactAt)).limit(200);
  let n = 0;
  for (const { id } of due) {
    try {
      if (await recontactLead(db, id, now)) n++;
    } catch (err) {
      // Un lead en erreur ne bloque pas les autres ; son échéance reste en place pour le prochain passage
      logger.error({ err, leadId: id }, 'Relance d’un lead perdu');
    }
  }
  return n;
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

/**
 * Membres de l'équipe qui peuvent recevoir des demandes (admin-03) : comptes équipe actifs ayant le droit CRM
 * (`can_manage_leads` : rôle commercial, rôle personnalisé qui l'inclut, ou super admin). Sert au sélecteur
 * « Responsable » et aux règles d'attribution automatique ; aucune autre donnée que le nom, l'e-mail et les rôles.
 */
export async function salesAssignees(db: DbOrTx) {
  const staff = await db
    .select({ id: users.id, email: users.email, firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(and(eq(users.kind, 'staff'), eq(users.status, 'active')))
    .orderBy(asc(users.firstName), asc(users.lastName));
  const grants = staff.length ? await db.select().from(staffGrants).where(inArray(staffGrants.userId, staff.map((s) => s.id))) : [];
  const allowed = await Promise.all(staff.map((s) => check(s.id, 'can_manage_leads', PLATFORM)));
  return staff
    .filter((_s, i) => allowed[i])
    .map((s) => ({ id: s.id, name: [s.firstName, s.lastName].filter(Boolean).join(' ') || s.email, email: s.email, relations: grants.filter((g) => g.userId === s.id).map((g) => g.relation) }));
}

/** Règle d'attribution valide (admin-15) : destinataires commerciaux uniquement, pas de règle identique active. */
export async function assertRoutingRule(db: DbOrTx, rule: { rubric: string; city: string | null; assigneeIds: string[] }, exceptId?: string) {
  const sales = new Set((await salesAssignees(db)).map((s) => s.id));
  if (rule.assigneeIds.some((id) => !sales.has(id))) throw AppError.badRequest('INVALID_ASSIGNEE', 'Chaque destinataire doit être un membre commercial de l’équipe Wisal.');
  const same = await db.select().from(leadRoutingRules).where(eq(leadRoutingRules.rubric, rule.rubric as never));
  const key = (ids: string[]) => [...new Set(ids)].sort().join(',');
  const city = (c: string | null) => (c ?? '').trim().toLowerCase();
  const dup = same.find((r) => r.id !== exceptId && r.active && city(r.city) === city(rule.city) && key(r.assigneeIds) === key(rule.assigneeIds));
  if (dup) throw AppError.conflict('DUPLICATE_RULE', 'Une règle identique existe déjà (même rubrique, même ville, mêmes destinataires).');
}

export async function staffIdsExist(db: DbOrTx, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const rows = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.kind, 'staff')));
  return rows.length === new Set(ids).size;
}
