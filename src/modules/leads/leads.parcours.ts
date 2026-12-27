/**
 * Où en est une demande (décision du 27/12/2026) : une seule suite, lue telle quelle par le client (espace, projet de cabinet) et par l'équipe
 * (fiche CRM). Chaque étape faite vient d'un évènement enregistré, avec sa date et les noms concernés ; déplacer une carte n'en crée aucune.
 */
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { leadConsents, leadEvents, leads, leadStages, organizations, partners, projectEvents, projectForwards, projectQuotes, projectRequests, proProfiles, users } from '../../db/schema.js';
import { listDescriptions, listLabels } from '../content/content.service.js';
import { getSetting } from '../settings/settings.service.js';
import { LEAD_STEP_LABELS, LEAD_STEPS, NO_CALLBACK_TYPES, type LeadStep } from './leads.constants.js';
import { callbackBy } from './leads.promesse.js';

/** Ce qui est enregistré pour une demande. */
export type JourneyFacts = {
  createdAt: Date;
  firstContactAt: Date | null;
  closedAt: Date | null;
  /** Date limite du rappel promis ; nulle si aucun rappel n'est promis pour ce type de demande. */
  callbackBy: Date | null;
  /** Gestes de l'équipe sur cette demande (appel, message, étape ouverte, accord demandé, présentation à un professionnel). */
  teamActs: Date[];
  /** Accords demandés, encore sans réponse. */
  pending: { name: string; at: Date }[];
  consents: { name: string; organizationId: string | null; grantedAt: Date; withdrawnAt: Date | null }[];
  /** Envois notés par l'équipe, ou demande ouverte à un professionnel déjà accepté. */
  sent: { name: string | null; at: Date }[];
  /** Professionnels à qui le projet est présenté. */
  forwards: { name: string; organizationId: string; at: Date; declined: boolean; quotedAt: Date | null; chosen: boolean }[];
  /** L'équipe a noté une offre (étape « Devis / offre » atteinte et pas annulée depuis). */
  offerAt: Date | null;
  /** Demande d'aménagement ou de travaux : issue, et par qui. */
  request: { outcome: 'cancelled' | 'completed'; at: Date; byClient: boolean } | null;
};

export type JourneyStep = { key: LeadStep; state: 'done' | 'waiting' | 'next'; at: Date | null; names: string[] };
export type JourneyCore = { step: LeadStep; steps: JourneyStep[]; presentedTo: string[]; retained: string | null; cancelledBy: 'client' | 'team' | null; callbackBy: Date | null };

const first = (dates: Date[]) => (dates.length ? new Date(Math.min(...dates.map((d) => d.getTime()))) : null);
const unique = (names: (string | null)[]) => [...new Set(names.filter((n): n is string => !!n))];

/** Suite d'une demande. Sans base ni horloge : tout vient des faits. */
export function journeyOf(f: JourneyFacts): JourneyCore {
  // Accord et présentation au même professionnel : ses coordonnées se sont ouvertes au plus tard des deux, sauf accord déjà retiré
  const opened = f.forwards.flatMap((w) =>
    f.consents
      .filter((c) => c.organizationId === w.organizationId)
      .map((c) => ({ name: w.name, at: c.grantedAt > w.at ? c.grantedAt : w.at, until: c.withdrawnAt }))
      .filter((o) => !o.until || o.until > o.at),
  );
  const sent = [...f.sent, ...opened];
  const quotes = f.forwards.filter((w) => w.quotedAt);
  const closedAt = f.closedAt ?? f.request?.at ?? null;
  const granted = f.consents.filter((c) => !c.withdrawnAt);
  const waiting = !closedAt && f.pending.length > 0;

  const reached: Partial<Record<LeadStep, { at: Date | null; names?: (string | null)[]; waiting?: boolean }>> = {
    received: { at: f.createdAt },
    in_progress: { at: first([...(f.firstContactAt ? [f.firstContactAt] : []), ...f.teamActs]) },
    consent_requested: waiting ? { at: first(f.pending.map((p) => p.at)), names: f.pending.map((p) => p.name), waiting } : { at: first(granted.map((c) => c.grantedAt)), names: granted.map((c) => c.name) },
    transferred: { at: first(sent.map((s) => s.at)), names: sent.map((s) => s.name) },
    answered: { at: first([...quotes.map((q) => q.quotedAt!), ...(f.offerAt ? [f.offerAt] : [])]), names: quotes.map((q) => q.name) },
  };
  const end: LeadStep = f.request?.outcome === 'cancelled' ? 'cancelled' : 'closed';
  const open = (['received', 'in_progress', 'consent_requested', 'transferred', 'answered'] as const).map((key): JourneyStep => {
    const r = reached[key]!;
    return { key, state: r.at ? (r.waiting ? 'waiting' : 'done') : 'next', at: r.at, names: r.at ? unique(r.names ?? []) : [] };
  });
  const has = (key: LeadStep) => open.some((s) => s.key === key && s.state === 'done');
  const step: LeadStep = closedAt ? end : has('answered') ? 'answered' : has('transferred') ? 'transferred' : waiting ? 'consent_requested' : has('in_progress') ? 'in_progress' : 'received';
  return {
    step,
    // Close : ce qui n'a pas eu lieu n'aura pas lieu
    steps: [...(closedAt ? open.filter((s) => s.state === 'done') : open), { key: closedAt ? end : 'closed', state: closedAt ? 'done' : 'next', at: closedAt, names: [] }],
    presentedTo: unique(f.forwards.filter((w) => !w.declined).map((w) => w.name)),
    retained: f.forwards.find((w) => w.chosen)?.name ?? null,
    cancelledBy: closedAt && end === 'cancelled' ? (f.request!.byClient ? 'client' : 'team') : null,
    callbackBy: !f.firstContactAt && (step === 'received' || step === 'in_progress') ? f.callbackBy : null,
  };
}

/** Statut des sites d'avant le 27/12/2026 (cinq valeurs), déduit de l'étape. */
export const legacyStatus = (step: LeadStep) => (step === 'consent_requested' ? 'in_progress' : step === 'cancelled' ? 'closed' : step);

const metaText = (meta: unknown, key: string) => {
  const v = (meta as Record<string, unknown> | null)?.[key];
  return typeof v === 'string' && v ? v : null;
};
/** Notes automatiques qui sont un geste de l'équipe pour le client ; une note interne, un rappel ou une priorité n'en sont pas. */
const TEAM_NOTES = ['consent_requested', 'project_forwarded'];

export type Journey = Omit<JourneyCore, 'steps'> & { stepLabel: string; steps: (JourneyStep & { label: string; description: string })[] };

const LABELS = LEAD_STEP_LABELS as Record<string, string>;
const DESCRIPTIONS = Object.fromEntries(Object.entries(LEAD_STEPS).map(([k, [, d]]) => [k, d]));
/** Libellés de la table `statut.demande`, tels que l'équipe les a écrits. */
function labelled(j: JourneyCore): Journey {
  const labels = listLabels('statut.demande', LABELS);
  const hints = listDescriptions('statut.demande', DESCRIPTIONS);
  return { ...j, stepLabel: labels[j.step]!, steps: j.steps.map((s) => ({ ...s, label: labels[s.key]!, description: hints[s.key]! })) };
}

/** Suites de plusieurs demandes, en un nombre fixe de requêtes. Une à la fois : appelé aussi dans une transaction. */
export async function journeys(db: DbOrTx, ids: string[]): Promise<Map<string, Journey>> {
  if (!ids.length) return new Map();
  const hours = await getSetting(db, 'leads.responseHours');
  const rows = await db
    .select({ id: leads.id, type: leads.type, createdAt: leads.createdAt, firstContactAt: leads.firstContactAt, closedAt: leads.closedAt, requesterId: leads.requesterId, kind: leadStages.kind, position: leadStages.position })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .where(inArray(leads.id, ids));
  const stages = await db.select({ key: leadStages.key, kind: leadStages.kind, position: leadStages.position }).from(leadStages);
  const events = await db
    .select({ leadId: leadEvents.leadId, type: leadEvents.type, meta: leadEvents.meta, at: leadEvents.createdAt, team: sql<boolean>`coalesce(${users.kind} = 'staff', false)` })
    .from(leadEvents)
    .leftJoin(users, eq(users.id, leadEvents.actorId))
    .where(inArray(leadEvents.leadId, ids))
    .orderBy(asc(leadEvents.createdAt));
  const consents = await db
    .select({ leadId: leadConsents.leadId, partnerId: leadConsents.partnerId, name: leadConsents.partnerName, organizationId: partners.organizationId, grantedAt: leadConsents.grantedAt, withdrawnAt: leadConsents.withdrawnAt })
    .from(leadConsents)
    .innerJoin(partners, eq(partners.id, leadConsents.partnerId))
    .where(inArray(leadConsents.leadId, ids))
    .orderBy(asc(leadConsents.grantedAt));
  const asked = [...new Set(events.flatMap((e) => (metaText(e.meta, 'kind') === 'consent_requested' ? (metaText(e.meta, 'partnerId') ?? []) : [])))];
  const usable = new Set(asked.length ? (await db.select({ id: partners.id, active: partners.active }).from(partners).where(inArray(partners.id, asked))).filter((p) => p.active).map((p) => p.id) : []);
  const requests = await db
    .select({ id: projectRequests.id, leadId: projectRequests.leadId, status: projectRequests.status, chosen: projectRequests.chosenForwardId, updatedAt: projectRequests.updatedAt })
    .from(projectRequests)
    .where(inArray(projectRequests.leadId, ids));
  const requestIds = requests.map((r) => r.id);
  const forwards = requestIds.length
    ? await db
        .select({ id: projectForwards.id, requestId: projectForwards.requestId, name: organizations.name, organizationId: organizations.id, at: projectForwards.createdAt, status: projectForwards.status, quotedAt: projectQuotes.createdAt })
        .from(projectForwards)
        .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
        .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
        .leftJoin(projectQuotes, eq(projectQuotes.forwardId, projectForwards.id))
        .where(inArray(projectForwards.requestId, requestIds))
        .orderBy(asc(projectForwards.createdAt), asc(organizations.name))
    : [];
  const ends = requestIds.length
    ? await db.select({ requestId: projectEvents.requestId, type: projectEvents.type, actorId: projectEvents.actorId, at: projectEvents.createdAt }).from(projectEvents).where(inArray(projectEvents.requestId, requestIds)).orderBy(desc(projectEvents.createdAt))
    : [];

  const kindOf = new Map(stages.map((s) => [s.key, s.kind]));
  const offer = stages.find((s) => s.key === 'offer')?.position ?? Infinity;
  const out = new Map<string, Journey>();
  for (const l of rows) {
    const mine = events.filter((e) => e.leadId === l.id);
    const given = consents.filter((c) => c.leadId === l.id);
    const request = requests.find((r) => r.leadId === l.id);
    const outcome = request?.status === 'cancelled' || request?.status === 'completed' ? request.status : null;
    const last = outcome && ends.find((e) => e.requestId === request!.id && e.type === outcome);
    // Même règle que `pendingRequests` : partenaire toujours actif, sans accord en cours
    const pending = new Map<string, { name: string; at: Date }>();
    for (const e of mine) {
      const partnerId = metaText(e.meta, 'kind') === 'consent_requested' ? metaText(e.meta, 'partnerId') : null;
      if (partnerId && usable.has(partnerId) && !given.some((c) => c.partnerId === partnerId && !c.withdrawnAt)) pending.set(partnerId, { name: metaText(e.meta, 'partnerName') ?? '', at: e.at });
    }
    out.set(
      l.id,
      labelled(
        journeyOf({
          createdAt: l.createdAt,
          firstContactAt: l.firstContactAt,
          closedAt: l.kind === 'open' ? null : (l.closedAt ?? mine.at(-1)?.at ?? l.createdAt),
          callbackBy: l.firstContactAt || l.closedAt || NO_CALLBACK_TYPES.includes(l.type) ? null : callbackBy(l.createdAt, hours),
          teamActs: mine
            .filter((e) => e.team && (e.type === 'stage_changed' ? kindOf.get(metaText(e.meta, 'stage') ?? '') === 'open' && metaText(e.meta, 'stage') !== 'new' : e.type === 'note' ? TEAM_NOTES.includes(metaText(e.meta, 'kind') ?? '') : ['call', 'email', 'whatsapp', 'transferred_to_partner'].includes(e.type)))
            .map((e) => e.at),
          pending: [...pending.values()],
          consents: given,
          sent: mine.filter((e) => e.type === 'transferred_to_partner').map((e) => ({ name: metaText(e.meta, 'partnerName'), at: e.at })),
          forwards: forwards.filter((w) => w.requestId === request?.id).map((w) => ({ ...w, declined: w.status === 'declined', chosen: request!.chosen === w.id })),
          offerAt: l.kind !== 'open' || l.position >= offer ? (mine.find((e) => e.type === 'stage_changed' && metaText(e.meta, 'stage') === 'offer')?.at ?? null) : null,
          request: outcome ? { outcome, at: last?.at ?? request!.updatedAt, byClient: !!last && last.actorId !== null && last.actorId === l.requesterId } : null,
        }),
      ),
    );
  }
  return out;
}

export const journeyFor = async (db: DbOrTx, leadId: string): Promise<Journey> => (await journeys(db, [leadId])).get(leadId)!;

/** Date limite du rappel, donnée à l'envoi d'une demande. Nulle si l'équipe a déjà répondu (demande identique renvoyée). */
export async function promisedCallback(db: DbOrTx, lead: { createdAt: Date; firstContactAt?: Date | null }): Promise<Date | null> {
  return lead.firstContactAt ? null : callbackBy(lead.createdAt, await getSetting(db, 'leads.responseHours'));
}
