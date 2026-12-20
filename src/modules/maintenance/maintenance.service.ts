/**
 * Maintenance de la base (#65) : rétention réglable du journal d'audit et VACUUM (ANALYZE) hebdomadaire.
 *
 * Journal d'audit en ajout seul : un déclencheur de la base (migration « audit_append_only ») refuse toute
 * modification et toute suppression de ligne, sauf la purge ci-dessous, qui s'annonce par le paramètre de transaction
 * `wisal.audit_purge`. Ce verrou protège contre une erreur de l'application ; il ne remplace pas les droits PostgreSQL
 * (un administrateur de la base peut toujours tout faire, d'où l'accès restreint au serveur).
 */
import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { getSetting } from '../settings/settings.service.js';

const LOT = 5000;

/** Date limite de conservation : lignes plus anciennes que `audit.retentionMonths` mois (60 par défaut). */
export async function auditRetentionLimit(db: Db, now = new Date()): Promise<Date> {
  const months = await getSetting(db, 'audit.retentionMonths');
  const limit = new Date(now);
  limit.setMonth(limit.getMonth() - months);
  return limit;
}

/**
 * Purge nocturne du journal d'audit : suppression par lots (verrous courts) des lignes plus anciennes que la durée de
 * conservation, puis une ligne « audit.purged » (nombre, date limite) — la purge elle-même reste tracée.
 */
export async function purgeExpiredAudit(db: Db, now = new Date()): Promise<{ deleted: number; before: string }> {
  const limit = await auditRetentionLimit(db, now);
  let deleted = 0;
  for (;;) {
    const n = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('wisal.audit_purge', 'on', true)`);
      const res = await tx.execute(
        sql`delete from audit_logs where id in (select id from audit_logs where created_at < ${limit.toISOString()} limit ${LOT})`,
      );
      return res.rowCount ?? 0;
    });
    deleted += n;
    if (n < LOT) break;
  }
  if (deleted > 0) await audit(db, { action: 'audit.purged', meta: { deleted, before: limit.toISOString() } });
  return { deleted, before: limit.toISOString() };
}

/**
 * VACUUM (ANALYZE) de toute la base, chaque semaine : récupère la place des lignes mortes (journaux, files, sessions)
 * et met à jour les statistiques du planificateur. Complète l'autovacuum (réglé plus réactif dans le compose).
 * Ne bloque ni lectures ni écritures (pas de VACUUM FULL).
 */
export async function vacuumAnalyze(db: Db): Promise<{ durationMs: number }> {
  const t0 = Date.now();
  await db.execute(sql.raw('VACUUM (ANALYZE)'));
  const durationMs = Date.now() - t0;
  logger.info({ durationMs }, 'VACUUM (ANALYZE) terminé');
  return { durationMs };
}
