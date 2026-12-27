import http from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../src/db/client.js';
import { leads, leadStages, supplyOrders } from '../../src/db/schema.js';
import { redis } from '../../src/shared/jobs/redis.js';
import { cleanPageUrl, cleanSearchTerm, sanitizeProps, STATS_EVENTS } from '../../src/modules/stats/stats.catalog.js';
import { invalidateTrackingConfig } from '../../src/modules/stats/stats.collect.js';
import { purgeAudience } from '../../src/modules/stats/stats.jobs.js';
import { resetSearchConsoleClient } from '../../src/modules/stats/stats.searchconsole.js';
import { moroccoMidnight, periods, rateVital, weeklyAudience } from '../../src/modules/stats/stats.service.js';
import { resetUmamiClient } from '../../src/modules/stats/stats.umami.js';
import { setSetting, SETTINGS } from '../../src/modules/settings/settings.service.js';
import { agent, app, registeredAgent, resetDb, staffAgent } from '../helpers.js';

// ------------------------------------------------------------------ Faux Umami et faux Google

type Sent = { type: string; payload: Record<string, unknown>; ua: string | undefined };
const sent: Sent[] = [];
const umamiCalls: string[] = [];
let umamiMode: 'ok' | 'auth' = 'ok';
const WEBSITE = '11111111-2222-4333-8444-555555555555';
let umami: http.Server;
let umamiUrl = '';

let google: http.Server;
let googleUrl = '';
let googleMode: 'ok' | 'forbidden' = 'ok';
const googleCalls: { path: string; body: unknown }[] = [];
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

const json = (res: http.ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
const readBody = (req: http.IncomingMessage) => new Promise<string>((r) => {
  let b = '';
  req.on('data', (c: Buffer) => (b += c.toString()));
  req.on('end', () => r(b));
});

beforeAll(async () => {
  umami = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    const body = await readBody(req);
    umamiCalls.push(`${req.method} ${url.pathname}${url.search}`);
    if (url.pathname === '/api/send') {
      const b = JSON.parse(body) as { type: string; payload: Record<string, unknown> };
      sent.push({ ...b, ua: req.headers['user-agent'] });
      return json(res, 200, { ok: true });
    }
    if (umamiMode === 'auth' || req.headers.authorization !== 'Bearer umami_cle_de_test') return json(res, 401, { error: 'unauthorized' });
    const p = url.pathname.replace(`/api/websites/${WEBSITE}`, '');
    if (url.pathname === '/api/websites') return json(res, 200, { data: [{ id: WEBSITE, domain: 'wisal.ma' }] });
    if (p === '/stats') return json(res, 200, { pageviews: 120, visitors: 40, visits: 50, bounces: 20, totaltime: 5000, comparison: { pageviews: 100, visitors: 30, visits: 40, bounces: 10, totaltime: 4000 } });
    if (p === '/pageviews') return json(res, 200, { pageviews: [{ x: '2026-12-01', y: 60 }, { x: '2026-12-02', y: 60 }], sessions: [{ x: '2026-12-01', y: 25 }, { x: '2026-12-02', y: 25 }], compare: { pageviews: [{ x: '2026-11-29', y: 50 }], sessions: [{ x: '2026-11-29', y: 20 }] } });
    if (p === '/active') return json(res, 200, { visitors: 3 });
    if (p === '/metrics') {
      const type = url.searchParams.get('type');
      if (type === 'event') return json(res, 200, [{ x: 'fiche_vue', y: 30 }, { x: 'contact', y: 6 }]);
      if (type === 'referrer') return json(res, 200, [{ x: 'google.com', y: 20 }, { x: 'facebook.com', y: 5 }]);
      return json(res, 200, [{ x: `${type}-1`, y: 9 }]);
    }
    if (p === '/event-data/values') {
      const ev = url.searchParams.get('eventName');
      const prop = url.searchParams.get('propertyName');
      if (prop === 'rubrique') return json(res, 200, ev === 'fiche_vue' ? [{ value: 'immo', total: 30 }] : ev === 'contact' ? [{ value: 'immo', total: 6 }] : [{ value: 'immo', total: 4 }]);
      if (prop === 'terme') return json(res, 200, ev === 'recherche_sans_resultat' ? [{ value: 'fauteuil occasion agadir', total: 3 }, { value: 'dr dupont', total: 2 }] : [{ value: 'local casablanca', total: 12 }]);
      return json(res, 200, [{ value: '/immo/annonce/local-maarif', total: 8 }]);
    }
    if (p === '/performance/stats') return json(res, 200, { lcp: { p50: 1500, p75: 2100, p95: 3900 }, inp: { p50: 80, p75: 150, p95: 400 }, cls: { p50: 0.01, p75: 0.05, p95: 0.2 }, fcp: { p50: 900, p75: 1200, p95: 2000 }, ttfb: { p50: 200, p75: 300, p95: 900 }, count: 42 });
    if (p === '/performance/metrics') return json(res, 200, [{ name: '/immo', p50: 2000, p75: 2600, p95: 4000, count: 10 }]);
    return json(res, 404, { error: 'not found' });
  });
  await new Promise<void>((r) => umami.listen(0, '127.0.0.1', () => r()));
  umamiUrl = `http://127.0.0.1:${(umami.address() as AddressInfo).port}`;

  google = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    const raw = await readBody(req);
    googleCalls.push({ path: url.pathname, body: raw });
    if (url.pathname === '/token') {
      const assertion = new URLSearchParams(raw).get('assertion') ?? '';
      // L'assertion est un JWT signé RS256 émis par le compte de service
      const payload = JSON.parse(Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString()) as { iss: string; scope: string };
      if (payload.iss !== 'wisal-stats@projet.iam.gserviceaccount.com' || !payload.scope.includes('webmasters.readonly')) return json(res, 400, { error: 'invalid_grant' });
      return json(res, 200, { access_token: 'jeton-google', expires_in: 3600 });
    }
    if (req.headers.authorization !== 'Bearer jeton-google') return json(res, 401, {});
    if (googleMode === 'forbidden') return json(res, 403, { error: { message: 'User does not have sufficient permission' } });
    if (url.pathname.endsWith('/searchAnalytics/query')) {
      const b = JSON.parse(raw) as { dimensions: string[] };
      const dim = b.dimensions[0];
      if (dim === 'date') return json(res, 200, { rows: [{ keys: ['2026-12-01'], clicks: 10, impressions: 200, ctr: 0.05, position: 8 }, { keys: ['2026-12-02'], clicks: 30, impressions: 300, ctr: 0.1, position: 6 }] });
      if (dim === 'query') return json(res, 200, { rows: [{ keys: ['local cabinet dentaire casablanca'], clicks: 25, impressions: 300, ctr: 0.083, position: 4.2 }] });
      return json(res, 200, { rows: [{ keys: ['https://wisal.ma/immo'], clicks: 30, impressions: 400, ctr: 0.075, position: 5.1 }] });
    }
    if (url.pathname.endsWith('/sitemaps')) return json(res, 200, { sitemap: [{ path: 'https://wisal.ma/sitemap.xml', errors: '0', warnings: '1', contents: [{ type: 'web', submitted: '120' }] }] });
    if (url.pathname === '/v1/urlInspection/index:inspect') return json(res, 200, { inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed' } } });
    return json(res, 404, {});
  });
  await new Promise<void>((r) => google.listen(0, '127.0.0.1', () => r()));
  googleUrl = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => umami.close(r));
  await new Promise((r) => google.close(r));
});

const credentials = () => JSON.stringify({ type: 'service_account', client_email: 'wisal-stats@projet.iam.gserviceaccount.com', private_key: privateKey, private_key_id: 'k1', token_uri: `${googleUrl}/token` });

async function clearStatsCache() {
  const keys = await redis.keys('stats:*');
  if (keys.length) await redis.del(...keys);
}

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  umamiCalls.length = 0;
  googleCalls.length = 0;
  umamiMode = 'ok';
  googleMode = 'ok';
  process.env.UMAMI_URL = umamiUrl;
  process.env.UMAMI_API_KEY = 'umami_cle_de_test';
  delete process.env.UMAMI_WEBSITE_ID;
  delete process.env.UMAMI_DATABASE_URL;
  delete process.env.GOOGLE_SEARCH_CONSOLE_CREDENTIALS;
  process.env.GOOGLE_SEARCH_CONSOLE_BASE_URL = googleUrl;
  resetUmamiClient();
  resetSearchConsoleClient();
  invalidateTrackingConfig();
  await clearStatsCache();
});
afterEach(() => {
  for (const k of ['UMAMI_URL', 'UMAMI_API_KEY', 'UMAMI_WEBSITE_ID', 'GOOGLE_SEARCH_CONSOLE_CREDENTIALS', 'GOOGLE_SEARCH_CONSOLE_BASE_URL']) delete process.env[k];
  invalidateTrackingConfig();
});

/** Attend que le faux Umami ait reçu `n` envois (l'API n'attend pas Umami pour répondre). */
async function waitSent(n: number, ms = 3000) {
  const end = Date.now() + ms;
  while (sent.length < n && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return sent;
}
const settle = () => new Promise((r) => setTimeout(r, 250));
const collect = (body: unknown, headers: Record<string, string> = {}) => {
  const r = request(app).post('/api/stats/collect').set('Content-Type', 'text/plain').set('User-Agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1');
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return r.send(JSON.stringify(body));
};
const PAGE = 'http://localhost:3000';
/** Toute valeur personnelle d'un test : ne doit JAMAIS apparaître dans ce qui part vers Umami. */
const PII = ['dr.amal@example.ma', '0612345678', '+212 6 12 34 56 78', 'Amal Bennani'];
const expectNoPii = (items: unknown) => {
  const text = JSON.stringify(items);
  for (const p of PII) expect(text).not.toContain(p);
  expect(text).not.toMatch(/[\w.-]+@[\w-]+\.\w+/);
};

// ------------------------------------------------------------------ Catalogue

describe('plan de marquage : liste blanche et nettoyage', () => {
  it('ne garde que les propriétés prévues et des valeurs valides', () => {
    expect(sanitizeProps('contact', { rubrique: 'immo', canal: 'whatsapp', email: 'dr.amal@example.ma', telephone: '0612345678', ville: 'Casablanca Maârif' })).toEqual({ rubrique: 'immo', canal: 'whatsapp' });
    expect(sanitizeProps('fiche_vue', { rubrique: 'immo', fiche: '/immo/annonce/local-maarif?ref=x', a_la_une: 'true' })).toEqual({ rubrique: 'immo', a_la_une: true });
    expect(sanitizeProps('inconnu', { a: 1 })).toBeNull();
    expect(sanitizeProps('recherche', { terme: '  Local   CASABLANCA ', resultats: '12' })).toEqual({ terme: 'local casablanca', resultats: 12 });
  });

  it('masque un terme de recherche contenant un e-mail ou un numéro', () => {
    expect(cleanSearchTerm('dr.amal@example.ma')).toBe('[masqué]');
    expect(cleanSearchTerm('appeler 06 12 34 56 78')).toBe('[masqué]');
    expect(cleanSearchTerm('=HYPERLINK("x")')).toBe('hyperlink("x")');
    expect(cleanSearchTerm('fauteuil   Sirona')).toBe('fauteuil sirona');
  });

  it('nettoie les adresses : paramètres, identifiants et jetons retirés, campagnes gardées', () => {
    expect(cleanPageUrl('https://wisal.ma/immo?q=dr.amal%40example.ma&utm_source=google&page=2#avis')).toBe('/immo?utm_source=google');
    expect(cleanPageUrl('https://wisal.ma/espace/commandes/3f1c2b7e-1a2b-4c3d-8e9f-0a1b2c3d4e5f')).toBe('/espace/commandes/:id');
    expect(cleanPageUrl('https://wisal.ma/paiement/A1B2C3D4E5F6G7H8J9')).toBe('/paiement/:ref');
    expect(cleanPageUrl('https://wisal.ma/u/dr.amal@example.ma')).toBe('/u/:masque');
    expect(cleanPageUrl('javascript:alert(1)')).toBeNull();
  });

  it('chaque événement du catalogue a une source et un libellé ; les conversions sont côté serveur', () => {
    for (const [k, d] of Object.entries(STATS_EVENTS)) {
      expect(k).toMatch(/^[a-z_]+$/);
      expect(d.label.length).toBeGreaterThan(2);
      if ((d as { funnel?: string }).funnel === 'lead' || (d as { funnel?: string }).funnel === 'conversion') expect(d.source).toBe('server');
    }
  });
});

// ------------------------------------------------------------------ Collecte

describe('collecte (POST /api/stats/collect)', () => {
  it('configuration publique sans secret', async () => {
    const res = await request(app).get('/api/stats/config');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: true, pageviews: true, respectDoNotTrack: true });
    expect(res.body.events).toContain('fiche_vue');
    expect(res.body.events).not.toContain('demande_envoyee');
    expect(JSON.stringify(res.body)).not.toContain('umami_cle_de_test');
    delete process.env.UMAMI_URL;
    invalidateTrackingConfig();
    expect((await request(app).get('/api/stats/config')).body).toMatchObject({ enabled: false, events: [] });
  });

  it('transmet une page vue nettoyée avec l’IP et le navigateur du visiteur (géolocalisation, appareil)', async () => {
    const res = await collect({ t: 'pageview', u: `${PAGE}/immo?q=dr.amal@example.ma&utm_campaign=lancement`, r: 'https://www.google.com/search?q=dr.amal@example.ma', s: '390x844', l: 'fr-FR' });
    expect(res.status).toBe(204);
    const [hit] = await waitSent(1);
    expect(hit!.type).toBe('event');
    expect(hit!.payload).toMatchObject({ website: WEBSITE, hostname: 'localhost', url: '/immo?utm_campaign=lancement', referrer: 'https://www.google.com/search', screen: '390x844', language: 'fr-FR' });
    expect(hit!.payload.ip).toBeTruthy();
    expect(hit!.payload.userAgent).toContain('iPhone');
    expect(hit!.payload.name).toBeUndefined();
    expectNoPii(sent);
  });

  it('événement du site : propriétés hors liste blanche retirées (aucune donnée personnelle)', async () => {
    await collect({ t: 'event', n: 'contact', u: `${PAGE}/immo/annonce/local-maarif`, d: { rubrique: 'immo', canal: 'telephone', telephone: '0612345678', email: 'dr.amal@example.ma', nom: 'Amal Bennani', fiche: '/immo/annonce/local-maarif' } }).expect(204);
    const [hit] = await waitSent(1);
    expect(hit!.payload.name).toBe('contact');
    expect(hit!.payload.data).toEqual({ rubrique: 'immo', canal: 'telephone', fiche: '/immo/annonce/local-maarif' });
    expectNoPii(sent);
  });

  it('numéro affiché puis appel, même page : un seul contact ; autre canal ou autre page : un autre', async () => {
    const contact = (canal: string, page = '/immo/annonce/a') => collect({ t: 'event', n: 'contact', u: `${PAGE}${page}`, d: { rubrique: 'immo', canal, fiche: page } }).expect(204);
    for (const [c, p] of [['telephone'], ['telephone'], ['formulaire'], ['telephone', '/immo/annonce/b']] as const) await contact(c, p);
    await settle();
    expect(sent.map((h) => [(h.payload.data as { canal: string }).canal, h.payload.url])).toEqual([['telephone', '/immo/annonce/a'], ['formulaire', '/immo/annonce/a'], ['telephone', '/immo/annonce/b']]);
  });

  it('étapes suivantes, formulaires et vidéos : seulement des clés et un nombre', () => {
    expect(sanitizeProps('etape_suivante', { rubrique: 'immo', vers: 'finance', href: '/x?tel=0612345678' })).toEqual({ rubrique: 'immo', vers: 'finance' });
    expect(sanitizeProps('formulaire_commence', { rubrique: 'design', formulaire: 'amenagement', nom: 'Dr Dupont' })).toEqual({ rubrique: 'design', formulaire: 'amenagement' });
    expect(sanitizeProps('formulaire_abandonne', { rubrique: 'design', formulaire: 'amenagement', etape: 2, nom: 'Dr Dupont' })).toEqual({ rubrique: 'design', formulaire: 'amenagement', etape: 2 });
    expect(sanitizeProps('video_lue', { rubrique: 'design', source: 'fichier' })).toEqual({ rubrique: 'design', source: 'fichier' });
    expect(sanitizeProps('video_lue', { source: 'Dr Amal Bennani', part: 140 })).toEqual({});
  });

  it('n’envoie rien pour Do Not Track / GPC, l’équipe connectée, une fiche d’exemple, un domaine étranger, une conversion forgée par le navigateur', async () => {
    const staff = await staffAgent('karim@wisal.ma', 'sales');
    await waitSent(1); // inscription du compte de test (compte_cree) : hors de ce contrôle
    sent.length = 0;
    await clearStatsCache();
    await collect({ t: 'pageview', u: `${PAGE}/immo` }, { DNT: '1' }).expect(204);
    await collect({ t: 'pageview', u: `${PAGE}/immo` }, { 'Sec-GPC': '1' }).expect(204);
    await collect({ t: 'event', n: 'fiche_vue', u: `${PAGE}/immo/annonce/exemple`, x: true, d: { rubrique: 'immo' } }).expect(204);
    await collect({ t: 'pageview', u: 'https://copie-frauduleuse.example/immo' }).expect(204);
    await collect({ t: 'event', n: 'demande_envoyee', u: `${PAGE}/finance`, d: { rubrique: 'finance' } }).expect(204);
    await staff.a.post('/api/stats/collect').set('Content-Type', 'text/plain').send(JSON.stringify({ t: 'pageview', u: `${PAGE}/immo` })).expect(204);
    await settle();
    expect(sent.map((h) => `${h.payload.name ?? 'page'} ${h.payload.url}`)).toEqual([]);
    // Contrôle positif : la même page vue, sans ces conditions, part bien
    await collect({ t: 'pageview', u: `${PAGE}/immo` }).expect(204);
    expect(await waitSent(1)).toHaveLength(1);
    const st = await staff.get('/api/admin/stats/status');
    const today = st.body.collecte.health[0].counts;
    expect(today).toMatchObject({ dnt: 2, example: 1, host: 1, unknown_event: 1, staff: 1, sent: 1 });
  });

  it('respecte les réglages : mesure coupée, événement désactivé, DNT ignoré si l’équipe le décide', async () => {
    const base = SETTINGS['stats.tracking'].default;
    const sara = await staffAgent('sara@wisal.ma', 'super_admin');
    await waitSent(1);
    sent.length = 0;
    await setSetting(db, 'stats.tracking', { ...base, disabledEvents: ['partage'], respectDoNotTrack: false }, sara.id);
    invalidateTrackingConfig();
    await collect({ t: 'event', n: 'partage', u: `${PAGE}/immo`, d: { reseau: 'whatsapp' } }).expect(204);
    await collect({ t: 'pageview', u: `${PAGE}/immo` }, { DNT: '1' }).expect(204);
    expect(await waitSent(1)).toHaveLength(1);
    await setSetting(db, 'stats.tracking', { ...base, enabled: false }, sara.id);
    invalidateTrackingConfig();
    await collect({ t: 'pageview', u: `${PAGE}/immo` }).expect(204);
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('Core Web Vitals transmis comme mesure de performance', async () => {
    await collect({ t: 'vitals', u: `${PAGE}/`, v: { lcp: 1830.5, cls: 0.02, inp: 96, ttfb: 210 } }).expect(204);
    const [hit] = await waitSent(1);
    expect(hit!.type).toBe('performance');
    expect(hit!.payload).toMatchObject({ url: '/', lcp: 1830.5, cls: 0.02, inp: 96, ttfb: 210 });
  });

  it('Zod strict : champ inconnu, type ou taille invalides → 400 ; JSON cassé → 400', async () => {
    expect((await collect({ t: 'pageview', u: `${PAGE}/`, email: 'x@y.ma' })).status).toBe(400);
    expect((await collect({ t: 'clic', u: `${PAGE}/` })).status).toBe(400);
    expect((await collect({ t: 'event', u: `${PAGE}/` })).status).toBe(400);
    expect((await collect({ t: 'pageview', u: 'x'.repeat(1001) })).status).toBe(400);
    expect((await collect({ t: 'vitals', u: `${PAGE}/`, v: { lcp: -1 } })).status).toBe(400);
    expect((await request(app).post('/api/stats/collect').set('Content-Type', 'text/plain').send('{pas du json')).status).toBe(400);
  });
});

// ------------------------------------------------------------------ Événements serveur

describe('événements serveur (conversions)', () => {
  it('lead créé → demande_envoyee rattachée à la page d’origine, sans donnée personnelle', async () => {
    const dr = await registeredAgent({ email: 'dr.amal@example.ma', firstName: 'Amal', lastName: 'Bennani' });
    sent.length = 0;
    const res = await dr.a
      .post('/api/leads')
      .set('X-CSRF-Token', dr.csrf)
      .set('Referer', `${PAGE}/`)
      .set('X-Wisal-Page', '/finance?utm_source=google&email=dr.amal@example.ma')
      .send({ rubric: 'finance', type: 'demande_financement', city: 'Casablanca', message: 'Appelez-moi au 0612345678', data: { montant: 350000 }, partnerConsent: true });
    expect(res.status).toBe(201);
    const hits = await waitSent(1);
    const lead = hits.find((h) => h.payload.name === 'demande_envoyee');
    expect(lead!.payload).toMatchObject({ url: '/finance?utm_source=google', data: { rubrique: 'finance', type: 'demande_financement', invite: false } });
    expectNoPii(sent);
  });

  it('requête refusée (400) : aucun événement', async () => {
    const dr = await registeredAgent();
    sent.length = 0;
    await dr.post('/api/leads', { rubric: 'inconnue' }).expect(400);
    await settle();
    expect(sent.filter((h) => h.payload.name === 'demande_envoyee')).toHaveLength(0);
  });

  it('inscription → compte_cree (type de compte seulement)', async () => {
    await registeredAgent({ email: 'nouveau@example.ma' });
    const hits = await waitSent(1);
    const c = hits.find((h) => h.payload.name === 'compte_cree');
    expect(c!.payload.data).toMatchObject({ methode: 'mot_de_passe' });
    expectNoPii(sent);
  });
});

// ------------------------------------------------------------------ Admin

const RANGE = 'from=2026-12-01&to=2026-12-07';

describe('écran Statistiques (droits, Zod, états)', () => {
  it('droit can_view_stats : commercial et modération oui, rédacteur et praticien non', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const nadia = await staffAgent('nadia@wisal.ma', 'moderator');
    const omar = await staffAgent('omar@wisal.ma', 'editor');
    const dr = await registeredAgent();
    expect((await karim.get(`/api/admin/stats/overview?${RANGE}`)).status).toBe(200);
    expect((await nadia.get(`/api/admin/stats/overview?${RANGE}`)).status).toBe(200);
    expect((await omar.get(`/api/admin/stats/overview?${RANGE}`)).status).toBe(403);
    expect((await dr.get(`/api/admin/stats/overview?${RANGE}`)).status).toBe(403);
    expect((await agent()).get(`/api/admin/stats/status`)).toBeTruthy();
    expect((await request(app).get('/api/admin/stats/status')).status).toBe(401);
    const me = await karim.get('/api/auth/me');
    expect(me.body.staffPermissions).toContain('can_view_stats');
    expect((await omar.get('/api/auth/me')).body.staffPermissions).not.toContain('can_view_stats');
  });

  it('Zod strict sur les requêtes : paramètre inconnu, dates invalides ou inversées, période trop longue → 400', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    expect((await karim.get(`/api/admin/stats/overview?${RANGE}&website=x`)).status).toBe(400);
    expect((await karim.get('/api/admin/stats/overview?from=2026-12-07&to=2026-12-01')).status).toBe(400);
    expect((await karim.get('/api/admin/stats/overview?from=hier&to=2026-12-01')).status).toBe(400);
    expect((await karim.get('/api/admin/stats/overview?from=2024-01-01&to=2026-12-01')).status).toBe(400);
    expect((await karim.get(`/api/admin/stats/export?section=inconnue&${RANGE}`)).status).toBe(400);
  });

  it('Umami non configuré ou clé refusée : état « non connecté » propre (200)', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    delete process.env.UMAMI_URL;
    expect((await karim.get(`/api/admin/stats/overview?${RANGE}`)).body).toEqual({ connected: false, reason: 'not_configured' });
    process.env.UMAMI_URL = umamiUrl;
    delete process.env.UMAMI_API_KEY;
    expect((await karim.get(`/api/admin/stats/events?${RANGE}`)).body).toEqual({ connected: false, reason: 'no_read_access' });
    process.env.UMAMI_API_KEY = 'umami_mauvaise_cle';
    resetUmamiClient();
    expect((await karim.get(`/api/admin/stats/content?${RANGE}`)).body).toEqual({ connected: false, reason: 'auth_failed' });
    // Entonnoirs : leads et conversions de la base même sans audience
    const f = await karim.get(`/api/admin/stats/funnels?${RANGE}`);
    expect(f.body.connected).toBe(true);
    expect(f.body.audience).toEqual({ connected: false, reason: 'auth_failed' });
    expect(f.body.items).toHaveLength(12);
  });

  it('vue d’ensemble, événements, entonnoirs, contenus, recherche, Core Web Vitals depuis Umami', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const o = (await karim.get(`/api/admin/stats/overview?${RANGE}`)).body;
    expect(o).toMatchObject({ connected: true, totals: { visitors: 40, pageviews: 120, visits: 50, bounceRate: 40, avgDurationS: 100 }, previousTotals: { visitors: 30 }, realtime: 3 });
    expect(o.breakdowns.sources[0]).toEqual({ name: 'google.com', value: 20 });
    expect(o.series).toHaveLength(2);
    expect(o.previous).toMatchObject({ from: '2026-11-24', to: '2026-11-30' });
    const e = (await karim.get(`/api/admin/stats/events?${RANGE}`)).body;
    expect(e.items.find((i: { key: string }) => i.key === 'fiche_vue')).toMatchObject({ count: 30, label: 'Fiche consultée', source: 'client' });
    expect(e.items.find((i: { key: string }) => i.key === 'paiement_reussi')).toMatchObject({ count: 0, source: 'server' });
    const f = (await karim.get(`/api/admin/stats/funnels?${RANGE}`)).body;
    expect(f.items.find((i: { rubrique: string }) => i.rubrique === 'immo')).toMatchObject({ vues: 30, contacts: 6, tauxContact: 0.2 });
    const s = (await karim.get(`/api/admin/stats/search?${RANGE}`)).body;
    // Vu moins de trois fois (peut-être un nom) : ni affiché, ni exporté
    expect(s.termesSansResultat).toEqual([{ name: 'fauteuil occasion agadir', value: 3 }]);
    expect((await karim.get(`/api/admin/stats/export?section=recherches-sans-resultat&${RANGE}`)).text).not.toContain('dupont');
    const v = (await karim.get(`/api/admin/stats/vitals?${RANGE}`)).body;
    expect(v.metrics.find((m: { key: string }) => m.key === 'lcp')).toMatchObject({ p75: 2100, note: 'bon' });
    expect(v.pagesLcp[0]).toMatchObject({ name: '/immo', note: 'a_ameliorer' });
    const c = (await karim.get(`/api/admin/stats/content?${RANGE}`)).body;
    expect(c.fiches[0]).toEqual({ name: '/immo/annonce/local-maarif', value: 8 });
    // Cache : un second affichage ne rappelle pas Umami
    const cachedCalls = () => umamiCalls.filter((c) => !c.includes('/active')).length; // visiteurs en direct : jamais en cache
    const before = cachedCalls();
    await karim.get(`/api/admin/stats/overview?${RANGE}`);
    expect(cachedCalls()).toBe(before);
    await karim.post('/api/admin/stats/refresh').expect(204);
    await karim.get(`/api/admin/stats/overview?${RANGE}`);
    expect(cachedCalls()).toBeGreaterThan(before);
  });

  it('conversions : parmi les demandes créées dans la période, celles gagnées ; une commande et sa demande comptent une fois', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const etape = async (key: string) => (await db.select().from(leadStages).where(eq(leadStages.key, key)))[0]!.id;
    const [won, nouveau] = [await etape('won'), await etape('new')];
    let n = 0;
    const lead = (over: Partial<typeof leads.$inferInsert>) => db.insert(leads).values({ reference: `C-${++n}`, rubric: 'immo', type: 'contact_annonce', guestName: 'x', guestEmail: 'x@example.ma', stageId: nouveau, slaDueAt: new Date(), createdAt: new Date('2026-12-03T10:00:00Z'), ...over });
    await lead({});
    await lead({ stageId: won, closedAt: new Date('2026-12-20T10:00:00Z') });
    // Créée avant la période, gagnée pendant : pas dans cette cohorte
    await lead({ stageId: won, createdAt: new Date('2026-11-02T10:00:00Z'), closedAt: new Date('2026-12-04T10:00:00Z') });
    await lead({ stageId: won, isExample: true });
    const commande = async (status: 'delivered' | 'cancelled') => {
      const [o] = await db.insert(supplyOrders).values({ code: `CMD${status}`, firstName: 'A', lastName: 'B', email: 'x@example.ma', phone: '+212600000000', address: 'x', city: 'Fès', sellerName: 'Wisal', paymentMethod: 'cod', status, subtotalCents: 100, totalCents: 100, createdAt: new Date('2026-12-03T10:00:00Z') } as never).returning();
      await lead({ rubric: 'supply', type: 'commande_supply', subjectType: 'supply_order', subjectId: o!.id, stageId: won });
    };
    await commande('delivered');
    await commande('cancelled');
    const f = (await karim.get(`/api/admin/stats/funnels?${RANGE}`)).body.items as { rubrique: string }[];
    expect(f.find((i) => i.rubrique === 'immo')).toMatchObject({ leads: 2, conversions: 1, tauxConversion: 0.5 });
    expect(f.find((i) => i.rubrique === 'supply')).toMatchObject({ leads: 2, conversions: 1 });
  });

  it('export CSV (BOM, séparateur ;, formule neutralisée) tracé dans le journal', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const res = await karim.get(`/api/admin/stats/export?section=sources&${RANGE}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text.startsWith('\uFEFFSource;Nombre')).toBe(true);
    expect(res.text).toContain('google.com;20');
    const funnel = await karim.get(`/api/admin/stats/export?section=entonnoirs&${RANGE}`);
    expect(funnel.text).toContain('Rubrique;Fiches vues;Contacts;Leads;Conversions');
    delete process.env.UMAMI_URL;
    expect((await karim.get(`/api/admin/stats/export?section=pages&${RANGE}`)).status).toBe(409);
  });

  it('réglages : super admin seulement, valeurs validées', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    const sara = await staffAgent('sara@wisal.ma', 'super_admin');
    const value = { ...SETTINGS['stats.tracking'].default, disabledEvents: ['partage'] };
    expect((await karim.a.put('/api/admin/stats/settings').set('X-CSRF-Token', karim.csrf).send({ value })).status).toBe(403);
    const ok = await sara.a.put('/api/admin/stats/settings').set('X-CSRF-Token', sara.csrf).send({ value });
    expect(ok.status).toBe(200);
    expect((await request(app).get('/api/stats/config')).body.events).not.toContain('partage');
    const bad = await sara.a.put('/api/admin/stats/settings').set('X-CSRF-Token', sara.csrf).send({ value: { ...value, retentionMonths: 0 } });
    expect(bad.status).toBe(400);
    const extra = await sara.a.put('/api/admin/stats/settings').set('X-CSRF-Token', sara.csrf).send({ value: { ...value, pirate: true } });
    expect(extra.status).toBe(400);
  });
});

// ------------------------------------------------------------------ Search Console

describe('Référencement (Search Console)', () => {
  it('non connecté sans clé ; clé illisible signalée', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    expect((await karim.get(`/api/admin/stats/search-console?${RANGE}`)).body).toEqual({ connected: false, reason: 'not_configured', serviceAccount: null });
    process.env.GOOGLE_SEARCH_CONSOLE_CREDENTIALS = '{"type":"service_account"}';
    expect((await karim.get(`/api/admin/stats/search-console?${RANGE}`)).body).toMatchObject({ connected: false, reason: 'invalid_credentials' });
  });

  it('connecté : totaux, requêtes, pages, plans de site et indexation ; jeton obtenu par assertion signée', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    process.env.GOOGLE_SEARCH_CONSOLE_CREDENTIALS = Buffer.from(credentials()).toString('base64');
    const res = (await karim.get(`/api/admin/stats/search-console?${RANGE}`)).body;
    expect(res).toMatchObject({ connected: true, serviceAccount: 'wisal-stats@projet.iam.gserviceaccount.com', siteUrl: 'sc-domain:wisal.ma', totals: { clicks: 40, impressions: 500 } });
    expect(res.totals.ctr).toBeCloseTo(0.08);
    expect(res.totals.position).toBeCloseTo(6.8);
    expect(res.queries[0]).toMatchObject({ key: 'local cabinet dentaire casablanca', clicks: 25, position: 4.2 });
    expect(res.sitemaps[0]).toMatchObject({ errors: 0, warnings: 1, submitted: 120 });
    expect(res.inspections[0]).toMatchObject({ url: 'https://wisal.ma/immo', verdict: 'PASS' });
    expect(res.indexed).toBe(1);
    expect(googleCalls.filter((c) => c.path === '/token')).toHaveLength(1);
    expect(googleCalls.some((c) => c.path.includes(encodeURIComponent('sc-domain:wisal.ma')))).toBe(true);
  });

  it('propriété non partagée avec le compte de service → no_access (avec l’adresse à ajouter)', async () => {
    const karim = await staffAgent('karim@wisal.ma', 'sales');
    process.env.GOOGLE_SEARCH_CONSOLE_CREDENTIALS = credentials();
    googleMode = 'forbidden';
    expect((await karim.get(`/api/admin/stats/search-console?${RANGE}`)).body).toEqual({ connected: false, reason: 'no_access', serviceAccount: 'wisal-stats@projet.iam.gserviceaccount.com' });
  });
});

// ------------------------------------------------------------------ Divers

describe('outils', () => {
  it('périodes au fuseau du Maroc et comparaison', () => {
    const { cur, prev } = periods({ from: '2026-12-01', to: '2026-12-07', compare: 'prev' });
    expect(cur.unit).toBe('day');
    expect(prev).toMatchObject({ from: '2026-11-24', to: '2026-11-30' });
    expect(periods({ from: '2026-12-01', to: '2026-12-07', compare: 'yoy' }).prev).toMatchObject({ from: '2025-12-01', to: '2025-12-07' });
    expect(periods({ from: '2026-12-01', to: '2026-12-01', compare: 'none' }).cur.unit).toBe('hour');
    const offsetH = (Date.parse('2026-12-01T00:00:00Z') - moroccoMidnight('2026-12-01')) / 3_600_000;
    expect([0, 1]).toContain(offsetH);
    expect(rateVital('cls', 0.3)).toBe('mauvais');
    expect(rateVital('inp', 150)).toBe('bon');
  });

  it('rapport hebdomadaire : chiffres d’audience et de Google quand la mesure est connectée', async () => {
    process.env.GOOGLE_SEARCH_CONSOLE_CREDENTIALS = credentials();
    const a = await weeklyAudience(new Date('2026-12-14T00:00:00Z'), new Date('2026-12-21T00:00:00Z'));
    expect(a).toMatchObject({ visitors: 40, prevVisitors: 30, pageviews: 120, topSource: 'google.com', googleClicks: 40 });
    delete process.env.UMAMI_URL;
    expect(await weeklyAudience(new Date('2026-12-14T00:00:00Z'), new Date('2026-12-21T00:00:00Z'))).toBeNull();
  });

  it('purge : rien sans base Umami configurée', async () => {
    expect(await purgeAudience()).toBeNull();
  });
});
