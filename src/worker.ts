import './shared/validation/zod-fr.js'; // messages de validation en français (parcours-09, admin-07)
import { DelayedError, Worker, type Job } from 'bullmq';
import { db, pool } from './db/client.js';
import { checkHealth } from './modules/health/health.service.js';
import { SuiviWorker, TemoinWorker } from './modules/health/worker.temoin.js';
import { closeLeadsQueue, LEADS_QUEUE, leadsQueue } from './modules/leads/leads.jobs.js';
import { processOutboxBatch } from './modules/outbox/outbox.processor.js';
import { signalerEchecs } from './modules/outbox/outbox.service.js';
import './modules/payments/credit-packs.js';
import './modules/supply/supply.service.js';
import './modules/promotions/promotions.payments.js';
import { refreshCache, startCacheRefresh } from './modules/taxonomy/taxonomy.service.js';
import { closeVisuelsQueue, VISUELS_QUEUE, visuelsQueue } from './modules/visuels/visuels.jobs.js';
import { executerGeneration } from './modules/visuels/visuels.service.js';
import { deliverMail, type Mail } from './shared/email/mailer.js';
import { borner } from './shared/jobs/producteur.js';
import { closeQueues, getEmailQueue, QUEUES } from './shared/jobs/queues.js';
import { bullConnection } from './shared/jobs/redis.js';
import { callSiteRevalidate, closeSiteQueue, SITE_QUEUE, siteQueue } from './shared/revalidate.js';
import { logger } from './shared/utils/logger.js';
import { arreterDans } from './worker.arret.js';
import { BATTEMENT_JOB, garderPlanifications, traiterTache } from './worker.jobs.js';

/**
 * Processus séparé du serveur web : emails, outbox (droits OpenFGA), et plus tard
 * relances, alertes, routage des leads, résumés quotidiens.
 */
const MIN = 60_000;
// Seuils du témoin de santé : durée sans aucune prise quand des tâches attendent, durée maximale d'une tâche
const suivi = new SuiviWorker([
  { nom: LEADS_QUEUE, concurrence: 5, seuilMs: 5 * MIN, tacheMaxMs: 60 * MIN, battement: true },
  { nom: QUEUES.emails, concurrence: 2, seuilMs: 5 * MIN, tacheMaxMs: 10 * MIN },
  { nom: SITE_QUEUE, concurrence: 2, seuilMs: 5 * MIN, tacheMaxMs: 10 * MIN },
  { nom: VISUELS_QUEUE, concurrence: 1, seuilMs: 15 * MIN, tacheMaxMs: 20 * MIN },
]);
const nomTache = (job: Job) => job.name;

const emailWorker = new Worker<Mail>(
  QUEUES.emails,
  suivi.suivre(QUEUES.emails, nomTache, async (job: Job<Mail>, token?: string) => {
    const r = await deliverMail(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 });
    // Report (plafond, priorité, 429) : le travail attend la date prévue sans consommer de tentative
    if (r.status === 'deferred' && r.deferredUntil) {
      await job.moveToDelayed(r.deferredUntil.getTime(), token);
      throw new DelayedError();
    }
    return r;
  }),
  // Cadence Resend (2 requêtes/s sur l'offre gratuite) : au plus 2 envois par seconde
  { connection: bullConnection, concurrency: 2, limiter: { max: 2, duration: 1000 } },
);
emailWorker.on('failed', (job, err) => logger.error({ err, jobId: job?.id }, 'Échec envoi email'));

const leadsWorker = new Worker<{ leadId?: string }>(
  LEADS_QUEUE,
  suivi.suivre(LEADS_QUEUE, nomTache, async (job: Job<{ leadId?: string }>) => {
    if (job.name === BATTEMENT_JOB) return suivi.battement();
    return traiterTache(db, job.name, job.data);
  }),
  // Démarré après le premier chargement des catégories : les alertes et les publications valident leurs codes
  { connection: bullConnection, concurrency: 5, autorun: false },
);
// Studio visuel : une génération à la fois (un serveur stable-diffusion.cpp sur CPU ne traite qu'une image à la fois)
const visuelsWorker = new Worker<{ generationId: string }>(VISUELS_QUEUE, suivi.suivre(VISUELS_QUEUE, nomTache, async (job: Job<{ generationId: string }>) => executerGeneration(db, job.data.generationId)), { connection: bullConnection, concurrency: 1, lockDuration: 15 * 60 * 1000 });
visuelsWorker.on('failed', (job, err) => logger.error({ err, jobId: job?.id }, 'Échec tâche studio visuel'));
// Revalidation du site après publication (reprises exponentielles en cas d'échec)
const siteWorker = new Worker<{ tags: string[] }>(SITE_QUEUE, suivi.suivre(SITE_QUEUE, nomTache, async (job: Job<{ tags: string[] }>) => callSiteRevalidate(job.data.tags)), { connection: bullConnection, concurrency: 2 });
siteWorker.on('failed', (job, err) => logger.warn({ err, jobId: job?.id }, 'Échec revalidation du site'));
leadsWorker.on('failed', (job, err) => logger.error({ err, jobId: job?.id, name: job?.name }, 'Échec tâche leads'));

let stopping = false;
async function outboxLoop() {
  let dernierSignalement = 0;
  while (!stopping) {
    try {
      const n = await processOutboxBatch(db, 50, () => stopping);
      suivi.passeOutbox();
      if (Date.now() - dernierSignalement > 60_000) {
        dernierSignalement = Date.now();
        await signalerEchecs(db).catch((err: unknown) => logger.error({ err }, 'Signalement des échecs de l’outbox'));
      }
      if (n === 0) await new Promise((r) => setTimeout(r, 1000));
    } catch (err) {
      logger.error({ err }, 'Boucle outbox');
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

/** Catégories créées dans l'admin (A03-3) : chargées avant de prendre des tâches, puis rafraîchies comme dans l'API. */
async function chargerCategories() {
  while (!stopping) {
    try {
      await refreshCache(db);
      return startCacheRefresh(db);
    } catch (err) {
      logger.error({ err }, 'Catégories non chargées : les tâches attendent');
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

const boucleOutbox = outboxLoop();
const arreterPlanifications = garderPlanifications();
void chargerCategories().then(async () => {
  if (stopping) return;
  void leadsWorker.run().catch((err: unknown) => logger.error({ err }, 'Consommateur de la file leads arrêté'));
  // Premier battement tout de suite : le worker se déclare sain sans attendre la planification
  await leadsQueue().add(BATTEMENT_JOB, {}, { attempts: 1, removeOnComplete: true, removeOnFail: true });
}).catch((err: unknown) => logger.error({ err }, 'Premier battement'));

const files = { [QUEUES.emails]: getEmailQueue, [VISUELS_QUEUE]: visuelsQueue, [SITE_QUEUE]: siteQueue };
const temoin = new TemoinWorker({
  suivi,
  enAttente: async () =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(files).map(async ([nom, file]) => {
          const n = await borner(() => file().getJobCounts('waiting', 'prioritized'));
          return [nom, Object.values(n).reduce((a, b) => a + b, 0)] as const;
        }),
      ),
    ),
  dependances: async () => (await checkHealth(false)).ok,
  relancer: (raisons) => {
    logger.fatal({ raisons }, 'Worker bloqué : arrêt pour relance');
    process.exit(1);
  },
});
void temoin.demarrer();
logger.info('Worker Wisal démarré');

async function shutdown() {
  if (stopping) return;
  stopping = true;
  logger.info('Arrêt du worker en cours');
  arreterPlanifications();
  await arreterDans(
    [
      () => temoin.arreter(),
      () => Promise.allSettled([emailWorker.close(), leadsWorker.close(), siteWorker.close(), visuelsWorker.close(), boucleOutbox]),
      () => Promise.allSettled([closeQueues(), closeLeadsQueue(), closeVisuelsQueue(), closeSiteQueue()]),
      () => pool.end(),
    ],
    { enCours: () => suivi.enCours() },
  );
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
