import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { reassignNeighborhoods } from '../src/modules/geo/geo.service.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * Recherche géographique PostGIS. Les contours ci-dessous sont des carrés inventés pour les tests
 * (les vrais contours de quartiers viendront d'OpenStreetMap).
 */
beforeEach(resetDb);

const CITIES = {
  Casablanca: { lat: 33.5731, lng: -7.5898 },
  Rabat: { lat: 34.0209, lng: -6.8416 },
  Marrakech: { lat: 31.6295, lng: -7.9811 },
  Tanger: { lat: 35.7595, lng: -5.834 },
} as const;

/** Carré centré (demi-côté en degrés), fermé. */
const square = (lat: number, lng: number, half: number) => ({
  type: 'Polygon' as const,
  coordinates: [
    [
      [lng - half, lat - half],
      [lng + half, lat - half],
      [lng + half, lat + half],
      [lng - half, lat + half],
      [lng - half, lat - half],
    ],
  ],
});

let ownerId: string;
async function owner() {
  if (ownerId) {
    const [u] = (await db.execute<{ id: string }>(sql`select id from users where id = ${ownerId}`)).rows;
    if (u) return ownerId;
  }
  const r = await db.execute<{ id: string }>(
    sql`insert into users (email, password_hash, first_name, last_name, phone, account_type, referral_code, status) values (${`geo${Date.now()}${Math.random()}@ex.ma`}, 'x', 'Geo', 'Test', '+212600000000', 'owner', ${Math.random().toString(36).slice(2, 10).toUpperCase()}, 'active') returning id`,
  );
  ownerId = r.rows[0]!.id;
  return ownerId;
}

/** Annonce publiée insérée directement (lat/lng facultatifs). */
async function addListing(over: { title?: string; city?: string; lat?: number | null; lng?: number | null; price?: number }) {
  const id = await owner();
  const r = await db.execute<{ id: string; slug: string }>(sql`
    insert into listings (rubric, transaction, category, status, title, slug, description, city, lat, lng, price, price_unit, surface_m2, owner_id, published_at, expires_at)
    values ('immo', 'rent', 'medical_floor', 'published', ${over.title ?? 'Local test'}, ${'local-' + Math.random().toString(36).slice(2)}, 'Description de test assez longue pour une annonce.', ${over.city ?? 'Casablanca'},
      ${over.lat ?? null}, ${over.lng ?? null}, ${over.price ?? 10000}, 'month', 100, ${id}, now(), now() + interval '30 days')
    returning id, slug`);
  return r.rows[0]!;
}

async function row(id: string) {
  const r = await db.execute<{ lat: number | null; lng: number | null; x: number | null; y: number | null; px: number | null; py: number | null; flag: string; neighborhood_id: string | null }>(sql`
    select lat, lng, ST_X(location::geometry) x, ST_Y(location::geometry) y, ST_X(location_public::geometry) px, ST_Y(location_public::geometry) py, location_flag flag, neighborhood_id
    from listings where id = ${id}`);
  return r.rows[0]!;
}

async function addNeighborhood(city: string, slug: string, geom: object) {
  const r = await db.execute<{ id: string }>(
    sql`insert into neighborhoods (city, slug, name_fr, geom) values (${city}, ${slug}, ${slug}, ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(geom)}), 4326))) returning id`,
  );
  return r.rows[0]!.id;
}

describe('colonnes générées (synchronisation garantie par la base)', () => {
  it('copie exactement lat/lng, arrondit la position publique et qualifie chaque cas', async () => {
    const ok = await addListing({ lat: 33.58712, lng: -7.63241 });
    const missing = await addListing({});
    const invalid = await addListing({ lat: 95, lng: -7.6 });
    const abroad = await addListing({ lat: 48.8566, lng: 2.3522 });

    const a = await row(ok.id);
    expect(a.x).toBe(a.lng);
    expect(a.y).toBe(a.lat);
    expect(a.px).toBeCloseTo(-7.63, 10);
    expect(a.py).toBeCloseTo(33.585, 10);
    expect(a.flag).toBe('ok');

    expect((await row(missing.id)).flag).toBe('missing');
    const inv = await row(invalid.id);
    expect(inv.flag).toBe('invalid');
    expect(inv.x).toBeNull();
    expect((await row(abroad.id)).flag).toBe('outside_morocco');
  });

  it('suit chaque modification de lat/lng et efface la position quand elle est retirée', async () => {
    const l = await addListing({ lat: 33.5, lng: -7.6 });
    await db.execute(sql`update listings set lat = 34.02, lng = -6.84 where id = ${l.id}`);
    expect(await row(l.id)).toMatchObject({ x: -6.84, y: 34.02, flag: 'ok' });
    await db.execute(sql`update listings set lat = null where id = ${l.id}`);
    expect(await row(l.id)).toMatchObject({ x: null, flag: 'missing' });
  });

  it('refuse toute écriture directe dans une colonne générée', async () => {
    const l = await addListing({ lat: 33.5, lng: -7.6 });
    await expect(db.execute(sql`update listings set location = 'SRID=4326;POINT(0 0)' where id = ${l.id}`)).rejects.toThrow();
  });
});

describe('quartiers : affectation point dans polygone', () => {
  it('affecte à l’insertion, inclut les points sur la frontière et départage les chevauchements par la plus petite surface', async () => {
    const c = CITIES.Casablanca;
    const big = await addNeighborhood('Casablanca', 'grand', square(c.lat, c.lng, 0.05));
    const small = await addNeighborhood('Casablanca', 'petit', square(c.lat, c.lng, 0.01));
    const center = await addListing({ lat: c.lat, lng: c.lng });
    const edgeOfBig = await addListing({ lat: c.lat + 0.05, lng: c.lng }); // exactement sur le bord nord du grand carré
    const outside = await addListing({ lat: c.lat + 0.2, lng: c.lng });
    expect((await row(center.id)).neighborhood_id).toBe(small);
    expect((await row(edgeOfBig.id)).neighborhood_id).toBe(big);
    expect((await row(outside.id)).neighborhood_id).toBeNull();
  });

  it('suit un déplacement, et le recalcul par lot répare une incohérence', async () => {
    const m = CITIES.Marrakech;
    const n = await addNeighborhood('Marrakech', 'gueliz-test', square(m.lat, m.lng, 0.02));
    const l = await addListing({ city: 'Marrakech', lat: m.lat + 0.5, lng: m.lng });
    expect((await row(l.id)).neighborhood_id).toBeNull();
    await db.execute(sql`update listings set lat = ${m.lat}, lng = ${m.lng} where id = ${l.id}`);
    expect((await row(l.id)).neighborhood_id).toBe(n);
    // Incohérence volontaire (écriture qui ne touche pas lat/lng : le déclencheur ne se déclenche pas)
    await db.execute(sql`update listings set neighborhood_id = null where id = ${l.id}`);
    expect(await reassignNeighborhoods(db)).toBe(1);
    expect((await row(l.id)).neighborhood_id).toBe(n);
  });
});

describe('admin : gestion des contours', () => {
  it('crée, corrige une géométrie invalide, refuse les contours inutilisables, met à jour et supprime en réaffectant', async () => {
    const editor = await staffAgent('contenu@wisal.ma', 'editor');
    const t = CITIES.Tanger;
    const inside = await addListing({ city: 'Tanger', lat: t.lat, lng: t.lng });

    const created = await editor.post('/api/admin/geo/neighborhoods', { city: 'Tanger', nameFr: 'Centre test', nameAr: 'وسط', geometry: square(t.lat, t.lng, 0.01) });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ slug: 'centre-test', nameAr: 'وسط', geometry: { type: 'MultiPolygon' } });
    expect((await row(inside.id)).neighborhood_id).toBe(created.body.id);

    // Doublon
    expect((await editor.post('/api/admin/geo/neighborhoods', { city: 'tanger', nameFr: 'Centre test', geometry: square(t.lat, t.lng, 0.01) })).status).toBe(409);
    // Contour non fermé
    const open = square(t.lat, t.lng, 0.01);
    open.coordinates[0]!.pop();
    expect((await editor.post('/api/admin/geo/neighborhoods', { city: 'Tanger', nameFr: 'Ouvert', geometry: open })).status).toBe(400);
    // Surface nulle (points alignés) : refusé
    const flat = { type: 'Polygon', coordinates: [[[t.lng, t.lat], [t.lng + 0.01, t.lat], [t.lng + 0.02, t.lat], [t.lng, t.lat]]] };
    const r = await editor.post('/api/admin/geo/neighborhoods', { city: 'Tanger', nameFr: 'Plat', geometry: flat });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('INVALID_GEOMETRY');
    // Polygone qui se recoupe (« nœud papillon ») : corrigé automatiquement en MultiPolygon valide
    const bow = { type: 'Polygon', coordinates: [[[t.lng + 1, t.lat], [t.lng + 1.01, t.lat + 0.01], [t.lng + 1.01, t.lat], [t.lng + 1, t.lat + 0.01], [t.lng + 1, t.lat]]] };
    const fixed = await editor.post('/api/admin/geo/neighborhoods', { city: 'Tanger', nameFr: 'Papillon', geometry: bow });
    expect(fixed.status).toBe(201);
    expect(fixed.body.geometry.coordinates.length).toBe(2);

    // Déplacement du contour : l'annonce n'y est plus
    const moved = await editor.a.patch(`/api/admin/geo/neighborhoods/${created.body.id}`).set('X-CSRF-Token', editor.csrf).send({ geometry: square(t.lat + 0.5, t.lng, 0.01) });
    expect(moved.status).toBe(200);
    expect((await row(inside.id)).neighborhood_id).toBeNull();

    // Suppression
    expect((await editor.a.delete(`/api/admin/geo/neighborhoods/${created.body.id}`).set('X-CSRF-Token', editor.csrf)).status).toBe(204);
    expect((await editor.get(`/api/admin/geo/neighborhoods/${created.body.id}`)).status).toBe(404);
  });

  it('réservé à l’équipe contenu', async () => {
    const user = await registeredAgent();
    expect((await user.post('/api/admin/geo/neighborhoods', { city: 'Rabat', nameFr: 'X', geometry: square(34, -6.8, 0.01) })).status).toBe(403);
    const anon = await agent();
    expect((await anon.get('/api/admin/geo/neighborhoods')).status).toBe(401);
  });

  it('expose la liste publique par ville et le quartier d’un point', async () => {
    const r = CITIES.Rabat;
    await addNeighborhood('Rabat', 'agdal-test', square(r.lat, r.lng, 0.02));
    await addListing({ city: 'Rabat', lat: r.lat, lng: r.lng });
    const anon = await agent();
    const list = await anon.get('/api/geo/neighborhoods?city=rabat');
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([expect.objectContaining({ slug: 'agdal-test', listingsCount: 1 })]);
    expect(list.body.items[0].geometry).toBeUndefined();
    expect((await anon.get('/api/geo/neighborhoods?city=rabat&geometry=true')).body.items[0].geometry.type).toBe('MultiPolygon');
    expect((await anon.get(`/api/geo/neighborhoods/at?lat=${r.lat}&lng=${r.lng}`)).body.neighborhood.slug).toBe('agdal-test');
    expect((await anon.get(`/api/geo/neighborhoods/at?lat=10&lng=10`)).body.neighborhood).toBeNull();
  });
});

describe('recherche géographique des annonces (4 villes)', () => {
  async function seedCities() {
    const ids: Record<string, string> = {};
    for (const [city, c] of Object.entries(CITIES)) {
      ids[city] = (await addListing({ title: `Centre ${city}`, city, lat: c.lat, lng: c.lng, price: 10000 })).id;
      ids[`${city}-near`] = (await addListing({ title: `Proche ${city}`, city, lat: c.lat + 0.02, lng: c.lng, price: 20000 })).id;
    }
    ids.nolocation = (await addListing({ title: 'Sans position', city: 'Casablanca' })).id;
    return ids;
  }
  const titles = (body: { items: { title: string }[] }) => body.items.map((i) => i.title).sort();

  it('rayon : seulement les annonces proches, tri par distance possible', async () => {
    await seedCities();
    const anon = await agent();
    for (const [city, c] of Object.entries(CITIES)) {
      const r = await anon.get(`/api/immo/listings?nearLat=${c.lat}&nearLng=${c.lng}&radiusM=5000&sort=distance`);
      expect(r.status).toBe(200);
      expect(r.body.items.map((i: { title: string }) => i.title)).toEqual([`Centre ${city}`, `Proche ${city}`]);
      expect(r.body.total).toBe(2);
    }
    // 1 km : l'annonce à ~2,2 km est exclue
    const c = CITIES.Casablanca;
    expect(titles((await anon.get(`/api/immo/listings?nearLat=${c.lat}&nearLng=${c.lng}&radiusM=1000`)).body)).toEqual(['Centre Casablanca']);
  });

  it('alias courts near=lat,lng et radius= (contrat partagé avec la carte du site)', async () => {
    await seedCities();
    const anon = await agent();
    const c = CITIES.Rabat;
    const short = await anon.get(`/api/immo/listings?near=${c.lat},${c.lng}&radius=5000&sort=distance`);
    const long = await anon.get(`/api/immo/listings?nearLat=${c.lat}&nearLng=${c.lng}&radiusM=5000&sort=distance`);
    expect(short.status).toBe(200);
    expect(titles(short.body)).toEqual(titles(long.body));
    expect(titles(short.body)).toEqual(['Centre Rabat', 'Proche Rabat']);
    expect((await anon.get('/api/immo/listings?near=pas-un-point&radius=5000')).status).toBe(400);
  });

  it('zone de la carte (bbox) et polygone dessiné', async () => {
    await seedCities();
    const anon = await agent();
    const r = CITIES.Rabat;
    const bbox = `${r.lng - 0.05},${r.lat - 0.05},${r.lng + 0.05},${r.lat + 0.05}`;
    expect(titles((await anon.get(`/api/immo/listings?bbox=${bbox}`)).body)).toEqual(['Centre Rabat', 'Proche Rabat']);
    const m = CITIES.Marrakech;
    const poly = encodeURIComponent(JSON.stringify(square(m.lat, m.lng, 0.01)));
    expect(titles((await anon.get(`/api/immo/listings?polygon=${poly}`)).body)).toEqual(['Centre Marrakech']);
  });

  it('quartier (slug + ville ou identifiant), combiné aux filtres et à la pagination', async () => {
    await seedCities();
    const t = CITIES.Tanger;
    const n = await addNeighborhood('Tanger', 'quartier-test', square(t.lat + 0.01, t.lng, 0.015));
    const anon = await agent();
    expect(titles((await anon.get('/api/immo/listings?city=Tanger&neighborhood=quartier-test')).body)).toEqual(['Centre Tanger', 'Proche Tanger']);
    expect(titles((await anon.get(`/api/immo/listings?neighborhoodId=${n}&maxPrice=15000`)).body)).toEqual(['Centre Tanger']);
    const page = await anon.get(`/api/immo/listings?neighborhoodId=${n}&perPage=1&page=2&sort=price_asc`);
    expect(page.body).toMatchObject({ total: 2, pages: 2 });
    expect(page.body.items[0].title).toBe('Proche Tanger');
  });

  it('sans filtre géographique, les annonces sans position restent visibles (contrat inchangé)', async () => {
    await seedCities();
    const all = await (await agent()).get('/api/immo/listings?perPage=48');
    expect(all.body.total).toBe(9);
    expect(all.body.items.find((i: { title: string }) => i.title === 'Sans position')).toMatchObject({ lat: null, lng: null });
  });

  it('cherche sur la position arrondie : impossible de retrouver l’adresse exacte en rognant la zone', async () => {
    // Position exacte 33,5874 (dans la zone), position publique 33,585 (hors zone)
    await addListing({ title: 'Exacte', lat: 33.5874, lng: -7.6324 });
    const anon = await agent();
    const r = await anon.get(`/api/immo/listings?bbox=-7.70,33.586,-7.60,33.60`);
    expect(r.body.total).toBe(0);
    expect((await anon.get(`/api/immo/listings?bbox=-7.70,33.58,-7.60,33.60`)).body.total).toBe(1);
  });

  it('refuse les paramètres incohérents ou démesurés', async () => {
    const anon = await agent();
    const c = CITIES.Casablanca;
    expect((await anon.get(`/api/immo/listings?nearLat=${c.lat}&radiusM=1000`)).status).toBe(400);
    expect((await anon.get(`/api/immo/listings?nearLat=${c.lat}&nearLng=${c.lng}&radiusM=50`)).status).toBe(400);
    expect((await anon.get('/api/immo/listings?sort=distance')).status).toBe(400);
    expect((await anon.get('/api/immo/listings?bbox=-10,30,0,36')).status).toBe(400);
    expect((await anon.get('/api/immo/listings?bbox=1,2,3')).status).toBe(400);
    expect((await anon.get('/api/immo/listings?neighborhood=maarif')).status).toBe(400);
    expect((await anon.get('/api/immo/listings?polygon=pas-du-json')).status).toBe(400);
    const huge = encodeURIComponent(JSON.stringify(square(c.lat, c.lng, 0.5)));
    const tooBig = await anon.get(`/api/immo/listings?polygon=${huge}`);
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.code).toBe('AREA_TOO_LARGE');
    const many = { type: 'Polygon', coordinates: [[...Array.from({ length: 300 }, (_, i) => [c.lng + Math.cos(i / 50) * 0.01, c.lat + Math.sin(i / 50) * 0.01]), [c.lng + 0.01, c.lat]]] };
    expect((await anon.get(`/api/immo/listings?polygon=${encodeURIComponent(JSON.stringify(many))}`)).status).toBe(400);
  });
});

describe('index spatiaux (EXPLAIN ANALYZE)', () => {
  it('la recherche par rayon et par zone utilise l’index GiST', async () => {
    const id = await owner();
    // 6 000 annonces réparties sur les 4 villes
    await db.execute(sql`
      insert into listings (rubric, transaction, category, status, title, slug, description, city, lat, lng, owner_id, published_at, expires_at)
      select 'immo', 'rent', 'medical_floor', 'published', 'Masse ' || g, 'masse-' || g, 'Description de test assez longue.', c.city,
             c.lat + (random() - 0.5) * 0.2, c.lng + (random() - 0.5) * 0.2, ${id}, now(), now() + interval '30 days'
      from generate_series(1, 6000) g
      join (values (0, 'Casablanca', 33.5731, -7.5898), (1, 'Rabat', 34.0209, -6.8416), (2, 'Marrakech', 31.6295, -7.9811), (3, 'Tanger', 35.7595, -5.834)) c(i, city, lat, lng) on c.i = g % 4`);
    await db.execute(sql`analyze listings`);
    const explain = async (q: ReturnType<typeof sql>) => (await db.execute<{ 'QUERY PLAN': string }>(sql`explain (analyze, costs off) ${q}`)).rows.map((r) => r['QUERY PLAN']).join('\n');
    const radius = await explain(
      sql`select id from listings where ST_DWithin(location_public, ST_SetSRID(ST_MakePoint(-7.5898, 33.5731), 4326)::geography, 1000)`,
    );
    expect(radius).toMatch(/listings_location_public_gist/);
    const bbox = await explain(sql`select id from listings where location_public && ST_MakeEnvelope(-6.86, 34.0, -6.82, 34.04, 4326)::geography`);
    expect(bbox).toMatch(/listings_location_public_gist/);
    // Trace lisible dans la sortie des tests (reprise dans docs/rubriques/postgis.md)
    // eslint-disable-next-line no-console -- preuve EXPLAIN visible dans les journaux de la CI
    console.info(`EXPLAIN rayon 1 km (Casablanca, 6 000 annonces)\n${radius}\n\nEXPLAIN zone (Rabat)\n${bbox}`);
  });
});
