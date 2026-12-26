import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { authLimitKey, createAuthLimiter } from '../src/shared/middlewares/rateLimit.js';

/**
 * Limite renforcée (connexion, codes, actions sensibles) : clé = IP + compte visé.
 * Une IP partagée (faculté, centre dentaire, NAT) ne doit pas bloquer tous ses utilisateurs ;
 * un même compte reste limité depuis une même IP.
 */
function appWith(limit: number) {
  const app = express();
  app.use(express.json());
  // Session simulée (requireAuth) : en-tête X-User ; défi de connexion simulé : en-tête X-Challenge-User
  app.use((req, _res, next) => {
    const u = req.get('x-user');
    if (u) req.auth = { userId: u, sessionId: 's', kind: 'customer', mfa: false };
    next();
  });
  app.post('/code', createAuthLimiter((req) => req.get('x-challenge-user') || undefined, limit), (_req, res) => res.status(204).end());
  return app;
}

describe('limite renforcée par IP et par compte', () => {
  it('deux utilisateurs connectés derrière la même IP ont chacun leur compteur', async () => {
    const app = appWith(2);
    const send = (user: string) => request(app).post('/code').set('X-User', user).send({ code: '123456' });
    expect([(await send('a')).status, (await send('a')).status, (await send('a')).status]).toEqual([204, 204, 429]);
    // Avant correction, « b » partageait le compteur de l'IP et était bloqué ici
    expect((await send('b')).status).toBe(204);
  });

  it('seconde étape de connexion : compteur du compte visé par le défi, pas de toute l’IP', async () => {
    const app = appWith(2);
    const send = (target: string) => request(app).post('/code').set('X-Challenge-User', target).send({ code: '123456' });
    expect([(await send('x')).status, (await send('x')).status, (await send('x')).status]).toEqual([204, 204, 429]);
    expect((await send('y')).status).toBe(204);
  });

  it('seconde étape de connexion : un email différent dans chaque envoi ne donne pas un compteur neuf', async () => {
    const app = appWith(2);
    const send = (n: number) => request(app).post('/code').set('X-Challenge-User', 'x').send({ email: `leurre${n}@example.ma` });
    expect([(await send(1)).status, (await send(2)).status, (await send(3)).status]).toEqual([204, 204, 429]);
  });

  it('sans identité (ni email, ni session, ni défi valide) : compteur commun à l’IP, comme avant', async () => {
    const app = appWith(2);
    const send = () => request(app).post('/code').send({ code: '123456' });
    expect([(await send()).status, (await send()).status, (await send()).status]).toEqual([204, 204, 429]);
  });

  it('clé : défi signé, puis email (normalisé), puis session ; un défi illisible ne casse rien', async () => {
    const req = (o: Record<string, unknown>) => ({ ip: '203.0.113.7', body: {}, ...o }) as never;
    expect(await authLimitKey(req({ body: { email: ' Dr@Wisal.ma ' } }))).toBe('203.0.113.7|dr@wisal.ma');
    expect(await authLimitKey(req({ auth: { userId: 'u1' } }))).toBe('203.0.113.7|u:u1');
    expect(await authLimitKey(req({}), () => 'u2')).toBe('203.0.113.7|u:u2');
    expect(await authLimitKey(req({}), async () => { throw new Error('jeton invalide'); })).toBe('203.0.113.7|');
  });
});
