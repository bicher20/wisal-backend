import pg from 'pg';
import { db } from '../../db/client.js';
import { logger } from '../../shared/utils/logger.js';
import { leadsQueue } from '../leads/leads.jobs.js';
import { getSetting } from '../settings/settings.service.js';
import { statsEnv } from './stats.env.js';

export const STATS_RETENTION_JOB = 'stats-retention';

/** Purge de la mesure d'audience chaque nuit à 4 h 10 (heure du Maroc), après la sauvegarde. */
export async function registerStatsJobs(): Promise<void> {
  await leadsQueue().upsertJobScheduler(STATS_RETENTION_JOB, { pattern: '10 4 * * *', tz: 'Africa/Casablanca' }, { name: STATS_RETENTION_JOB });
}

/** Tables d'Umami datées (created_at), de la plus dépendante à la moins dépendante. */
const TABLES = ['event_data', 'session_data', 'revenue', 'website_event', 'session'] as const;

/**
 * Durée de conservation (Statistiques → Réglages, 25 mois par défaut) : supprime de la base Umami les données plus
 * anciennes, par lots de 5 000 lignes (pas de verrou long). Sans UMAMI_DATABASE_URL : rien (signalé dans l'admin).
 */
export async function purgeAudience(now = new Date()): Promise<Record<string, number> | null> {
  const url = statsEnv().UMAMI_DATABASE_URL;
  if (!url) return null;
  const { retentionMonths } = await getSetting(db, 'stats.tracking');
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - retentionMonths);
  const client = new pg.Client({ connectionString: url });
  // Coupure entre deux lots : la requête suivante échoue et la tâche est reprise, le worker ne s'arrête pas
  client.on('error', (err) => logger.error({ err }, 'Mesure d’audience : connexion coupée'));
  await client.connect();
  const removed: Record<string, number> = {};
  try {
    for (const table of TABLES) {
      removed[table] = 0;
      for (;;) {
        const r = await client.query(`delete from "${table}" where ctid in (select ctid from "${table}" where created_at < $1 limit 5000)`, [cutoff]);
        removed[table] += r.rowCount ?? 0;
        if (!r.rowCount) break;
      }
    }
  } finally {
    await client.end();
  }
  logger.info({ cutoff, removed }, 'Mesure d’audience : données anciennes purgées');
  return removed;
}
