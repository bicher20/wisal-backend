/**
 * Tâches récurrentes de la file `leads` : table des traitements et planifications (exécutées par src/worker.ts).
 * Ajouter une tâche : son traitement dans TACHES et sa planification dans un `registerXxxJobs`.
 */
import { UnrecoverableError } from 'bullmq';
import type { Db } from './db/client.js';
import { ACADEMY_REMINDERS_JOB, registerAcademyJobs } from './modules/academy/academy.jobs.js';
import { expireUnpaidRegistrations } from './modules/academy/academy.payments.js';
import { runReminders } from './modules/academy/academy.service.js';
import { CONTENT_TRASH_PURGE_JOB, registerContentJobs } from './modules/admin-content/admin-content.jobs.js';
import { purgeExpiredTrash } from './modules/admin-content/admin-content.service.js';
import { runAlerts } from './modules/alerts/alerts.service.js';
import { AUTOMATION_JOBS, registerAutomationJobs } from './modules/automations/automations.jobs.js';
import { runCadence } from './modules/automations/automations.service.js';
import { runApplicationReminders } from './modules/career/career.service.js';
import { publishScheduled } from './modules/cms/cms.service.js';
import { EMAILS_MAINTENANCE_JOB, EMAILS_RECONCILE_JOB, registerEmailJobs } from './modules/emails/emails.jobs.js';
import { reconcilierEmails } from './modules/emails/emails.reprise.js';
import { emailsMaintenance } from './modules/emails/emails.service.js';
import { reassignNeighborhoods } from './modules/geo/geo.service.js';
import { LEADS_FOLLOW_UP_JOB, LEADS_RECONTACT_JOB, leadsQueue, registerRecurringJobs, sendDailyDigest } from './modules/leads/leads.jobs.js';
import { checkSla, overdueLeadIds, runDueRecontacts } from './modules/leads/leads.service.js';
import { runDueFollowUps } from './modules/leads/leads.suivi.js';
import { runListingLifecycle } from './modules/listings/listings.service.js';
import { AUDIT_RETENTION_JOB, CLES_ENVOI_JOB, DB_VACUUM_JOB, registerMaintenanceJobs } from './modules/maintenance/maintenance.jobs.js';
import { purgeExpiredAudit, vacuumAnalyze } from './modules/maintenance/maintenance.service.js';
import { expireAbandonedPayments } from './modules/payments/payments.service.js';
import { endStalePromotions } from './modules/promotions/promotions.service.js';
import { purgeAudience, registerStatsJobs, STATS_RETENTION_JOB } from './modules/stats/stats.jobs.js';
import { balayerGenerations, registerVisuelsJobs, VISUELS_BALAYAGE_JOB } from './modules/visuels/visuels.reprise.js';
import { purgerClesEnvoi } from './shared/envoi-unique.js';
import { getEmailQueue } from './shared/jobs/queues.js';
import { logger } from './shared/utils/logger.js';

/** Preuve que le consommateur de la file `leads` avance (src/modules/health/worker.temoin.ts). */
export const BATTEMENT_JOB = 'battement';

type Traitement = (db: Db, data: { leadId?: string }) => Promise<unknown>;

/**
 * Exécute chaque étape même si une précédente échoue, puis lève la première erreur : la tâche est reprise par la file et
 * reste visible en échec. Les traitements appelés sont idempotents.
 */
export async function toutes(nom: string, etapes: (() => Promise<unknown>)[]): Promise<unknown[]> {
  const erreurs: unknown[] = [];
  const resultats: unknown[] = [];
  for (const etape of etapes) {
    try {
      resultats.push(await etape());
    } catch (err) {
      erreurs.push(err);
      logger.error({ err, tache: nom }, 'Élément en erreur : les suivants sont traités');
    }
  }
  if (erreurs.length) throw erreurs[0];
  return resultats;
}

export const TACHES: Record<string, Traitement> = {
  'sla-check': async (db, { leadId }) => (leadId ? checkSla(db, leadId) : undefined),
  'sla-sweep': async (db) => toutes('sla-sweep', (await overdueLeadIds(db)).map((id) => () => checkSla(db, id))),
  [LEADS_RECONTACT_JOB]: (db) => runDueRecontacts(db),
  [LEADS_FOLLOW_UP_JOB]: (db) => runDueFollowUps(db),
  'daily-digest': (db) => sendDailyDigest(db),
  'listing-lifecycle': (db) => runListingLifecycle(db),
  'cms-publish': (db) => publishScheduled(db),
  'search-alerts': (db) => runAlerts(db),
  'promotions-expire': (db) => endStalePromotions(db),
  'career-reminders': (db) => runApplicationReminders(db),
  [ACADEMY_REMINDERS_JOB]: (db) => runReminders(db),
  'geo-reassign': (db) => reassignNeighborhoods(db),
  [CONTENT_TRASH_PURGE_JOB]: (db) => purgeExpiredTrash(db),
  [EMAILS_MAINTENANCE_JOB]: (db) => emailsMaintenance(db),
  [EMAILS_RECONCILE_JOB]: (db) => reconcilierEmails(db, getEmailQueue()),
  [AUDIT_RETENTION_JOB]: (db) => purgeExpiredAudit(db),
  [DB_VACUUM_JOB]: (db) => vacuumAnalyze(db),
  [CLES_ENVOI_JOB]: (db) => purgerClesEnvoi(db),
  [STATS_RETENTION_JOB]: () => purgeAudience(),
  [VISUELS_BALAYAGE_JOB]: (db) => balayerGenerations(db),
  // Paiements abandonnés d'abord, puis inscriptions Academy restées sans paiement après leur délai : une erreur sur les
  // premiers n'empêche pas de rendre les places
  'payments-expire': (db) => toutes('payments-expire', [() => expireAbandonedPayments(db), () => expireUnpaidRegistrations(db)]),
  ...Object.fromEntries(Object.entries(AUTOMATION_JOBS).map(([nom, cadence]) => [nom, (db: Db) => runCadence(db, cadence)])),
};

export async function traiterTache(db: Db, nom: string, data: { leadId?: string }): Promise<unknown> {
  const t = Object.hasOwn(TACHES, nom) ? TACHES[nom] : undefined;
  // Reprise inutile : le nom restera inconnu de cette version (tâche visible en échec, au lieu d'un faux succès)
  if (!t) throw new UnrecoverableError(`Tâche inconnue : ${nom}`);
  return t(db, data);
}

/** Enregistre toutes les planifications (idempotent : `upsert`). */
export async function planifier(): Promise<void> {
  await leadsQueue().upsertJobScheduler(BATTEMENT_JOB, { every: 60_000 }, { name: BATTEMENT_JOB, opts: { removeOnComplete: true, removeOnFail: true, attempts: 1 } });
  await registerRecurringJobs();
  await registerContentJobs();
  await registerAcademyJobs();
  await registerEmailJobs();
  await registerAutomationJobs();
  await registerMaintenanceJobs();
  await registerStatsJobs();
  await registerVisuelsJobs();
}

/**
 * Garde les planifications en place tant que le worker tourne (A09-10) : nouvel essai 30 s après un échec, puis contrôle
 * toutes les deux minutes. Elles ne sont réécrites que s'il en manque : les réécrire sans raison décalerait les
 * intervalles. Retourne la fonction d'arrêt.
 */
export function garderPlanifications(delais = { reprise: 30_000, controle: 120_000 }): () => void {
  let attendues: number | null = null;
  let arrete = false;
  let minuterie: NodeJS.Timeout | undefined;
  const passer = async () => {
    let suite = delais.controle;
    try {
      const presentes = attendues === null ? -1 : await leadsQueue().getJobSchedulersCount();
      if (attendues === null || presentes < attendues) {
        if (attendues !== null) logger.error({ presentes, attendues }, 'Planifications absentes de Redis : remises en place');
        await planifier();
        attendues = await leadsQueue().getJobSchedulersCount();
        logger.info({ planifications: attendues }, 'Tâches récurrentes planifiées');
      }
    } catch (err) {
      suite = delais.reprise;
      logger.error({ err }, 'Planification des tâches récurrentes : nouvel essai prévu');
    }
    if (!arrete) minuterie = setTimeout(() => void passer(), suite);
  };
  void passer();
  return () => {
    arrete = true;
    clearTimeout(minuterie);
  };
}
