import { leadsQueue } from '../leads/leads.jobs.js';

export const EMAILS_MAINTENANCE_JOB = 'emails-maintenance';

/** Chaque nuit : contenu des envois de plus de 30 jours effacé du journal (renvoi impossible au-delà). */
export async function registerEmailJobs(): Promise<void> {
  await leadsQueue().upsertJobScheduler(EMAILS_MAINTENANCE_JOB, { pattern: '20 3 * * *', tz: 'Africa/Casablanca' }, { name: EMAILS_MAINTENANCE_JOB });
}
