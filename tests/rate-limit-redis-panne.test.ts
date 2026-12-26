import express, { type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../src/shared/middlewares/errorHandler.js';
import { createAuthLimiter, createGlobalLimiter, createLoginCodeLimiter, RATE_LIMIT_REDIS_TIMEOUT_MS, type SendCommand } from '../src/shared/middlewares/rateLimit.js';
import { logger } from '../src/shared/utils/logger.js';

/**
 * Limites de tentatives quand Redis tombe (décision du 22/12/2026).
 * Redis est simulé par un client bouchonné (sendCommand) : refus de connexion ou absence de réponse.
 */
const SECRET = 'connect ECONNREFUSED 10.0.0.5:6379 password=hunter2';
const redisEnPanne: SendCommand = () => Promise.reject(new Error(SECRET));
const redisFige: SendCommand = () => new Promise<never>(() => undefined);

/** API minimale : une lecture publique et une connexion, derrière les limiteurs à tester, avec le vrai gestionnaire d'erreurs. */
function apiAvec(global: RequestHandler, connexion?: RequestHandler) {
  const app = express();
  app.use(express.json());
  app.use(global);
  app.get('/lecture', (_req, res) => res.json({ annonces: [] }));
  if (connexion) app.post('/connexion', connexion, (_req, res) => res.status(204).end());
  app.use(errorHandler);
  return app;
}

afterEach(() => vi.restoreAllMocks());

describe('constat : configuration d’avant (store Redis sans mode de panne)', () => {
  it('Redis indisponible → toute requête sous la limite globale échoue en 500 (hypothèse confirmée)', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    // Même construction que l'ancien rateLimit.ts : RedisStore + options par défaut (passOnStoreError: false)
    const ancien = rateLimit({
      windowMs: 60_000,
      limit: 600,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      store: new RedisStore({ prefix: 'rl:global:', sendCommand: (c: string, ...a: string[]) => redisEnPanne(c, ...a) as Promise<RedisReply> }),
    });
    const res = await request(apiAvec(ancien)).get('/lecture');
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
  });
});

describe('Redis indisponible : limites « fail-open » (API publique)', () => {
  it('la lecture publique continue de répondre (200), sans en-têtes de limite, panne journalisée', async () => {
    const err = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const app = apiAvec(createGlobalLimiter(600, undefined, redisEnPanne));
    for (let i = 0; i < 3; i++) {
      const res = await request(app).get('/lecture');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ annonces: [] });
    }
    const lignes = err.mock.calls.filter((c) => String(c[1]).includes('fail-open'));
    // Journalisée, mais une fois par minute et par limite au plus (pas une ligne par requête)
    expect(lignes).toHaveLength(1);
    expect(lignes[0]?.[0]).toMatchObject({ limiter: 'global-read', mode: 'open' });
  });

  it('Redis figé (aucune réponse) : la requête passe après le délai borné, sans attendre indéfiniment', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const app = apiAvec(createGlobalLimiter(600, undefined, redisFige));
    const debut = Date.now();
    expect((await request(app).get('/lecture')).status).toBe(200);
    expect(Date.now() - debut).toBeLessThan(RATE_LIMIT_REDIS_TIMEOUT_MS * 4 + 1000);
  });
});

describe('Redis indisponible : connexion et codes de vérification « fail-closed »', () => {
  it('connexion refusée en 503 propre (pas de 500, aucun détail technique), lecture publique toujours servie', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const app = apiAvec(createGlobalLimiter(600, undefined, redisEnPanne), createAuthLimiter(undefined, 10, redisEnPanne));
    const res = await request(app).post('/connexion').send({ email: 'dr@wisal.ma', password: 'x' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.body.message).toBe('Service momentanément indisponible. Réessayez dans quelques instants.');
    expect(JSON.stringify(res.body)).not.toMatch(/hunter2|10\.0\.0\.5|ECONNREFUSED/);
    expect((await request(app).get('/lecture')).status).toBe(200);
  });

  it('vérification de code (connexion par e-mail) refusée en 503', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const verif = createLoginCodeLimiter('test-verif-email', 60_000, 10, 'email', redisEnPanne);
    const app = apiAvec((_req, _res, next) => next(), verif);
    const res = await request(app).post('/connexion').send({ email: 'dr@wisal.ma', code: '123456' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('Redis figé : connexion refusée après le délai borné', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const app = apiAvec((_req, _res, next) => next(), createAuthLimiter(undefined, 10, redisFige));
    const debut = Date.now();
    expect((await request(app).post('/connexion').send({ email: 'dr@wisal.ma' })).status).toBe(503);
    expect(Date.now() - debut).toBeLessThan(RATE_LIMIT_REDIS_TIMEOUT_MS * 4 + 1000);
  });
});
