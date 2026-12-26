import type { Queue } from 'bullmq';
import { and, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import { isTest } from '../../config/env.js';
import type { Db } from '../../db/client.js';
import { leads, leadStages } from '../../db/schema.js';
import { FileProductrice } from '../../shared/jobs/producteur.js';
import { debutDuJour } from '../../shared/utils/businessHours.js';
import { logger } from '../../shared/utils/logger.js';
import { teamText } from '../notifications/notifications.service.js';
import { notifyTeam } from '../team-notifications/team-notifications.service.js';
import { dailyDigestEmail } from './leads.emails.js';
import type { LeadRubric as Rubric } from './leads.schema.js';

export const LEADS_QUEUE = 'leads';
export const LEADS_RECONTACT_JOB = 'leads-recontact';
export const LEADS_FOLLOW_UP_JOB = 'leads-follow-up';
const file = new FileProductrice(LEADS_QUEUE, { attempts: 5, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: 1000, removeOnFail: 5000 });

export const leadsQueue = (): Queue => file.get();

/**
 * Planifie le contrôle SLA à l'échéance (identifiant de job = lead : jamais deux contrôles). Redis indisponible : rien
 * n'est perdu, le balayage `sla-sweep` contrôle toutes les 15 minutes les demandes en retard.
 */
export async function scheduleSlaCheck(leadId: string, dueAt: Date): Promise<void> {
  if (isTest) return;
  try {
    await file.ajouter('sla-check', { leadId }, { jobId: `sla-${leadId}`, delay: Math.max(0, dueAt.getTime() - Date.now()) + 5_000 });
  } catch (err) {
    logger.error({ err, leadId }, 'Contrôle du délai non planifié : repris par le balayage des demandes en retard');
  }
}

/** Tâches récurrentes : résumé quotidien à 8 h (heure du Maroc), balayage SLA toutes les 15 min, annonces chaque nuit. */
export async function registerRecurringJobs(): Promise<void> {
  const q = leadsQueue();
  await q.upsertJobScheduler('daily-digest', { pattern: '0 8 * * *', tz: 'Africa/Casablanca' }, { name: 'daily-digest' });
  await q.upsertJobScheduler('sla-sweep', { every: 15 * 60 * 1000 }, { name: 'sla-sweep' });
  // Relances des leads perdus (motif « Relancer après N jours ») : échéance en base, balayage idempotent toutes les heures
  await q.upsertJobScheduler(LEADS_RECONTACT_JOB, { every: 60 * 60 * 1000 }, { name: LEADS_RECONTACT_JOB });
  // Rappels datés posés par l'équipe : annoncés une fois au responsable
  await q.upsertJobScheduler(LEADS_FOLLOW_UP_JOB, { every: 5 * 60 * 1000 }, { name: LEADS_FOLLOW_UP_JOB });
  // Alertes de recherches enregistrées : chaque jour à 7 h
  await q.upsertJobScheduler('search-alerts', { pattern: '0 7 * * *', tz: 'Africa/Casablanca' }, { name: 'search-alerts' });
  // Publication des pages programmées du CMS
  await q.upsertJobScheduler('cms-publish', { every: 5 * 60 * 1000 }, { name: 'cms-publish' });
  // Cycle de vie des annonces (rappels d'expiration, expiration) : chaque nuit à 3 h
  // Paiements en ligne abandonnés : expiration et stock rendu, toutes les 10 minutes
  await q.upsertJobScheduler('payments-expire', { every: 10 * 60 * 1000 }, { name: 'payments-expire' });
  await q.upsertJobScheduler('listing-lifecycle', { pattern: '0 3 * * *', tz: 'Africa/Casablanca' }, { name: 'listing-lifecycle' });
  // Fin des mises en avant « À la une » échues ou dont l'annonce n'est plus en ligne : toutes les heures
  await q.upsertJobScheduler('promotions-expire', { every: 60 * 60 * 1000 }, { name: 'promotions-expire' });
  // Career : relance des recruteurs (candidatures sans réponse), chaque jour à 9 h
  await q.upsertJobScheduler('career-reminders', { pattern: '0 9 * * *', tz: 'Africa/Casablanca' }, { name: 'career-reminders' });
  // Affectation des annonces aux quartiers (filet de sécurité du déclencheur) : chaque nuit à 3 h 30
  await q.upsertJobScheduler('geo-reassign', { pattern: '30 3 * * *', tz: 'Africa/Casablanca' }, { name: 'geo-reassign' });
}

export async function closeLeadsQueue(): Promise<void> {
  await file.fermer();
}

/** Résumé quotidien envoyé à l'équipe (leads de la veille, ouverts, en retard). */
export async function sendDailyDigest(db: Db, now = new Date()): Promise<number> {
  // Journée du Maroc, comme la date affichée (A06-14)
  const end = debutDuJour(now, 'Africa/Casablanca');
  const start = debutDuJour(now, 'Africa/Casablanca', -1);
  const byRubric = (await db
    .select({ rubric: leads.rubric, n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.isExample, false), gte(leads.createdAt, start), lt(leads.createdAt, end)))
    .groupBy(leads.rubric)) as { rubric: Rubric; n: number }[];
  const [open] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(leads)
    .innerJoin(leadStages, eq(leadStages.id, leads.stageId))
    .where(and(eq(leadStages.kind, 'open'), eq(leads.isExample, false)));
  const overdue = await db
    .select({ id: leads.id, reference: leads.reference })
    .from(leads)
    .where(and(eq(leads.isExample, false), isNull(leads.firstContactAt), isNull(leads.closedAt), lt(leads.slaDueAt, now)))
    .limit(30);
  const mail = await dailyDigestEmail(db, {
    date: new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Africa/Casablanca' }).format(start),
    total: byRubric.reduce((s, r) => s + r.n, 0),
    byRubric,
    open: open?.n ?? 0,
    overdue,
  });
  const total = byRubric.reduce((sum, r) => sum + r.n, 0);
  const result = await notifyTeam(db, 'daily_summary', {
    ...(await teamText(db, 'equipe.resume_quotidien', { date: new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Africa/Casablanca' }).format(start), total, ouverts: open?.n ?? 0, retard: overdue.length })),
    link: '/crm',
    payload: { total, open: open?.n ?? 0, overdue: overdue.length },
    email: { ...mail, tag: 'daily_digest' },
  });
  return result.emails;
}
