import { leadsQueue } from '../leads/leads.jobs.js';

/** Une tâche par cadence (le moteur parcourt les règles de la cadence ; chaque règle activée ou non dans l'admin). */
export const AUTOMATION_JOBS = {
  'automations-frequent': 'frequent',
  'automations-daily': 'daily',
  'automations-weekly': 'weekly',
  'automations-monthly': 'monthly',
} as const;

export async function registerAutomationJobs(): Promise<void> {
  const q = leadsQueue();
  // Leads, paniers, paiements, pré-tri : toutes les 15 minutes
  await q.upsertJobScheduler('automations-frequent', { every: 15 * 60 * 1000 }, { name: 'automations-frequent' });
  // Relances quotidiennes à 9 h 10 (heure du Maroc), hors des heures creuses de la nuit
  await q.upsertJobScheduler('automations-daily', { pattern: '10 9 * * *', tz: 'Africa/Casablanca' }, { name: 'automations-daily' });
  // Rapport de l'équipe et fichiers orphelins : lundi 8 h
  await q.upsertJobScheduler('automations-weekly', { pattern: '0 8 * * 1', tz: 'Africa/Casablanca' }, { name: 'automations-weekly' });
  // Newsletter : contrôle quotidien (brouillon le jour réglé, envoi des brouillons validés en mode Pro)
  await q.upsertJobScheduler('automations-monthly', { pattern: '30 7 * * *', tz: 'Africa/Casablanca' }, { name: 'automations-monthly' });
}
