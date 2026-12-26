import express from 'express';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { outbox } from '../src/db/schema.js';
import { createHealthRouter } from '../src/modules/health/health.routes.js';
import { defaultProbes, type HealthProbes } from '../src/modules/health/health.service.js';
import { CLE_TEMOIN } from '../src/modules/health/worker.temoin.js';
import { redis } from '../src/shared/jobs/redis.js';
import { app } from './helpers.js';

/**
 * Santé (décision du 22/12/2026) : /health/live (processus), /health (base + Redis), /health/ready (base, Redis, outbox).
 * Les cas de panne utilisent des sondes bouchonnées (injection) ; les cas nominaux, la vraie base et le vrai Redis de la CI.
 */

// Message d'erreur volontairement « sensible » : il ne doit jamais apparaître dans la réponse
const SECRET = 'connect ECONNREFUSED 10.0.0.5:6379 password=hunter2 postgres://wisal:s3cret@db-prod.interne/wisal';
const fail = () => Promise.reject(new Error(SECRET));
const never = () => new Promise<never>(() => undefined);

function appWith(probes: Partial<HealthProbes>, opts: { timeoutMs?: number; outboxMaxLagS?: number } = {}) {
  const a = express();
  a.use('/health', createHealthRouter({ probes: { ...okProbes, ...probes }, timeoutMs: opts.timeoutMs ?? 300, outboxMaxLagS: opts.outboxMaxLagS ?? 300 }));
  return a;
}
const okProbes: HealthProbes = { database: async () => 1, redis: async () => 'PONG', outboxOldestPendingAgeS: async () => null };

/** Aucune information sensible : uniquement status + checks (valeurs ok / ko / en_retard / a_traiter), rien d'autre. */
function expectNoLeak(res: request.Response) {
  const text = JSON.stringify(res.body);
  expect(Object.keys(res.body).sort()).toEqual(['checks', 'status']);
  for (const v of Object.values(res.body.checks as Record<string, string>)) expect(['ok', 'ko', 'en_retard', 'a_traiter']).toContain(v);
  for (const fragment of ['hunter2', 's3cret', '10.0.0.5', 'ECONNREFUSED', 'db-prod', 'postgres://', 'version', 'host', 'uptime', 'stack']) {
    expect(text.toLowerCase()).not.toContain(fragment.toLowerCase());
  }
  expect(res.headers['cache-control']).toBe('no-store');
}

describe('santé : services réels (base et Redis de la CI)', () => {
  beforeEach(async () => {
    await db.delete(outbox);
    await redis.del(CLE_TEMOIN); // aucun worker ne tourne : `worker: ko`, sans effet sur le reste
  });

  it('/health/ready répond 200 quand base, Redis et outbox vont bien', async () => {
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok', outbox: 'ok', outbox_echecs: 'ok', worker: 'ko', openfga: 'ok' } });
    expectNoLeak(res);
  });

  it('worker : sain seulement s’il l’a déclaré récemment', async () => {
    const etat = async (e: string) => {
      await redis.set(CLE_TEMOIN, JSON.stringify({ etat: e }), 'EX', 60);
      const res = await request(app).get('/health/ready');
      expect(res.status).toBe(200);
      return res.body.checks.worker as string;
    };
    expect([await etat('ok'), await etat('bloque'), await etat('arret')]).toEqual(['ok', 'ko', 'ko']);
    await redis.del(CLE_TEMOIN);
  });

  it('/health (base et Redis) reste inchangé : pas de contrôle de l’outbox', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  it('outbox en retard (worker arrêté) : /health/ready 503, /health et /health/live restent à 200', async () => {
    await db.insert(outbox).values({ topic: 'authz.tuples', payload: { writes: [], deletes: [] }, createdAt: sql`now() - interval '2 hours'` });
    const ready = await request(app).get('/health/ready');
    expect(ready.status).toBe(503);
    expect(ready.body).toEqual({ status: 'degraded', checks: { database: 'ok', redis: 'ok', outbox: 'en_retard', outbox_echecs: 'ok', worker: 'ko', openfga: 'ok' } });
    expectNoLeak(ready);
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).get('/health/live')).status).toBe(200);
  });

  it('message récent non traité (sous le seuil) : prêt', async () => {
    await db.insert(outbox).values({ topic: 'authz.tuples', payload: { writes: [], deletes: [] } });
    expect((await request(app).get('/health/ready')).status).toBe(200);
  });

  it('messages traités ou abandonnés : ignorés par la mesure de retard', async () => {
    await db.insert(outbox).values([
      { topic: 'authz.tuples', payload: {}, status: 'done', createdAt: sql`now() - interval '2 days'` },
      { topic: 'authz.tuples', payload: {}, status: 'failed', createdAt: sql`now() - interval '2 days'` },
    ]);
    expect(await defaultProbes.outboxOldestPendingAgeS()).toBeNull();
    await db.insert(outbox).values({ topic: 'authz.tuples', payload: {}, createdAt: sql`now() - interval '90 seconds'` });
    const age = await defaultProbes.outboxOldestPendingAgeS();
    expect(age).toBeGreaterThanOrEqual(89);
    expect(age).toBeLessThan(200);
  });
});

describe('santé : pannes simulées (sondes bouchonnées)', () => {
  it('tout va bien : 200', async () => {
    const res = await request(appWith({})).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ database: 'ok', redis: 'ok', outbox: 'ok' });
  });

  it('Redis indisponible : 503, redis ko, aucune fuite du message d’erreur', async () => {
    const res = await request(appWith({ redis: fail })).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', checks: { database: 'ok', redis: 'ko', outbox: 'ok' } });
    expectNoLeak(res);
  });

  it('base indisponible : 503, database et outbox ko, aucune fuite', async () => {
    const res = await request(appWith({ database: fail, outboxOldestPendingAgeS: fail })).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', checks: { database: 'ko', redis: 'ok', outbox: 'ko' } });
    expectNoLeak(res);
  });

  it('/health suit aussi la base et Redis (503 si Redis tombe)', async () => {
    const res = await request(appWith({ redis: fail })).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', checks: { database: 'ok', redis: 'ko' } });
    expectNoLeak(res);
  });

  it('dépendance figée : chaque vérification est bornée par le délai (réponse 503 rapide)', async () => {
    const debut = Date.now();
    const res = await request(appWith({ database: never, redis: never, outboxOldestPendingAgeS: never }, { timeoutMs: 200 })).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks).toEqual({ database: 'ko', redis: 'ko', outbox: 'ko' });
    // Vérifications en parallèle : ~200 ms, pas 3 × 200 ms ni l'attente indéfinie
    expect(Date.now() - debut).toBeLessThan(1500);
  });

  it('seuil de retard configurable', async () => {
    const age = async () => 120;
    expect((await request(appWith({ outboxOldestPendingAgeS: age }, { outboxMaxLagS: 300 })).get('/health/ready')).status).toBe(200);
    const res = await request(appWith({ outboxOldestPendingAgeS: age }, { outboxMaxLagS: 60 })).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.outbox).toBe('en_retard');
    // L'âge mesuré n'est pas exposé
    expect(JSON.stringify(res.body)).not.toContain('120');
  });

  it('/health/live ne dépend de rien : 200 même base et Redis en panne', async () => {
    const res = await request(appWith({ database: fail, redis: fail, outboxOldestPendingAgeS: fail })).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});
