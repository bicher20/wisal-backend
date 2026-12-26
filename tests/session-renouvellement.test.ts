import { eq, isNull, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, sessions, users } from '../src/db/schema.js';
import { ACCESS_TTL_SEC, REFRESH_TTL_SEC } from '../src/modules/auth/cookies.js';
import { revokeAllSessions, rotateSession } from '../src/modules/auth/session.service.js';
import { agent, app, login, registeredAgent, resetDb } from './helpers.js';
import { during } from './simultane.js';

/** Renouvellement de la session : réponse perdue (S-1), jeton d'accès expiré sur une route ouverte à tous (S-2). */
beforeEach(resetDb);

const EMAIL = 'dr.amal@example.ma';
const setCookie = (res: request.Response, name: string) => ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
const value = (res: request.Response, name: string) => setCookie(res, name)?.split(';')[0]?.split('=').slice(1).join('=');
const cleared = (res: request.Response, name: string) => /Expires=Thu, 01 Jan 1970/.test(setCookie(res, name) ?? '');
const active = () => db.select().from(sessions).where(isNull(sessions.revokedAt));

/** Session connectée, jetons gardés à la main : le « navigateur » choisit lequel il présente. */
async function connected() {
  await registeredAgent();
  await db.delete(sessions);
  const ag = await agent();
  const res = await login(ag, EMAIL, 'MotDePasse2026');
  const send = (method: 'get' | 'post', url: string, cookies: Record<string, string>, ua?: string) => {
    const r = request(app)[method](url).set('Cookie', [...Object.entries(cookies).map(([k, v]) => `${k}=${v}`), `wisal_csrf=${ag.csrf}`]).set('X-CSRF-Token', ag.csrf);
    return ua ? r.set('User-Agent', ua) : r;
  };
  // Comme un navigateur : la redirection d'un renouvellement croisé est suivie, ici toujours avec l'ancien jeton (réponse perdue ou vol)
  const refresh = (rt: string, ua?: string) => send('post', '/api/auth/refresh', { wisal_rt: rt }, ua).redirects(1);
  return { at: value(res, 'wisal_at')!, rt: value(res, 'wisal_rt')!, send, refresh };
}

describe('réponse de renouvellement perdue (S-1)', () => {
  it('le jeton tout juste remplacé rend la même session, sans en ouvrir une deuxième', async () => {
    const { rt, send, refresh } = await connected();
    const lost = await refresh(rt).expect(200);
    const again = await refresh(rt);
    expect(again.status).toBe(200);
    // Même jeton de remplacement : peu importe laquelle des deux réponses arrive en dernier
    expect(value(again, 'wisal_rt')).toBe(value(lost, 'wisal_rt'));
    expect(await active()).toHaveLength(1);
    await send('get', '/api/auth/me', { wisal_at: value(again, 'wisal_at')! }).expect(200);
    await refresh(value(again, 'wisal_rt')!).expect(200);
    expect(await active()).toHaveLength(1);
  });

  it('deux renouvellements simultanés du même jeton : une seule session valide', async () => {
    const { rt, refresh } = await connected();
    const [a, b] = await Promise.all([refresh(rt), refresh(rt)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(value(a, 'wisal_rt')).toBe(value(b, 'wisal_rt'));
    expect(await active()).toHaveLength(1);
  });

  it('après 30 s, ou si le remplaçant a déjà servi, le rejeu reste un vol : tout est révoqué', async () => {
    const { rt, refresh } = await connected();
    await refresh(rt).expect(200);
    await db.execute(sql`update sessions set revoked_at = now() - interval '31 seconds' where replaced_by_id is not null`);
    await refresh(rt).expect(401);
    expect(await active()).toHaveLength(0);

    const second = await connected2();
    const r1 = await refresh(second).expect(200);
    await refresh(value(r1, 'wisal_rt')!).expect(200);
    await refresh(second).expect(401);
    expect(await active()).toHaveLength(0);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.refresh_reuse_detected'))).toHaveLength(2);
  });

  it('un autre navigateur ne profite pas du délai', async () => {
    const { rt, refresh } = await connected();
    await refresh(rt).expect(200);
    await refresh(rt, 'Autre navigateur').expect(401);
    expect(await active()).toHaveLength(0);
  });

  it('la déconnexion et la désactivation du compte coupent aussi le délai', async () => {
    const { rt, send, refresh } = await connected();
    await refresh(rt).expect(200);
    // Déconnexion avec l'ancien jeton : le remplaçant, jamais reçu, est révoqué aussi
    await send('post', '/api/auth/logout', { wisal_rt: rt }).expect(204);
    expect(await active()).toHaveLength(0);
    await refresh(rt).expect(401);

    const other = await connected2();
    await refresh(other).expect(200);
    await db.update(users).set({ status: 'disabled' });
    await refresh(other).expect(401);
  });

  it('fermer une session de la liste, renouvelée entre-temps, la ferme vraiment', async () => {
    const { rt, refresh } = await connected();
    const [shown] = await active();
    const r1 = await refresh(rt).expect(200);
    const ag = await agent();
    await login(ag, EMAIL, 'MotDePasse2026');
    await ag.a.delete(`/api/account/sessions/${shown!.id}`).set('X-CSRF-Token', ag.csrf).expect(204);
    await refresh(value(r1, 'wisal_rt')!).expect(401);
    await refresh(rt).expect(401);
  });
});

/** Nouvelle connexion du même compte : son jeton de renouvellement. */
async function connected2() {
  const ag = await agent();
  return value(await login(ag, EMAIL, 'MotDePasse2026'), 'wisal_rt')!;
}

describe('site et admin ouverts ensemble', () => {
  const journal = () => db.select({ action: auditLogs.action }).from(auditLogs).where(sql`${auditLogs.action} like 'auth.refresh%'`);

  it('dix renouvellements croisés : toujours connecté, aucun rejeu compté', async () => {
    await registeredAgent();
    await db.delete(sessions);
    const ag = await agent();
    await login(ag, EMAIL, 'MotDePasse2026');
    // Même porte-cookies pour les deux onglets, comme dans un navigateur
    const tab = () => ag.a.post('/api/auth/refresh').set('X-CSRF-Token', ag.csrf).redirects(1);
    for (let i = 0; i < 10; i++) {
      const both = await Promise.all([tab(), tab()]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      await ag.get('/api/auth/me').expect(200);
    }
    expect(await active()).toHaveLength(1);
    expect(await journal()).toEqual([]);
  }, 30_000);

  it('un jeton volé rejoué ne reçoit rien au premier essai ; il insiste : compté, puis tout est révoqué au quatrième', async () => {
    const { rt, send, refresh } = await connected();
    let current = rt;
    for (let i = 1; i <= 4; i++) {
      const victim = await refresh(current).expect(200);
      const probe = await send('post', '/api/auth/refresh', { wisal_rt: current });
      expect([probe.status, value(probe, 'wisal_rt'), value(probe, 'wisal_at')]).toEqual([307, undefined, undefined]);
      // `reprise` ne contourne rien : l'ancien jeton reste un rejeu compté
      const insists = await send('post', '/api/auth/refresh?reprise=1', { wisal_rt: current });
      expect(insists.status).toBe(i < 4 ? 200 : 401);
      current = value(victim, 'wisal_rt')!;
    }
    expect(await active()).toHaveLength(0);
  });

  it('`reprise` avec le jeton neuf : aucun jeton rendu ; passé 30 s, renouvellement ordinaire', async () => {
    const { rt, send, refresh } = await connected();
    const next = value(await refresh(rt).expect(200), 'wisal_rt')!;
    const again = () => send('post', '/api/auth/refresh?reprise=1', { wisal_rt: next });
    expect(value(await again().expect(200), 'wisal_rt')).toBeUndefined();
    await db.update(sessions).set({ createdAt: new Date(Date.now() - 31_000) }).where(isNull(sessions.revokedAt));
    expect(value(await again().expect(200), 'wisal_rt')).toBeDefined();
  });
});

describe('rejeux limités et révocations simultanées (B5, E1 et E9)', () => {
  const trace = async (action: string) => (await db.select().from(auditLogs).where(eq(auditLogs.action, action))).length;

  it('trois réponses perdues en 24 h au plus ; la quatrième révoque toute la connexion et reste au journal', async () => {
    const { rt, refresh } = await connected();
    let current = rt;
    for (let i = 0; i < 3; i++) {
      await refresh(current).expect(200);
      // Requêtes simultanées pour un même renouvellement : un seul incident
      const [again] = await Promise.all([refresh(current).expect(200), refresh(current).expect(200)]);
      expect(await trace('auth.refresh_replayed')).toBe(i + 1);
      current = value(again!, 'wisal_rt')!;
    }
    await refresh(current).expect(200);
    await refresh(current).expect(401);
    expect(await active()).toHaveLength(0);
    expect([await trace('auth.refresh_replay_limit'), await trace('auth.refresh_reuse_detected')]).toEqual([1, 1]);
  });

  it('les incidents de plus de 24 h, ou d’une autre connexion, ne comptent pas', async () => {
    const { rt, refresh } = await connected();
    const [s] = await active();
    const old = (familyId: string, createdAt: Date) => ({ action: 'auth.refresh_replayed', targetType: 'session_family', targetId: familyId, meta: { sessionId: crypto.randomUUID() }, createdAt });
    await db.insert(auditLogs).values([1, 2, 3].flatMap(() => [old(s!.familyId, new Date(Date.now() - 25 * 3600_000)), old(crypto.randomUUID(), new Date())]));
    await refresh(rt).expect(200);
    await refresh(rt).expect(200);
  });

  it.each(['déconnexion', 'toutes les sessions'])('%s pendant un renouvellement : la session tout juste créée est révoquée aussi', async (kind) => {
    const { rt, send } = await connected();
    const uid = (await active())[0]!.userId;
    await during(
      (tx) => rotateSession(tx as typeof db, rt, {}),
      () => (kind === 'déconnexion' ? send('post', '/api/auth/logout', { wisal_rt: rt }).then(() => undefined) : revokeAllSessions(db, uid)),
    );
    expect(await active()).toHaveLength(0);
  });
});

describe('jeton d’accès expiré sur une route ouverte à tous (S-2)', () => {
  const maxAge = (res: request.Response, name: string) => Number(/Max-Age=(\d+)/.exec(setCookie(res, name) ?? '')?.[1]);

  it('le cookie d’accès dure autant que celui de renouvellement', async () => {
    const { rt, refresh } = await connected();
    const res = await refresh(rt).expect(200);
    expect(maxAge(res, 'wisal_at')).toBe(REFRESH_TTL_SEC);
    expect(maxAge(res, 'wisal_rt')).toBe(REFRESH_TTL_SEC);
  });

  it('expiré : 401 TOKEN_EXPIRED ; absent, illisible ou session révoquée : visiteur', async () => {
    const { at, send } = await connected();
    const cart = (cookies: Record<string, string>) => send('get', '/api/supply/cart', cookies);
    expect((await cart({ wisal_at: at })).status).toBe(200);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + (ACCESS_TTL_SEC + 5) * 1000 });
    try {
      const res = await cart({ wisal_at: at });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('TOKEN_EXPIRED');
      // Signature fausse : jamais « expiré »
      expect((await cart({ wisal_at: `${at.slice(0, -4)}AAAA` })).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect((await cart({})).status).toBe(200);
    expect((await cart({ wisal_at: 'illisible' })).status).toBe(200);
    await db.update(sessions).set({ revokedAt: new Date() });
    expect((await cart({ wisal_at: at })).status).toBe(200);
  });

  it('renouvellement refusé : cookies effacés, même sans jeton de renouvellement', async () => {
    const { at, send, refresh } = await connected();
    for (const res of [await refresh('jeton-inconnu'), await send('post', '/api/auth/refresh', { wisal_at: at })]) {
      expect(res.status).toBe(401);
      expect(cleared(res, 'wisal_at')).toBe(true);
      expect(cleared(res, 'wisal_rt')).toBe(true);
    }
  });

  it('panne pendant le renouvellement : les cookies restent', async () => {
    const { rt, refresh } = await connected();
    const down = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('base indisponible'));
    try {
      const res = await refresh(rt);
      expect(res.status).toBe(503);
      expect(setCookie(res, 'wisal_at')).toBeUndefined();
      expect(setCookie(res, 'wisal_rt')).toBeUndefined();
    } finally {
      down.mockRestore();
    }
    await refresh(rt).expect(200);
  });
});
