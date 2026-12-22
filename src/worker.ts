import './shared/validation/zod-fr.js'; // messages de validation en français (parcours-09, admin-07)
import { DelayedError, Worker } from 'bullmq';
import { db, pool } from './db/client.js';
import { processOutboxBatch } from './modules/outbox/outbox.processor.js';
import { LEADS_QUEUE, LEADS_RECONTACT_JOB, registerRecurringJobs, sendDailyDigest } from './modules/leads/leads.jobs.js';
import { checkSla, overdueLeadIds, runDueRecontacts } from './modules/leads/leads.service.js';
import { runListingLifecycle } from './modules/listings/listings.service.js';
import { publishScheduled } from './modules/cms/cms.service.js';
import { runAlerts } from './modules/alerts/alerts.service.js';
import { endStalePromotions } from './modules/promotions/promotions.service.js';
import { runApplicationReminders } from './modules/career/career.service.js';
import { ACADEMY_REMINDERS_JOB, registerAcademyJobs } from './modules/academy/academy.jobs.js';
import { runReminders } from './modules/academy/academy.service.js';
import { reassignNeighborhoods } from './modules/geo/geo.service.js';
import { expireAbandonedPayments } from './modules/payments/payments.service.js';
import './modules/payments/credit-packs.js';
import './modules/supply/supply.service.js';
import { expireUnpaidRegistrations } from './modules/academy/academy.payments.js';
import './modules/promotions/promotions.payments.js';
import { deliverMail, type Mail } from './shared/email/mailer.js';
import { EMAILS_MAINTENANCE_JOB, registerEmailJobs } from './modules/emails/emails.jobs.js';
import { emailsMaintenance } from './modules/emails/emails.service.js';
import { QUEUES } from './shared/jobs/queues.js';
import { bullConnection } from './shared/jobs/redis.js';
import { callSiteRevalidate, SITE_QUEUE } from './shared/revalidate.js';
import { logger } from './shared/utils/logger.js';
import { CONTENT_TRASH_PURGE_JOB, registerContentJobs } from './modules/admin-content/admin-content.jobs.js';
import { purgeExpiredTrash } from './modules/admin-content/admin-content.service.js';
import { AUTOMATION_JOBS, registerAutomationJobs } from './modules/automations/automations.jobs.js';
import { runCadence } from './modules/automations/automations.service.js';
import { AUDIT_RETENTION_JOB, DB_VACUUM_JOB, registerMaintenanceJobs } from './modules/maintenance/maintenance.jobs.js';
import { purgeExpiredAudit, vacuumAnalyze } from './modules/maintenance/maintenance.service.js';
import { VISUELS_QUEUE } from './modules/visuels/visuels.jobs.js';
import { executerGeneration } from './modules/visuels/visuels.service.js';
import { purgeAudience, registerStatsJobs, STATS_RETENTION_JOB } from './modules/stats/stats.jobs.js';

/**
 * Processus séparé du serveur web : emails, outbox (droits OpenFGA), et plus tard
 * relances, alertes, routage des leads, résumés quotidiens.
 */
const emailWorker = new Worker<Mail>(
  QUEUES.emails,
  async (job, token) => {
    const r = await deliverMail(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 });
    // Report (plafond, priorité, 429) : le travail attend la date prévue sans consommer de tentative
    if (r.status === 'deferred' && r.deferredUntil) {
      await job.moveToDelayed(r.deferredUntil.getTime(), token);
      throw new DelayedError();
    }
    return r;
  },
  // Cadence Resend (2 requêtes/s sur l'offre gratuite) : au plus 2 envois par seconde
  { connection: bullConnection, concurrency: 2, limiter: { max: 2, duration: 1000 } },
);
emailWorker.on('failed', (job, err) => logger.error({ err, jobId: job?.id }, 'Échec envoi email'));

const leadsWorker = new Worker<{ leadId?: string }>(
  LEADS_QUEUE,
  async (job) => {
    if (job.name === 'sla-check' && job.data.leadId) return checkSla(db, job.data.leadId);
    if (job.name === 'sla-sweep') {
      for (const id of await overdueLeadIds(db)) await checkSla(db, id);
      return;
    }
    if (job.name === LEADS_RECONTACT_JOB) return runDueRecontacts(db);
    if (job.name === 'daily-digest') return sendDailyDigest(db);
    if (job.name === 'listing-lifecycle') return runListingLifecycle(db);
    if (job.name === 'cms-publish') return publishScheduled(db);
    if (job.name === 'search-alerts') return runAlerts(db);
    if (job.name === 'promotions-expire') return endStalePromotions(db);
    if (job.name === 'career-reminders') return runApplicationReminders(db);
    if (job.name === ACADEMY_REMINDERS_JOB) return runReminders(db);
    if (job.name === 'geo-reassign') return reassignNeighborhoods(db);
    if (job.name === CONTENT_TRASH_PURGE_JOB) return purgeExpiredTrash(db);
    if (job.name === EMAILS_MAINTENANCE_JOB) return emailsMaintenance(db);
    if (job.name === AUDIT_RETENTION_JOB) return purgeExpiredAudit(db);
    if (job.name === DB_VACUUM_JOB) return vacuumAnalyze(db);
    if (job.name === STATS_RETENTION_JOB) return purgeAudience();
    if (job.name in AUTOMATION_JOBS) return runCadence(db, AUTOMATION_JOBS[job.name as keyof typeof AUTOMATION_JOBS]);
    if (job.name === 'payments-expire') {
      // Paiements abandonnés d'abord, puis inscriptions Academy restées sans paiement après leur délai
      const expired = await expireAbandonedPayments(db);
      return { expired, academy: await expireUnpaidRegistrations(db) };
    }
  },
  { connection: bullConnection, concurrency: 5 },
);
// Studio visuel : une génération à la fois (un serveur stable-diffusion.cpp sur CPU ne traite qu'une image à la fois)
const visuelsWorker = new Worker<{ generationId: string }>(VISUELS_QUEUE, async (job) => executerGeneration(db, job.data.generationId), { connection: bullConnection, concurrency: 1, lockDuration: 15 * 60 * 1000 });
visuelsWorker.on('failed', (job, err) => logger.error({ err, jobId: job?.id }, 'Échec tâche studio visuel'));
// Revalidation du site après publication (reprises exponentielles en cas d'échec)
const siteWorker = new Worker<{ tags: string[] }>(SITE_QUEUE, async (job) => callSiteRevalidate(job.data.tags), { connection: bullConnection, concurrency: 2 });
siteWorker.on('failed', (job, err) => logger.warn({ err, jobId: job?.id }, 'Échec revalidation du site'));
leadsWorker.on('failed', (job, err) => logger.error({ err, jobId: job?.id, name: job?.name }, 'Échec tâche leads'));
void registerRecurringJobs().catch((err) => logger.error({ err }, 'Planification des tâches récurrentes'));
void registerContentJobs().catch((err) => logger.error({ err }, 'Planification de la purge de la corbeille'));
void registerAcademyJobs().catch((err) => logger.error({ err }, 'Planification des rappels Academy'));
void registerEmailJobs().catch((err) => logger.error({ err }, 'Planification de la maintenance des e-mails'));
void registerAutomationJobs().catch((err) => logger.error({ err }, 'Planification des automatisations'));
void registerMaintenanceJobs().catch((err) => logger.error({ err }, 'Planification de la maintenance de la base'));
void registerStatsJobs().catch((err) => logger.error({ err }, 'Planification de la purge de la mesure d’audience'));

let stopping = false;
async function outboxLoop() {
  while (!stopping) {
    try {
      const n = await processOutboxBatch(db);
      if (n === 0) await new Promise((r) => setTimeout(r, 1000));
    } catch (err) {
      logger.error({ err }, 'Boucle outbox');
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
void outboxLoop();
logger.info('Worker Wisal démarré');

async function shutdown() {
  stopping = true;
  await Promise.allSettled([emailWorker.close(), leadsWorker.close(), siteWorker.close(), visuelsWorker.close()]);
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
