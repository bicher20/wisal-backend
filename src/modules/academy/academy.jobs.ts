import { leadsQueue } from '../leads/leads.jobs.js';

export const ACADEMY_REMINDERS_JOB = 'academy-reminders';

/** Rappels J-7 et J-1 aux inscrits : vérification toutes les heures (envoi unique garanti par session). */
export async function registerAcademyJobs(): Promise<void> {
  await leadsQueue().upsertJobScheduler(ACADEMY_REMINDERS_JOB, { pattern: '5 * * * *', tz: 'Africa/Casablanca' }, { name: ACADEMY_REMINDERS_JOB });
}
