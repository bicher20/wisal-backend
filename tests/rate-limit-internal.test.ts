import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createGlobalLimiter, isInternalRequest } from '../src/shared/middlewares/rateLimit.js';

const TOKEN = 'x'.repeat(40);

/** Mini-application : même limiteur, même « trust proxy » qu'en production (1 proxy : Caddy). */
function appWith(limit: number) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(createGlobalLimiter(limit, TOKEN));
  app.get('/ip', (req, res) => res.json({ ip: req.ip, internal: isInternalRequest(req, TOKEN) }));
  return app;
}

describe('limite globale et requêtes internes du site', () => {
  it('les requêtes du serveur du site avec le bon jeton ne sont jamais bridées', async () => {
    const app = appWith(3);
    for (let i = 0; i < 10; i++) {
      const r = await request(app).get('/ip').set('X-Wisal-Internal', TOKEN);
      expect(r.status).toBe(200);
      expect(r.body.internal).toBe(true);
    }
  });

  it('un mauvais jeton (ou sans jeton) est compté comme un visiteur ordinaire', async () => {
    const app = appWith(3);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await request(app).get('/ip').set('X-Wisal-Internal', 'y'.repeat(40))).status);
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.slice(3)).toEqual([429, 429]);
    // Jeton de mauvaise longueur : refusé sans erreur
    expect(isInternalRequest({ get: () => 'court' } as never, TOKEN)).toBe(false);
    // Aucun jeton configuré : rien n'est interne
    expect(isInternalRequest({ get: () => TOKEN } as never, undefined)).toBe(false);
  });

  it("un X-Forwarded-For forgé par le visiteur ne change pas la clé : seule l'IP ajoutée par Caddy compte", async () => {
    const app = appWith(2);
    // Caddy ajoute l'IP réelle (203.0.113.7) à droite de ce que le client a envoyé
    const send = (forged: string) => request(app).get('/ip').set('X-Forwarded-For', `${forged}, 203.0.113.7`);
    const first = await send('1.1.1.1');
    expect(first.body.ip).toBe('203.0.113.7');
    expect((await send('2.2.2.2')).status).toBe(200);
    // 3e requête du même visiteur malgré une fausse IP différente : bridée
    expect((await send('3.3.3.3')).status).toBe(429);
  });
});

describe('revalidation du site', () => {
  it('étiquettes par type de page', async () => {
    const { cmsTags } = await import('../src/shared/revalidate.js');
    expect(cmsTags({ type: 'legal', slug: 'cgv' })).toEqual(expect.arrayContaining(['cms-legal', 'cms-legal-fr-cgv', 'cms-legal-ar-cgv', 'cms-legal-cgv']));
    expect(cmsTags({ type: 'article', slug: 'ouvrir-son-cabinet' })).toEqual(expect.arrayContaining(['media-articles', 'media-article-ouvrir-son-cabinet']));
    // Étiquettes toujours sûres (format accepté par la route du site)
    for (const t of cmsTags({ type: 'page', slug: 'Bad Slug!' })) expect(t).toMatch(/^[a-z0-9][a-z0-9-]*$/);
  });

  it('chaque ordre est répété : une page en fabrication au premier ordre est refaite au second', async () => {
    vi.resetModules();
    const ordres: { data: unknown; opts: unknown }[] = [];
    vi.doMock('../src/shared/jobs/producteur.js', () => ({ FileProductrice: class { ajouter = async (_t: string, data: unknown, opts: unknown) => void ordres.push({ data, opts }); } }));
    vi.doMock('../src/config/env.js', () => ({ isTest: false, isProd: false, env: { SITE_REVALIDATE_URL: 'http://site.test', REVALIDATE_TOKEN: 'r'.repeat(40), LOG_LEVEL: 'silent' } }));
    try {
      const { requestSiteRevalidation } = await import('../src/shared/revalidate.js');
      await requestSiteRevalidation(['campus-events', 'sitemap']);
      expect(ordres).toEqual([{ data: { tags: ['campus-events', 'sitemap'] }, opts: {} }, { data: { tags: ['campus-events', 'sitemap'] }, opts: { delay: 5000 } }]);
      ordres.length = 0;
      // Demandé depuis une transaction ouverte : les deux ordres partent après elle
      await requestSiteRevalidation(['immo-listings'], 5000);
      expect(ordres.map((o) => o.opts)).toEqual([{ delay: 5000 }, { delay: 10_000 }]);
    } finally {
      vi.doUnmock('../src/shared/jobs/producteur.js');
      vi.doUnmock('../src/config/env.js');
      vi.resetModules();
    }
  });

  it("sans configuration : aucun appel ; avec configuration : POST authentifié, erreur levée si refus (pour reprise)", async () => {
    const mod = await import('../src/shared/revalidate.js');
    const { env } = await import('../src/config/env.js');
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: calls.length === 1 ? 200 : 401 });
    }) as unknown as typeof fetch;
    const saved = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
    try {
      (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = undefined;
      await mod.callSiteRevalidate(['cms-legal'], fake);
      expect(calls).toHaveLength(0);
      (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
      (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
      await mod.callSiteRevalidate(['cms-legal'], fake);
      expect(calls[0]!.url).toBe('http://site.test/api/revalidate');
      expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${'r'.repeat(40)}`);
      expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ tags: ['cms-legal'] });
      await expect(mod.callSiteRevalidate(['cms-legal'], fake)).rejects.toThrow(/401/);
    } finally {
      (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = saved.u;
      (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = saved.t;
    }
  });
});
