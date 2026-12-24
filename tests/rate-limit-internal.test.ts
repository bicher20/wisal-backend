import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('une écriture met un seul ordre en file : la confirmation dépend de sa réussite (B3)', async () => {
    vi.resetModules();
    const ordres: { data: unknown; opts: unknown }[] = [];
    vi.doMock('../src/shared/jobs/producteur.js', () => ({ FileProductrice: class { ajouter = async (_t: string, data: unknown, opts: unknown) => void ordres.push({ data, opts }); } }));
    vi.doMock('../src/config/env.js', () => ({ isTest: false, isProd: false, env: { SITE_REVALIDATE_URL: 'http://site.test', REVALIDATE_TOKEN: 'r'.repeat(40), LOG_LEVEL: 'silent' } }));
    try {
      const { requestSiteRevalidation } = await import('../src/shared/revalidate.js');
      await requestSiteRevalidation(['campus-events', 'sitemap']);
      expect(ordres).toEqual([{ data: { tags: ['campus-events', 'sitemap'] }, opts: {} }]);
      // Demandé depuis une transaction ouverte
      await requestSiteRevalidation(['immo-listings'], 5000);
      expect(ordres[1]!.opts).toEqual({ delay: 5000 });
    } finally {
      vi.doUnmock('../src/shared/jobs/producteur.js');
      vi.doUnmock('../src/config/env.js');
      vi.resetModules();
    }
  });

  describe('traitement des ordres par le worker', () => {
    const monter = async (refus = 0) => {
      const { creerTraitement } = await import('../src/shared/revalidate.js');
      const appels: { a: number; tags: string[] }[] = [], confirmations: { tags: string[]; delai: number }[] = [];
      let reste = refus;
      const traiter = creerTraitement({
        appeler: async (tags) => {
          if (reste-- > 0) throw new Error('site en redémarrage');
          appels.push({ a: Date.now(), tags });
        },
        confirmer: async (tags, delai) => void confirmations.push({ tags, delai }),
      });
      return { traiter, appels, confirmations };
    };
    beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => void vi.useRealTimers());

    it('écriture isolée : ordre immédiat, confirmé à 5 s et à 60 s', async () => {
      const { traiter, appels, confirmations } = await monter();
      const fini = traiter('revalidate', ['campus-events']);
      await vi.advanceTimersByTimeAsync(0);
      await fini;
      expect(appels).toEqual([{ a: 1_000_000, tags: ['campus-events'] }]);
      expect(confirmations).toEqual([{ tags: ['campus-events'], delai: 5_000 }, { tags: ['campus-events'], delai: 60_000 }]);
    });
    it('site qui refuse : la tâche échoue pour être reprise, et rien n’est confirmé avant un ordre reçu (B3)', async () => {
      const { traiter, appels, confirmations } = await monter(1);
      const premier = traiter('revalidate', ['a']);
      const verdict = expect(premier).rejects.toThrow('redémarrage');
      await vi.advanceTimersByTimeAsync(0);
      await verdict;
      expect([appels, confirmations]).toEqual([[], []]);
      const reprise = traiter('revalidate', ['a']);
      await vi.advanceTimersByTimeAsync(1_000);
      await reprise;
      expect(appels).toHaveLength(1);
      expect(confirmations.map((c) => c.delai)).toEqual([5_000, 60_000]);
    });
    it('confirmation non mise en file : la tâche échoue, elle sera reprise', async () => {
      const { creerTraitement } = await import('../src/shared/revalidate.js');
      const verdict = expect(creerTraitement({ appeler: async () => undefined, confirmer: async () => { throw new Error('Redis'); } })('revalidate', ['a'])).rejects.toThrow('Redis');
      await vi.advanceTimersByTimeAsync(0);
      await verdict;
    });
    it('une confirmation n’en demande pas d’autre', async () => {
      const { traiter, appels, confirmations } = await monter();
      const fini = traiter('confirmation', ['a']);
      await vi.advanceTimersByTimeAsync(0);
      await fini;
      expect(appels).toHaveLength(1);
      expect(confirmations).toEqual([]);
    });
    it('rafale de 300 écritures en 3 s : premier ordre immédiat, un appel par seconde, aucune écriture oubliée (B4)', async () => {
      const { traiter, appels, confirmations } = await monter();
      const finis: Promise<void>[] = [];
      const ecrite = new Map<string, number>();
      for (let i = 0; i < 300; i++) {
        ecrite.set(`immo-listing-${i}`, Date.now());
        finis.push(traiter('revalidate', ['immo-listings', `immo-listing-${i}`]));
        await vi.advanceTimersByTimeAsync(10);
      }
      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.all(finis);
      expect(appels[0]!.a).toBe(1_000_000);
      // Au plus 50 étiquettes par appel, comme l'accepte le site
      expect(appels.every((a) => a.tags.length <= 50)).toBe(true);
      expect(appels.length).toBeLessThan(12);
      expect(appels.filter((a) => a.tags.includes('immo-listings')).length).toBeLessThanOrEqual(5);
      // Chaque fiche est vidée après son écriture, au plus une seconde plus tard
      for (const [tag, a] of ecrite) {
        const ordre = appels.find((x) => x.tags.includes(tag))!;
        expect(ordre.a - a).toBeGreaterThanOrEqual(0);
        expect(ordre.a - a).toBeLessThanOrEqual(1_000);
      }
      expect(confirmations.length).toBeLessThan(24);
    });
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
