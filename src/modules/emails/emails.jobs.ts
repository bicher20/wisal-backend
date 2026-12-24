import { leadsQueue } from '../leads/leads.jobs.js';

export const EMAILS_MAINTENANCE_JOB = 'emails-maintenance';
/** Toutes les 15 minutes : e-mails du journal absents de la file (emails.reprise.ts). */
export const EMAILS_RECONCILE_JOB = 'emails-reconcile';

/** Chaque nuit : contenu des envois de plus de 30 jours effacé du journal (renvoi impossible au-delà). */
export async function registerEmailJobs(): Promise<void> {
  await leadsQueue().upsertJobScheduler(EMAILS_MAINTENANCE_JOB, { pattern: '20 3 * * *', tz: 'Africa/Casablanca' }, { name: EMAILS_MAINTENANCE_JOB });
  await leadsQueue().upsertJobScheduler(EMAILS_RECONCILE_JOB, { every: 15 * 60 * 1000 }, { name: EMAILS_RECONCILE_JOB });
}
