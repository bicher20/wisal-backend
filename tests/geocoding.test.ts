import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../src/modules/geo/circuit-breaker.js';
import { clearMemoryCache } from '../src/modules/geo/geo.cache.js';
import { resetMetrics, snapshot } from '../src/modules/geo/geo.metrics.js';
import { cacheKeyText, normalizeQuery } from '../src/modules/geo/geo.normalize.js';
import { configureGeocoder } from '../src/modules/geo/geocoding.service.js';
import { MapTilerProviderStub } from '../src/modules/geo/maptiler.provider.js';
import { fromPhotonFeature, PhotonProvider } from '../src/modules/geo/photon.provider.js';
import { app, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * Faux serveur Photon : réponses construites d'après le format GeoJSON documenté par Photon
 * (docs/api-v1.md). Données inventées pour les tests, pas des résultats réels.
 */
type Captured = { path: string; params: URLSearchParams };
const calls: Captured[] = [];
let mode: 'ok' | 'down' | 'slow' | 'garbage' = 'ok';

const feature = (props: Record<string, unknown>, lng: number, lat: number) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: props });

const SEARCH_RESULTS = [
  feature({ name: 'Maârif', type: 'district', osm_key: 'place', osm_value: 'suburb', osm_type: 'R', osm_id: 101, city: 'Casablanca', state: 'Casablanca-Settat', country: 'Maroc', countrycode: 'MA', extent: [-7.65, 33.6, -7.61, 33.57] }, -7.632, 33.5865),
  feature({ name: 'Boulevard Zerktouni', type: 'street', osm_key: 'highway', osm_value: 'primary', osm_type: 'W', osm_id: 202, district: 'Maârif', city: 'Casablanca', country: 'Maroc', countrycode: 'MA' }, -7.63, 33.585),
  feature({ housenumber: '12', street: 'Rue Abou Bakr El Kadiri', type: 'house', osm_type: 'N', osm_id: 303, district: 'Maârif', city: 'Casablanca', postcode: '20330', country: 'Maroc', countrycode: 'MA' }, -7.634, 33.588),
  feature({ name: 'Hors Maroc', type: 'city', osm_key: 'place', osm_value: 'city', country: 'Espagne', countrycode: 'ES' }, -5.6, 36.0),
  { type: 'Feature', geometry: { type: 'Point', coordinates: ['x', null] }, properties: { name: 'Invalide' } },
];

let server: http.Server;
let baseUrl = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    calls.push({ path: url.pathname, params: url.searchParams });
    if (mode === 'down') {
      res.writeHead(503).end();
      return;
    }
    if (mode === 'slow') {
      setTimeout(() => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"type":"FeatureCollection","features":[]}'), 800);
      return;
    }
    if (mode === 'garbage') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{pas du json');
      return;
    }
    if (url.pathname === '/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'Ok', import_date: '2026-12-01T00:00:00Z' }));
      return;
    }
    const features = url.pathname === '/reverse' ? [SEARCH_RESULTS[2]] : SEARCH_RESULTS;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'FeatureCollection', features }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  configureGeocoder(null);
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  calls.length = 0;
  mode = 'ok';
  clearMemoryCache();
  resetMetrics();
  configureGeocoder(new PhotonProvider({ baseUrl, timeoutMs: 300, languages: ['fr', 'en'] }));
});

describe('normalisation des saisies', () => {
  it('retire tatweel, signes diacritiques arabes et caractères de contrôle', () => {
    expect(normalizeQuery('  الدَّارُ   البيـــضاء\u200B ')).toBe('الدار البيضاء');
    expect(normalizeQuery('«Maârif»\n Casablanca')).toBe('Maârif Casablanca');
    expect(normalizeQuery('a'.repeat(500))).toHaveLength(120);
  });
  it('clé de cache identique avec ou sans accents et variantes d’alif', () => {
    expect(cacheKeyText('Maârif')).toBe(cacheKeyText('maarif'));
    expect(cacheKeyText('أكدال')).toBe(cacheKeyText('اكدال'));
  });
});

describe('conversion du format Photon', () => {
  it('produit un résultat normalisé, indépendant de Photon', () => {
    const r = fromPhotonFeature(SEARCH_RESULTS[2] as never)!;
    expect(r).toMatchObject({
      precision: 'address',
      source: 'photon',
      sourceId: 'osm:N303',
      lat: 33.588,
      lng: -7.634,
      components: { street: 'Rue Abou Bakr El Kadiri', housenumber: '12', district: 'Maârif', city: 'Casablanca', countryCode: 'MA', postcode: '20330' },
    });
    expect(r.label).toBe('12 Rue Abou Bakr El Kadiri, Maârif, Casablanca');
    const d = fromPhotonFeature(SEARCH_RESULTS[0] as never)!;
    expect(d.precision).toBe('district');
    expect(d.bbox).toEqual([-7.65, 33.57, -7.61, 33.6]);
  });
  it('ignore une géométrie invalide', () => {
    expect(fromPhotonFeature(SEARCH_RESULTS[4] as never)).toBeNull();
  });
});

describe('GET /api/geo/search', () => {
  it('renvoie les résultats du Maroc seulement, filtre pays et orientation vers la ville choisie', async () => {
    const res = await request(app).get('/api/geo/search').query({ q: 'Maarif', city: 'Casablanca', lang: 'fr', limit: 5 });
    expect(res.status).toBe(200);
    expect(res.body.attribution).toContain('OpenStreetMap');
    expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Maârif', 'Boulevard Zerktouni', '12 Rue Abou Bakr El Kadiri']);
    const p = calls[0]!.params;
    expect(calls[0]!.path).toBe('/api');
    expect(p.get('countrycode')).toBe('MA');
    expect(p.get('lang')).toBe('fr');
    expect(p.get('limit')).toBe('5');
    expect(Number(p.get('lat'))).toBeCloseTo(33.5731, 3);
    expect(Number(p.get('lon'))).toBeCloseTo(-7.5898, 3);
  });

  it('n’envoie pas une langue absente de la base Photon (arabe non importé)', async () => {
    await request(app).get('/api/geo/search').query({ q: 'المعاريف', lang: 'ar' });
    expect(calls[0]!.params.get('lang')).toBeNull();
    expect(calls[0]!.params.get('q')).toBe('المعاريف');
  });

  it('privilégie la position de la carte quand elle est fournie', async () => {
    await request(app).get('/api/geo/search').query({ q: 'Agdal', city: 'Casablanca', lat: 34.0, lng: -6.85 });
    expect(Number(calls[0]!.params.get('lat'))).toBeCloseTo(34.0, 3);
  });

  it('valide la saisie : 3 caractères minimum, 8 résultats maximum', async () => {
    const short = await request(app).get('/api/geo/search').query({ q: ' ab ' });
    expect(short.status).toBe(400);
    expect(short.body.code).toBe('QUERY_TOO_SHORT');
    expect((await request(app).get('/api/geo/search').query({ q: 'Casablanca', limit: 50 })).status).toBe(400);
    expect((await request(app).get('/api/geo/search')).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('met en cache : la même recherche (accents différents) n’interroge Photon qu’une fois', async () => {
    await request(app).get('/api/geo/search').query({ q: 'Maârif', city: 'Casablanca' });
    const second = await request(app).get('/api/geo/search').query({ q: 'maarif', city: 'casablanca' });
    expect(second.status).toBe(200);
    expect(second.body.items).toHaveLength(3);
    expect(calls).toHaveLength(1);
    expect(snapshot().search).toMatchObject({ calls: 2, cacheHitRate: 0.5, errors: 0 });
  });

  it('Photon en panne → 503 explicite (placement manuel), puis disjoncteur ouvert', async () => {
    mode = 'down';
    configureGeocoder(new PhotonProvider({ baseUrl, timeoutMs: 300, languages: ['fr'], breaker: new CircuitBreaker(2, 60_000) }));
    for (const q of ['Rabat', 'Tanger']) {
      const res = await request(app).get('/api/geo/search').query({ q });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('GEOCODER_UNAVAILABLE');
      expect(res.body.message).toContain('repère');
    }
    const blocked = await request(app).get('/api/geo/search').query({ q: 'Marrakech' });
    expect(blocked.status).toBe(503);
    expect(calls).toHaveLength(2); // le 3e appel n'atteint pas Photon
    expect(snapshot().search.errors).toBe(3);
  });

  it('délai dépassé et réponse illisible → 503, sans fuite technique', async () => {
    mode = 'slow';
    const slow = await request(app).get('/api/geo/search').query({ q: 'Kénitra' });
    expect(slow.status).toBe(503);
    mode = 'garbage';
    const bad = await request(app).get('/api/geo/search').query({ q: 'Oujda centre' });
    expect(bad.status).toBe(503);
    expect(JSON.stringify(bad.body)).not.toContain('json');
  });

  it('sans géocodeur configuré, ou MapTiler non activé → 503', async () => {
    configureGeocoder(null);
    expect((await request(app).get('/api/geo/search').query({ q: 'Casablanca' })).status).toBe(503);
    configureGeocoder(new MapTilerProviderStub());
    expect((await request(app).get('/api/geo/search').query({ q: 'Casablanca' })).status).toBe(503);
  });
});

describe('GET /api/geo/reverse', () => {
  it('renvoie l’adresse la plus proche', async () => {
    const res = await request(app).get('/api/geo/reverse').query({ lat: 33.588, lng: -7.634, lang: 'fr' });
    expect(res.status).toBe(200);
    expect(res.body.items[0].components.city).toBe('Casablanca');
    expect(calls[0]!.path).toBe('/reverse');
    expect(calls[0]!.params.get('radius')).toBe('1');
  });

  it('refuse une position hors du Maroc ou invalide', async () => {
    const paris = await request(app).get('/api/geo/reverse').query({ lat: 48.85, lng: 2.35 });
    expect(paris.status).toBe(400);
    expect(paris.body.code).toBe('OUTSIDE_MOROCCO');
    expect((await request(app).get('/api/geo/reverse').query({ lat: 'abc', lng: -7 })).status).toBe(400);
    expect((await request(app).get('/api/geo/reverse').query({ lat: 120, lng: -7 })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('supervision', () => {
  beforeEach(resetDb);
  it('indicateurs réservés à l’équipe Wisal', async () => {
    await request(app).get('/api/geo/search').query({ q: 'Casablanca' });
    expect((await request(app).get('/api/admin/geo/metrics')).status).toBe(401);
    const user = await registeredAgent({ email: 'dr.geo@example.ma' });
    expect((await user.get('/api/admin/geo/metrics')).status).toBe(403);
    const staff = await staffAgent('geo-admin@wisal.ma', 'staff');
    const res = await staff.get('/api/admin/geo/metrics');
    expect(res.status).toBe(200);
    expect(res.body.status).toMatchObject({ provider: 'photon', ok: true, circuit: 'closed' });
    expect(res.body.metrics.search.calls).toBe(1);
  });
});
