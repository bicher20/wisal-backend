import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, geoUsage, listings, staffNotifications } from '../src/db/schema.js';
import { configureGeocoder, configureGoogle } from '../src/modules/geo/geocoding.service.js';
import { GooglePlacesProvider, PLACE_DETAILS_FIELD_MASK } from '../src/modules/geo/google.provider.js';
import { computeProviderState, currentMonth, invalidateProviderState, overrideGoogleKeys, recordGoogleUsage } from '../src/modules/geo/geo.usage.js';
import type { GeoComponents, GeocodingProvider } from '../src/modules/geo/geo.types.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { app, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * Cartes Google d'abord, bascule automatique à 80 % du quota gratuit (décision du 17/12/2026).
 * L'API Places (New) est simulée : réponses construites d'après le format documenté par Google,
 * données inventées. Aucune clé réelle n'est utilisée.
 */

type Call = { url: string; init: RequestInit };
const googleCalls: Call[] = [];
let googleMode: 'ok' | 'down' | 'forbidden' = 'ok';
const PLACE_ID = 'ChIJtestMaarifCasablanca01';

const fakeFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = String(input);
  googleCalls.push({ url, init });
  if (googleMode === 'down') return new Response('', { status: 503 });
  if (googleMode === 'forbidden') return new Response('{"error":{"status":"PERMISSION_DENIED"}}', { status: 403 });
  if (url.includes('places:autocomplete')) {
    return Response.json({
      suggestions: [
        { placePrediction: { placeId: PLACE_ID, text: { text: 'Maârif, Casablanca, Maroc' }, structuredFormat: { mainText: { text: 'Maârif' }, secondaryText: { text: 'Casablanca, Maroc' } }, types: ['sublocality', 'political'] } },
        { placePrediction: { placeId: 'ChIJtestZerktouniBd0002', text: { text: 'Bd Zerktouni, Casablanca' }, types: ['route'] } },
      ],
    });
  }
  if (url.includes('/v1/places/')) {
    return Response.json({
      id: PLACE_ID,
      formattedAddress: 'Maârif, Casablanca, Maroc',
      addressComponents: [
        { longText: 'Maârif', types: ['sublocality', 'political'] },
        { longText: 'Casablanca', types: ['locality', 'political'] },
        { longText: 'Maroc', shortText: 'MA', types: ['country', 'political'] },
      ],
      location: { latitude: 33.5865, longitude: -7.632 },
      viewport: { low: { latitude: 33.57, longitude: -7.65 }, high: { latitude: 33.6, longitude: -7.61 } },
      types: ['sublocality', 'political'],
    });
  }
  return Response.json({ status: 'OK', results: [{ place_id: PLACE_ID, formatted_address: '12 Rue Exemple, Casablanca', types: ['street_address'] }] });
}) as typeof fetch;

const comps = (c: Partial<GeoComponents>): GeoComponents => ({ country: 'Maroc', countryCode: 'MA', region: null, district: null, city: null, street: null, housenumber: null, postcode: null, ...c });

/** Photon simulé : un résultat fixe. */
const photon: GeocodingProvider = {
  name: 'photon',
  search: async () => [{ label: 'Maârif, Casablanca', name: 'Maârif', components: comps({ district: 'Maârif', city: 'Casablanca' }), lat: 33.5865, lng: -7.632, precision: 'district', bbox: null, source: 'photon', sourceId: 'R101' }],
  reverse: async () => [{ label: '12 Rue Exemple, Casablanca', name: '12 Rue Exemple', components: comps({ street: 'Rue Exemple', city: 'Casablanca' }), lat: 33.588, lng: -7.634, precision: 'address', bbox: null, source: 'photon', sourceId: 'N303' }],
  status: async () => ({ ok: true }),
};

const google = () => new GooglePlacesProvider({ apiKey: 'cle-de-test-fictive', placesBaseUrl: 'https://places.test', geocodingBaseUrl: 'https://maps.test', timeoutMs: 500, fetchImpl: fakeFetch });

beforeEach(async () => {
  await resetDb();
  googleCalls.length = 0;
  googleMode = 'ok';
  overrideGoogleKeys({ map: true, places: true });
  configureGoogle(google());
  configureGeocoder(photon);
  invalidateProviderState();
});
afterEach(() => invalidateProviderState());
afterAll(() => {
  overrideGoogleKeys(null);
  configureGoogle(null);
  configureGeocoder(null);
});

async function fill(sku: 'dynamic_maps' | 'autocomplete_requests' | 'place_details_essentials' | 'geocoding', count: number, month = currentMonth()) {
  await db.insert(geoUsage).values({ month, sku, count }).onConflictDoUpdate({ target: [geoUsage.month, geoUsage.sku], set: { count } });
  invalidateProviderState();
}

describe('fournisseur Google Places (API simulée)', () => {
  it('autocomplétion : jeton de session, langue, Maroc uniquement, biais sur la ville, masque de champs', async () => {
    const res = await request(app).get('/api/geo/autocomplete').query({ q: 'Maarif', city: 'Casablanca', lang: 'ar', sessionToken: 'sess_123456789' }).expect(200);
    expect(res.body.provider).toBe('google');
    expect(res.body.attribution).toBe('Google');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.items[0]).toMatchObject({ provider: 'google', placeId: PLACE_ID, mainText: 'Maârif', precision: 'district', proposedLocation: null });
    const call = googleCalls[0]!;
    expect(call.url).toBe('https://places.test/v1/places:autocomplete');
    const body = JSON.parse(String(call.init.body));
    expect(body).toMatchObject({ input: 'Maarif', languageCode: 'ar', regionCode: 'ma', includedRegionCodes: ['ma'], sessionToken: 'sess_123456789' });
    expect(body.locationBias.circle.center.latitude).toBeCloseTo(33.57, 1);
    expect((call.init.headers as Record<string, string>)['X-Goog-FieldMask']).toContain('suggestions.placePrediction.placeId');
  });

  it('détail du lieu : champs Essentials uniquement, position PROPOSÉE marquée non stockable', async () => {
    const res = await request(app).get(`/api/geo/place/${PLACE_ID}`).query({ sessionToken: 'sess_123456789' }).expect(200);
    expect(res.body).toMatchObject({ provider: 'google', placeId: PLACE_ID, storable: false, proposedLocation: { lat: 33.5865, lng: -7.632 } });
    expect(res.body.components).toMatchObject({ district: 'Maârif', city: 'Casablanca' });
    expect(res.headers['cache-control']).toBe('no-store');
    const headers = googleCalls[0]!.init.headers as Record<string, string>;
    expect(headers['X-Goog-FieldMask']).toBe(PLACE_DETAILS_FIELD_MASK);
    expect(PLACE_DETAILS_FIELD_MASK).not.toContain('displayName');
    expect(googleCalls[0]!.url).toContain('sessionToken=sess_123456789');
  });

  it('chaque appel Google est compté par SKU', async () => {
    await request(app).get('/api/geo/autocomplete').query({ q: 'Maarif' }).expect(200);
    await request(app).get('/api/geo/autocomplete').query({ q: 'Maarif 2' }).expect(200);
    await request(app).get(`/api/geo/place/${PLACE_ID}`).expect(200);
    const rows = await db.select().from(geoUsage).where(eq(geoUsage.month, currentMonth()));
    const by = Object.fromEntries(rows.map((r) => [r.sku, r.count]));
    expect(by).toMatchObject({ autocomplete_requests: 2, place_details_essentials: 1 });
  });

  it('Google en panne : repli automatique sur Photon', async () => {
    googleMode = 'down';
    const res = await request(app).get('/api/geo/autocomplete').query({ q: 'Maarif' }).expect(200);
    expect(res.body.provider).toBe('photon');
    expect(res.body.attribution).toContain('OpenStreetMap');
  });

  it('clé refusée par Google (403) : repli sur Photon', async () => {
    googleMode = 'forbidden';
    expect((await request(app).get('/api/geo/autocomplete').query({ q: 'Maarif' }).expect(200)).body.provider).toBe('photon');
  });

  it('identifiant de lieu invalide refusé', async () => {
    expect((await request(app).get('/api/geo/place/../../etc')).status).toBe(404);
    expect((await request(app).get('/api/geo/place/court')).status).toBe(400);
  });
});

describe('bascule à 80 % du quota gratuit', () => {
  it('sous le seuil : Google ; à 80 % : carte et adresses hébergées', async () => {
    let p = (await request(app).get('/api/geo/provider').expect(200)).body;
    expect(p).toMatchObject({ map: 'google', geocoder: 'google' });

    await fill('dynamic_maps', 7_999);
    expect((await request(app).get('/api/geo/provider')).body.map).toBe('google');
    await fill('dynamic_maps', 8_000);
    p = (await request(app).get('/api/geo/provider')).body;
    expect(p.map).toBe('selfhosted');
    expect(p.google).toBeNull();

    await fill('autocomplete_requests', 8_000);
    const res = await request(app).get('/api/geo/autocomplete').query({ q: 'Maarif' }).expect(200);
    expect(res.body.provider).toBe('photon');
    expect(googleCalls).toHaveLength(0);
  });

  it('franchissement du seuil : alerte de l’équipe une seule fois (courriel + journal)', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await admin.a.put('/api/admin/settings/leads.teamEmails').set('X-CSRF-Token', admin.csrf).send({ value: ['equipe@wisal.ma'] }).expect(200);
    await fill('place_details_essentials', 7_999);
    devOutbox.length = 0;
    await recordGoogleUsage(db, 'place_details_essentials');
    await recordGoogleUsage(db, 'place_details_essentials');
    const alerts = devOutbox.filter((m) => m.subject.includes('quota gratuit Google'));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.to).toBe('equipe@wisal.ma');
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, 'geo.quota_threshold'));
    expect(logs).toHaveLength(1);
    // Centre de notifications de l'équipe : catégorie dédiée, une seule entrée
    const notes = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'map_quota'));
    expect(notes).toHaveLength(1);
    expect((await computeProviderState(db)).geocoder).toBe('photon');
  });

  it('alerte de quota : catégorie réglable dans les notifications de l’équipe (désactivée = centre de notifications seul)', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await admin.a.put('/api/admin/team-notifications/settings/map_quota').set('X-CSRF-Token', admin.csrf).send({ enabled: false, recipients: ['cartes@wisal.ma'] }).expect(200);
    await fill('dynamic_maps', 7_999);
    devOutbox.length = 0;
    await recordGoogleUsage(db, 'dynamic_maps');
    expect(devOutbox.filter((m) => m.subject.includes('quota gratuit Google'))).toHaveLength(0);
    const notes = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'map_quota'));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.emailOutcome).toBe('skipped_disabled');
  });

  it('remise à zéro mensuelle : un nouveau mois repart sur Google', async () => {
    await fill('dynamic_maps', 9_500, '2026-11');
    await fill('autocomplete_requests', 9_500, '2026-11');
    const nov = await computeProviderState(db, new Date('2026-11-20T12:00:00Z'));
    expect(nov).toMatchObject({ month: '2026-11', map: 'selfhosted', geocoder: 'photon' });
    const dec = await computeProviderState(db, new Date('2026-12-01T00:00:01Z'));
    expect(dec).toMatchObject({ month: '2026-12', map: 'google', geocoder: 'google' });
    expect(dec.usage.dynamic_maps.count).toBe(0);
  });

  it('détail de lieu coupé net quand le quota gratuit est entièrement consommé', async () => {
    await fill('place_details_essentials', 10_000);
    expect((await request(app).get(`/api/geo/place/${PLACE_ID}`)).status).toBe(503);
    expect(googleCalls).toHaveLength(0);
  });

  it('sans clé Google : tout passe automatiquement sur la pile hébergée', async () => {
    overrideGoogleKeys({ map: false, places: false });
    const p = (await request(app).get('/api/geo/provider').expect(200)).body;
    expect(p).toMatchObject({ map: 'selfhosted', geocoder: 'photon', google: null });
    expect(p.selfhosted.attribution).toContain('OpenStreetMap');
  });

  it('la configuration publique ne contient jamais la clé serveur', async () => {
    const raw = JSON.stringify((await request(app).get('/api/geo/provider')).body);
    expect(raw).not.toContain('cle-de-test-fictive');
    expect(raw.toLowerCase()).not.toContain('places_api_key');
  });
});

describe('forçage par l’équipe Wisal', () => {
  it('mode hébergé forcé puis Google forcé (même au-delà du seuil), journalisé', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const put = (body: object) => admin.a.put('/api/admin/geo/settings').set('X-CSRF-Token', admin.csrf).send(body);

    let res = await put({ mode: 'selfhosted' }).expect(200);
    expect(res.body.state).toMatchObject({ map: 'selfhosted', geocoder: 'photon' });
    expect((await request(app).get('/api/geo/autocomplete').query({ q: 'Maarif' })).body.provider).toBe('photon');

    await fill('dynamic_maps', 9_000);
    res = await put({ mode: 'google' }).expect(200);
    expect(res.body.state.map).toBe('google');

    res = await put({ mode: 'auto', thresholdPct: 95, caps: { dynamic_maps: 20_000 } }).expect(200);
    expect(res.body.settings).toMatchObject({ mode: 'auto', thresholdPct: 95, caps: { dynamic_maps: 20_000, autocomplete_requests: 10_000 } });
    expect(res.body.state.map).toBe('google');

    const usage = await admin.get('/api/admin/geo/usage').expect(200);
    expect(usage.body.usage.dynamic_maps).toMatchObject({ count: 9_000, cap: 20_000 });
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, 'geo.providers_updated'));
    expect(logs).toHaveLength(3);
  });

  it('réservé à l’équipe Wisal', async () => {
    const user = await registeredAgent();
    expect((await user.a.put('/api/admin/geo/settings').set('X-CSRF-Token', user.csrf).send({ mode: 'selfhosted' })).status).toBe(403);
    expect((await request(app).get('/api/admin/geo/usage')).status).toBe(401);
    // Les plafonds engagent une dépense : le reste de l'équipe voit l'usage, sans pouvoir le changer (D-09)
    for (const role of ['staff', 'editor', 'sales', 'moderator']) {
      const m = await staffAgent(`${role}@wisal.ma`, role);
      expect((await m.get('/api/admin/geo/usage')).status, role).toBe(200);
      expect((await m.a.put('/api/admin/geo/settings').set('X-CSRF-Token', m.csrf).send({ caps: { dynamic_maps: 9_999_999 } })).status, role).toBe(403);
    }
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'geo.providers_updated')))).toHaveLength(0);
  });
});

describe('compteur d’affichages de carte (navigateur)', () => {
  it('carte hébergée affichée : rien n’est compté', async () => {
    overrideGoogleKeys({ map: false, places: true });
    const user = await registeredAgent();
    await user.post('/api/geo/usage', { sku: 'dynamic_maps' }).expect(204);
    expect(await db.select().from(geoUsage)).toHaveLength(0);
  });

  it('compte un affichage Google, protégé CSRF et limité en débit', async () => {
    const user = await registeredAgent();
    expect((await request(app).post('/api/geo/usage').send({ sku: 'dynamic_maps' })).status).toBe(403);
    await user.post('/api/geo/usage', { sku: 'dynamic_maps' }).expect(204);
    expect((await user.post('/api/geo/usage', { sku: 'autocomplete_requests' })).status).toBe(400);
    const [row] = await db.select().from(geoUsage).where(eq(geoUsage.sku, 'dynamic_maps'));
    expect(row?.count).toBe(1);
    let last = 204;
    for (let i = 0; i < 25 && last !== 429; i++) last = (await user.post('/api/geo/usage', { sku: 'dynamic_maps' })).status;
    expect(last).toBe(429);
  });
});

describe('annonces : position = épingle confirmée par l’annonceur', () => {
  const base = {
    transaction: 'rent',
    category: 'medical_floor',
    title: 'Plateau médical de 120 m² idéal cabinet dentaire',
    description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
    city: 'Casablanca',
    district: 'Maârif',
    price: 18000,
    priceUnit: 'month',
    surfaceM2: 120,
    details: { floor: 2 },
  };

  it('coordonnées sans confirmation explicite : refusées', async () => {
    const owner = await registeredAgent();
    const res = await owner.post('/api/immo/my-listings', { ...base, lat: 33.5865, lng: -7.632 });
    expect(res.status).toBe(400);
    expect(res.body.code ?? res.body.error?.code).toBe('LOCATION_NOT_CONFIRMED');
    expect((await owner.post('/api/immo/my-listings', { ...base, lat: 33.5865, lng: -7.632, locationConfirmed: false })).status).toBe(400);
    expect((await owner.post('/api/immo/my-listings', { ...base, lat: 33.5865, locationConfirmed: true })).status).toBe(400);
    expect((await owner.post('/api/immo/my-listings', { ...base, placeId: PLACE_ID })).status).toBe(400);
    expect(await db.select().from(listings)).toHaveLength(0);
  });

  it('épingle confirmée : lat/lng de l’épingle, place_id conservé, source pin_confirmed', async () => {
    const owner = await registeredAgent();
    // L'annonceur a déplacé l'épingle proposée par Google : c'est sa position qui est enregistrée
    const res = await owner.post('/api/immo/my-listings', { ...base, lat: 33.58712, lng: -7.63241, placeId: PLACE_ID, locationConfirmed: true }).expect(201);
    const [row] = await db.select().from(listings).where(eq(listings.id, res.body.id));
    expect(row).toMatchObject({ lat: 33.58712, lng: -7.63241, placeId: PLACE_ID, locationSource: 'pin_confirmed' });
  });

  it('modification : nouvelle épingle confirmée ; sans coordonnées, la position reste inchangée', async () => {
    const owner = await registeredAgent();
    const created = await owner.post('/api/immo/my-listings', { ...base, lat: 33.58712, lng: -7.63241, locationConfirmed: true }).expect(201);
    const patch = (body: object) => owner.a.patch(`/api/immo/my-listings/${created.body.id}`).set('X-CSRF-Token', owner.csrf).send(body);
    expect((await patch({ lat: 34.02, lng: -6.84 })).status).toBe(400);
    await patch({ title: 'Plateau médical rénové de 120 m² au Maârif' }).expect(200);
    let [row] = await db.select().from(listings).where(eq(listings.id, created.body.id));
    expect(row).toMatchObject({ lat: 33.58712, locationSource: 'pin_confirmed' });
    await patch({ lat: 34.02, lng: -6.84, locationConfirmed: true }).expect(200);
    [row] = await db.select().from(listings).where(eq(listings.id, created.body.id));
    expect(row).toMatchObject({ lat: 34.02, lng: -6.84, placeId: null, locationSource: 'pin_confirmed' });
  });
});
