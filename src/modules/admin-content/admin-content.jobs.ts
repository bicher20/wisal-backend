import { leadsQueue } from '../leads/leads.jobs.js';

export const CONTENT_TRASH_PURGE_JOB = 'content-trash-purge';

/** Purge quotidienne de la corbeille (éléments supprimés depuis plus de 30 jours), à 3 h 30 heure du Maroc. */
export async function registerContentJobs(): Promise<void> {
  await leadsQueue().upsertJobScheduler(CONTENT_TRASH_PURGE_JOB, { pattern: '30 3 * * *', tz: 'Africa/Casablanca' }, { name: CONTENT_TRASH_PURGE_JOB });
}
