import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { sessions, users } from '../src/db/schema.js';
import { agent, app, login, registeredAgent, resetDb } from './helpers.js';
import { jusqua } from './tools/processus.js';

/**
 * PostgreSQL coupé pendant la vérification de la session (S9) : 503, jamais 401. Le site et l'admin prennent un 401 pour une
 * fin de session et déconnectent la personne. L'accès reste refusé, les cookies restent en place.
 */
let admin: pg.Client;
let base: string;
beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  base = url.pathname.slice(1);
  url.pathname = '/postgres';
  admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
});
afterAll(() => admin.end());

/** Coupe vraiment la base de test : plus de connexion acceptée, celles en cours fermées. */
async function baseCoupee<T>(action: () => Promise<T>): Promise<T> {
  const nom = admin.escapeIdentifier(base);
  await admin.query(`alter database ${nom} with allow_connections false`);
  try {
    await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1', [base]);
    return await action();
  } finally {
    await admin.query(`alter database ${nom} with allow_connections true`);
    await jusqua('base revenue', () => db.$count(users).then(() => true, () => false), 10_000, 100);
  }
}

const cookie = (res: request.Response, nom: string) => ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${nom}=`))?.split(';')[0]?.split('=').slice(1).join('=');

describe('base coupée pendant la vérification de session (S9)', () => {
  it('503 partout, cookies gardés ; jeton absent, faux ou révoqué : toujours 401 ; la session reprend au retour de la base', async () => {
    await resetDb();
    await registeredAgent();
    const ag = await agent();
    const res = await login(ag, 'dr.amal@example.ma', 'MotDePasse2026');
    const [at, rt] = [cookie(res, 'wisal_at')!, cookie(res, 'wisal_rt')!];
    const envoyer = (methode: 'get' | 'post', url: string, c: Record<string, string>) =>
      request(app)[methode](url).set('Cookie', [...Object.entries(c).map(([k, v]) => `${k}=${v}`), `wisal_csrf=${ag.csrf}`]).set('X-CSRF-Token', ag.csrf).send(methode === 'post' ? {} : undefined).then((r) => r);

    const panne = await baseCoupee(async () => ({
      exigee: await envoyer('get', '/api/auth/me', { wisal_at: at }),
      facultative: await envoyer('get', '/api/supply/cart', { wisal_at: at }),
      ecriture: await envoyer('post', '/api/equip/my-resales', { wisal_at: at }),
      renouvellement: await envoyer('post', '/api/auth/refresh', { wisal_rt: rt }),
      sans: await envoyer('get', '/api/auth/me', {}),
      faux: await envoyer('get', '/api/auth/me', { wisal_at: `${at.slice(0, -4)}AAAA` }),
    }));
    for (const nom of ['exigee', 'facultative', 'ecriture', 'renouvellement'] as const) {
      const r = panne[nom];
      expect([nom, r.status, r.body.code, r.body.message]).toEqual([nom, 503, 'SERVICE_UNAVAILABLE', 'Service momentanément indisponible. Réessayez dans quelques instants.']);
      expect(cookie(r, 'wisal_at'), nom).toBeUndefined();
      expect(cookie(r, 'wisal_rt'), nom).toBeUndefined();
      expect(JSON.stringify(r.body)).not.toMatch(/database|connection|select/i);
    }
    expect([panne.sans.status, panne.sans.body.code]).toEqual([401, 'UNAUTHORIZED']);
    expect([panne.faux.status, panne.faux.body.code]).toEqual([401, 'TOKEN_EXPIRED']);

    // Même session, mêmes jetons
    expect((await envoyer('get', '/api/auth/me', { wisal_at: at })).status).toBe(200);
    expect((await envoyer('post', '/api/auth/refresh', { wisal_rt: rt })).status).toBe(200);
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.userId, u!.id));
    const revoquee = await envoyer('get', '/api/auth/me', { wisal_at: at });
    expect([revoquee.status, revoquee.body.code]).toEqual([401, 'UNAUTHORIZED']);
  });
});
