import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { redis } from '../../shared/jobs/redis.js';

export const healthRouter = Router();

/** Vivant : le processus répond. */
healthRouter.get('/live', (_req, res) => {
  res.json({ status: 'ok' });
});

/** Prêt : base et Redis joignables (utilisé par Docker et la supervision). */
healthRouter.get('/', async (_req, res) => {
  const checks: Record<string, 'ok' | 'ko'> = {};
  try {
    await db.execute(sql`select 1`);
    checks.database = 'ok';
  } catch {
    checks.database = 'ko';
  }
  try {
    if (redis.status === 'wait') await redis.connect();
    checks.redis = (await redis.ping()) === 'PONG' ? 'ok' : 'ko';
  } catch {
    checks.redis = 'ko';
  }
  const ok = Object.values(checks).every((v) => v === 'ok');
  res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', checks });
});
