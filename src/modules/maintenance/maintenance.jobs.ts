import { leadsQueue } from '../leads/leads.jobs.js';

export const AUDIT_RETENTION_JOB = 'audit-retention';
export const DB_VACUUM_JOB = 'db-vacuum-analyze';

/**
 * Maintenance de la base, heure du Maroc : purge du journal d'audit chaque nuit à 3 h 40 ; VACUUM (ANALYZE) le dimanche
 * à 5 h 15 (après la sauvegarde de la nuit, hors des heures d'activité).
 */
export async function registerMaintenanceJobs(): Promise<void> {
  await leadsQueue().upsertJobScheduler(AUDIT_RETENTION_JOB, { pattern: '40 3 * * *', tz: 'Africa/Casablanca' }, { name: AUDIT_RETENTION_JOB });
  await leadsQueue().upsertJobScheduler(DB_VACUUM_JOB, { pattern: '15 5 * * 0', tz: 'Africa/Casablanca' }, { name: DB_VACUUM_JOB });
}
