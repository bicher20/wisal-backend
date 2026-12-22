import { eq, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { outbox } from '../../db/schema.js';
import { redis } from '../../shared/jobs/redis.js';
import { logger } from '../../shared/utils/logger.js';

/**
 * Vérifications de santé (voir docs/00-decisions.md, 22/12/2026).
 * - `/health/live`  : le processus répond (sonde de vie Docker), aucune dépendance vérifiée ;
 * - `/health`       : base et Redis (doctor, contrôle manuel) ;
 * - `/health/ready` : base, Redis et retard de l'outbox OpenFGA (supervision Gatus).
 * Chaque vérification est bornée par HEALTH_CHECK_TIMEOUT_MS. La réponse ne contient que des états (ok / ko / en_retard) :
 * ni version, ni hôte, ni message d'erreur (journalisés côté serveur uniquement).
 */
export type CheckState = 'ok' | 'ko' | 'en_retard';
export type HealthReport = { ok: boolean; checks: Record<string, CheckState> };

/** Sondes injectables (tests : client bouchonné, panne simulée). */
export type HealthProbes = {
  /** `select 1` sur la base. */
  database: () => Promise<unknown>;
  /** `PING` Redis ; doit rejeter si la réponse n'est pas PONG. */
  redis: () => Promise<unknown>;
  /** Âge en secondes du plus ancien message d'outbox non traité (`pending`), null si aucun. */
  outboxOldestPendingAgeS: () => Promise<number | null>;
};

export const defaultProbes: HealthProbes = {
  database: () => db.execute(sql`select 1`),
  redis: async () => {
    if (redis.status === 'wait') await redis.connect().catch(() => undefined); // connexion paresseuse : premier appel
    const reply = await redis.ping();
    if (reply !== 'PONG') throw new Error('réponse PING inattendue');
  },
  outboxOldestPendingAgeS: async () => {
    // Index outbox_pending_idx (status, available_at) : requête légère même avec un historique volumineux
    const [row] = await db
      .select({ age: sql<number | null>`extract(epoch from now() - min(${outbox.createdAt}))::float8` })
      .from(outbox)
      .where(eq(outbox.status, 'pending'));
    return row?.age ?? null;
  },
};

export type HealthOptions = { probes?: HealthProbes; timeoutMs?: number; outboxMaxLagS?: number };

class CheckTimeout extends Error {}

/** Rejette si la promesse ne se résout pas dans le délai (la requête sous-jacente n'est pas annulée, seulement ignorée). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new CheckTimeout(`délai de ${ms} ms dépassé`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function run(name: string, fn: () => Promise<unknown>, ms: number): Promise<CheckState> {
  try {
    await withTimeout(Promise.resolve().then(fn), ms);
    return 'ok';
  } catch (err) {
    // Détail technique au journal seulement (jamais dans la réponse HTTP)
    logger.warn({ err, check: name }, 'santé : vérification en échec');
    return 'ko';
  }
}

async function runOutbox(probe: HealthProbes['outboxOldestPendingAgeS'], ms: number, maxLagS: number): Promise<CheckState> {
  try {
    const age = await withTimeout(Promise.resolve().then(probe), ms);
    if (age !== null && age > maxLagS) {
      logger.warn({ check: 'outbox', ageS: Math.round(age), maxLagS }, 'santé : outbox en retard (worker arrêté ou OpenFGA injoignable ?)');
      return 'en_retard';
    }
    return 'ok';
  } catch (err) {
    logger.warn({ err, check: 'outbox' }, 'santé : vérification en échec');
    return 'ko';
  }
}

/** Base et Redis (et, si demandé, retard de l'outbox), vérifiés en parallèle. */
export async function checkHealth(withOutbox: boolean, opts: HealthOptions = {}): Promise<HealthReport> {
  const probes = opts.probes ?? defaultProbes;
  const ms = opts.timeoutMs ?? env.HEALTH_CHECK_TIMEOUT_MS;
  const [database, redisState, outboxState] = await Promise.all([
    run('database', probes.database, ms),
    run('redis', probes.redis, ms),
    withOutbox ? runOutbox(probes.outboxOldestPendingAgeS, ms, opts.outboxMaxLagS ?? env.HEALTH_OUTBOX_MAX_LAG_S) : Promise.resolve(undefined),
  ]);
  const checks: Record<string, CheckState> = { database, redis: redisState };
  if (outboxState) checks.outbox = outboxState;
  return { ok: Object.values(checks).every((v) => v === 'ok'), checks };
}
