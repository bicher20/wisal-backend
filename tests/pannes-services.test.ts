import http from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emailDeliveries, sessions, staffNotifications, users } from '../src/db/schema.js';
import { eq } from 'drizzle-orm';
import { listObjects } from '../src/modules/authz/authz.service.js';
import { resetFgaClient } from '../src/modules/authz/fga.js';
import { agent, app, login, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { attendre, jusqua, lancerApi, mandataireRedis, type Mandataire } from './tools/processus.js';

/** Base ou OpenFGA arrêtés ou figés (controles/B3.md, T4 ; lots/D1.md) : 503 et un message clair, jamais 500, 403 ni silence. */
const INDISPONIBLE = [503, 'SERVICE_UNAVAILABLE', 'Service momentanément indisponible. Réessayez dans quelques instants.'];
const vu = (r: { status: number; body: { code?: string; message?: string } }) => [r.status, r.body.code, r.body.message];
const cookie = (res: request.Response, nom: string) => ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${nom}=`));

describe('base coupée', () => {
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

  it('déconnexion : 503 et cookies effacés ; page publique avec un jeton faux : 503 ; au retour, la déconnexion ferme la session', async () => {
    await resetDb();
    await registeredAgent();
    const ag = await agent();
    await login(ag, 'dr.amal@example.ma', 'MotDePasse2026');
    const { sortie, publique } = await baseCoupee(async () => ({
      sortie: await ag.post('/api/auth/logout'),
      publique: await request(app).get('/api/immo/listings').set('Cookie', 'wisal_at=faux'),
    }));
    expect(vu(sortie)).toEqual(INDISPONIBLE);
    for (const nom of ['wisal_at', 'wisal_rt']) expect(cookie(sortie, nom), nom).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(vu(publique)).toEqual(INDISPONIBLE);
    expect(JSON.stringify([sortie.body, publique.body])).not.toMatch(/database|connection|select/i);
    expect((await ag.get('/api/auth/me')).status).toBe(401);
    const second = await agent();
    await login(second, 'dr.amal@example.ma', 'MotDePasse2026');
    const ouvertes = async () => (await db.select().from(sessions)).filter((s) => !s.revokedAt).length;
    const n = await ouvertes();
    await second.post('/api/auth/logout').expect(204);
    expect(await ouvertes()).toBe(n - 1);
  });
});

describe('base figée : connexion ouverte, aucune réponse (vraie API derrière un mandataire)', () => {
  let m: Mandataire | undefined;
  let api: Awaited<ReturnType<typeof lancerApi>> | undefined;
  afterAll(async () => {
    await api?.arreter();
    await m?.fermer();
  });

  it('503 en moins de deux délais, plusieurs fois de suite ; tout reprend quand elle répond', async () => {
    m = await mandataireRedis(process.env.DATABASE_URL!); // mandataire TCP : la cible est ici PostgreSQL
    api = await lancerApi({ DATABASE_URL: m.url, DATABASE_TIMEOUT_MS: '2000', HEALTH_CHECK_TIMEOUT_MS: '5000' });
    const lire = async () => {
      const debut = Date.now();
      const r = await fetch(`${api!.base}/api/immo/listings`, { signal: AbortSignal.timeout(20_000) });
      return { statut: [r.status, ((await r.json()) as { code?: string }).code], ms: Date.now() - debut };
    };
    expect((await lire()).statut[0]).toBe(200);
    m.figer();
    await attendre(100);
    for (let i = 0; i < 3; i++) {
      const r = await lire();
      expect(r.statut).toEqual([503, 'SERVICE_UNAVAILABLE']);
      expect(r.ms).toBeLessThan(6000);
    }
    await m.retablir();
    await jusqua('API de nouveau servie', async () => (await lire()).statut[0] === 200, 15_000, 500);
    for (let i = 0; i < 5; i++) expect((await lire()).statut[0]).toBe(200);
  }, 180_000);
});

describe('OpenFGA', () => {
  const reglages = { url: env.OPENFGA_API_URL, magasin: env.OPENFGA_STORE_ID, cle: env.OPENFGA_API_TOKEN };
  const modifiable = env as { HEALTH_CHECK_TIMEOUT_MS: number; OPENFGA_API_URL: string; OPENFGA_STORE_ID: string | undefined; OPENFGA_API_TOKEN: string | undefined };
  const regler = (r: Partial<typeof reglages>) => {
    const v = { ...reglages, ...r };
    Object.assign(modifiable, { OPENFGA_API_URL: v.url, OPENFGA_STORE_ID: v.magasin, OPENFGA_API_TOKEN: v.cle });
    resetFgaClient();
  };
  afterEach(() => regler({}));
  const sante = async () => {
    const r = await request(app).get('/health/ready');
    return { statut: r.status, status: r.body.status, openfga: r.body.checks.openfga, texte: r.text };
  };

  it('/health/ready : ok, puis ko si coupé, figé, clé refusée ou magasin absent ; ni le code HTTP ni status ne changent, rien ne fuit', async () => {
    modifiable.HEALTH_CHECK_TIMEOUT_MS = 3000; // poste ou CI lents : seule la sonde OpenFGA est essayée ici
    await resetDb();
    expect(await sante()).toMatchObject({ statut: 200, status: 'ok', openfga: 'ok' });
    const recues: (string | undefined)[] = [];
    const serveur = http.createServer((req, res) => {
      recues.push(req.headers.authorization);
      if (req.headers.authorization === 'Bearer figee') return; // jamais de réponse
      res.writeHead(req.headers.authorization === 'Bearer bonne-cle' ? 200 : 401).end('{"code":"unauthenticated","message":"secret interne"}');
    });
    await new Promise<void>((r) => serveur.listen(0, '127.0.0.1', r));
    const faux = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
    try {
      regler({ url: faux, cle: 'bonne-cle' });
      expect((await sante()).openfga).toBe('ok');
      for (const [nom, r] of [
        ['coupé', { url: 'http://127.0.0.1:9' }],
        ['clé refusée', { url: faux, cle: 'mauvaise-cle' }],
        ['figé', { url: faux, cle: 'figee' }],
        ['magasin absent', { magasin: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }],
        ['magasin non réglé', { magasin: undefined }],
      ] as const) {
        regler(r);
        const debut = Date.now();
        const s = await sante();
        expect([nom, s.statut, s.status, s.openfga]).toEqual([nom, 200, 'ok', 'ko']);
        expect(Date.now() - debut, nom).toBeLessThan(env.HEALTH_CHECK_TIMEOUT_MS + 1500);
        expect(s.texte, nom).not.toMatch(/secret|cle|127\.0\.0\.1|01ARZ|unauth/i);
      }
      expect(recues).toContain('Bearer mauvaise-cle');
    } finally {
      serveur.closeAllConnections();
      serveur.close();
    }
  });

  it('actions protégées : 503 et un message clair, jamais 403 ; pages publiques servies ; droits rendus au retour', async () => {
    await resetDb();
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const dr = await registeredAgent();
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    regler({ url: 'http://127.0.0.1:9' });
    for (const url of ['/api/admin/overview', '/api/admin/crm/leads', `/api/admin/crm/leads/${u!.id}`, '/api/admin/accounts/users', '/api/admin/chat']) expect([url, ...vu(await boss.get(url))]).toEqual([url, ...INDISPONIBLE]);
    expect(vu(await boss.post(`/api/admin/credits/${u!.id}`, { amount: 5, channel: 'phone', note: 'Geste' }))).toEqual(INDISPONIBLE);
    // Profil : jamais une liste de droits vide pour l'équipe ; un client n'en dépend pas
    const moi = await boss.get('/api/auth/me');
    expect(vu(moi)).toEqual(INDISPONIBLE);
    expect(cookie(moi, 'wisal_at')).toBeUndefined();
    expect((await dr.get('/api/auth/me')).status).toBe(200);
    expect((await dr.get('/api/equip/products')).status).toBe(200);
    expect((await dr.get('/api/equip/products/inconnu')).status).toBe(404);
    expect((await dr.get('/api/supply/products/inconnu')).status).toBe(404);
    regler({});
    expect((await boss.get('/api/admin/crm/leads')).status).toBe(200);
    expect((await boss.get('/api/auth/me')).body.staffPermissions).toContain('can_manage_leads');
    expect((await dr.get('/api/admin/crm/leads')).status).toBe(403);
  });

  /** Serveur devant le vrai OpenFGA : `panne` traite l'essai n° n et rend vrai, sinon l'appel est transmis. */
  async function devant<T>(panne: (n: number, res: http.ServerResponse) => boolean, action: (essais: () => number) => Promise<T>): Promise<T> {
    let n = 0;
    const serveur = http.createServer((req, res) => {
      const corps: Buffer[] = [];
      req.on('data', (d: Buffer) => corps.push(d)).on('end', () => {
        if (panne(++n, res)) return;
        void fetch(`${reglages.url}${req.url}`, { method: req.method!, headers: { 'content-type': 'application/json' }, body: Buffer.concat(corps) })
          .then(async (r) => res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text()));
      });
    });
    await new Promise<void>((r) => serveur.listen(0, '127.0.0.1', r));
    regler({ url: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}` });
    try {
      return await action(() => n);
    } finally {
      regler({});
      serveur.closeAllConnections();
      serveur.close();
    }
  }
  const couper = (res: http.ServerResponse) => !!res.destroy();
  const repondre = (statut: number, entetes = {}) => (res: http.ServerResponse) => !!res.writeHead(statut, { 'content-type': 'application/json', ...entetes }).end('{"code":"x","message":"x"}');

  it('panne qui dure : trois essais au plus, 503 en quelques secondes, même figé ou s’il demande d’attendre', async () => {
    await resetDb();
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    // Le nombre d'essais ne dépend pas de la vitesse de la machine ; la durée, si : 6 s attendues, plus de 30 s sans borne
    for (const [nom, panne] of [
      ['coupé', couper],
      ['erreur 503', repondre(503)],
      ['limité', repondre(429)],
      ['limité, attendre 30 s', repondre(429, { 'retry-after': '30' })],
      ['figé', () => true],
    ] as const) {
      await devant((_n, res) => panne(res), async (essais) => {
        const debut = Date.now();
        const r = await boss.get('/api/admin/crm/leads');
        const ms = Date.now() - debut;
        expect.soft([nom, ...vu(r)]).toEqual([nom, ...INDISPONIBLE]);
        expect.soft(essais(), nom).toBeLessThanOrEqual(3);
        expect.soft(ms, nom).toBeLessThan(20_000);
      });
    }
  }, 180_000);

  it('incident bref (coupure, 503, 429) : repris sans que personne le voie ; un refus reste un refus', async () => {
    await resetDb();
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const dr = await registeredAgent();
    for (const [nom, panne] of [
      ['coupé', couper],
      ['erreur 503', repondre(503)],
      ['limité', repondre(429)],
      ['limité, attendre 1 s', repondre(429, { 'retry-after': '1' })],
    ] as const) {
      for (const [ag, statut] of [[boss, 200], [dr, 403]] as const) {
        await devant((n, res) => n === 1 && panne(res), async (essais) => {
          expect([nom, (await ag.get('/api/admin/crm/leads')).status]).toEqual([nom, statut]);
          expect(essais(), nom).toBeGreaterThan(1);
        });
      }
    }
  });

  it('liste d’objets : même borne, 503 et jamais une liste vide', async () => {
    await devant((_n, res) => couper(res), async (essais) => {
      await expect(listObjects('personne', 'can_view', 'lead')).rejects.toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
      expect(essais()).toBe(3);
    });
  });
});

describe('invitation en attente, adresse corrigée par l’équipe (T3)', () => {
  const enAttente = async (over: object = {}) => {
    await resetDb();
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const { id } = (await boss.post('/api/admin/accounts/users', { email: 'faute@example.ma', firstName: 'Salma', lastName: 'Idrissi', phone: '0661223344', accountType: 'candidate', sendInvite: false }).expect(201)).body as { id: string };
    await db.insert(emailDeliveries).values({ template: 'account_invite', recipients: ['faute@example.ma'], subject: 'S', audience: 'user', priority: 'critical', userId: id, status: 'queued', ...over });
    const { devOutbox } = await import('../src/shared/email/mailer.js');
    devOutbox.length = 0;
    const corriger = () => boss.a.patch(`/api/admin/accounts/users/${id}`).set('X-CSRF-Token', boss.csrf).send({ email: 'salma@example.ma' }).expect(200);
    const invitations = () => devOutbox.filter((m) => m.tag === 'account_invite').map((m) => m.to);
    const alertes = async () => (await db.select().from(staffNotifications)).filter((n) => n.title.startsWith('Invitation')).length;
    return { id, corriger, invitations, alertes };
  };

  it('elle repart à la bonne adresse avec un code neuf ; l’ancienne ne part plus', async () => {
    const d = await enAttente();
    await d.corriger();
    expect(d.invitations()).toEqual(['salma@example.ma']);
    expect(await d.alertes()).toBe(0);
    const lignes = await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'account_invite'));
    expect(lignes.map((l) => [l.recipients[0], l.status]).sort()).toEqual([['faute@example.ma', 'suppressed'], ['salma@example.ma', 'sent']]);
  });

  it('renvoi impossible (code demandé à l’instant) : l’équipe est prévenue ; aucune invitation en attente : rien ne part', async () => {
    const d = await enAttente();
    const { issueOtp } = await import('../src/modules/auth/otp.service.js');
    await issueOtp(db, d.id, 'reset_password');
    await d.corriger();
    expect([d.invitations(), await d.alertes()]).toEqual([[], 1]);
    const e = await enAttente({ status: 'sent' });
    await e.corriger();
    expect([e.invitations(), await e.alertes()]).toEqual([[], 0]);
  });
});
