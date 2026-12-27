import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db, pool } from '../src/db/client.js';
import { cmsPages, listings, products } from '../src/db/schema.js';
import { containsText, textMatch } from '../src/modules/search/search.sql.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Recherche PostgreSQL (lot L8) : plein texte + trigrammes, pertinence, filtres combinés, suggestions. */

beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

const jpeg = () => sharp({ create: { width: 1000, height: 700, channels: 3, background: { r: 200, g: 190, b: 170 } } }).jpeg().toBuffer();

const immo = (over: Record<string, unknown> = {}) => ({
  transaction: 'rent',
  category: 'medical_floor',
  title: 'Plateau médical de 120 m² idéal cabinet dentaire',
  description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
  city: 'Casablanca',
  district: 'Maârif',
  price: 18000,
  priceUnit: 'month',
  surfaceM2: 120,
  details: { floor: 2, elevator: true },
  ...over,
});

type Ag = Awaited<ReturnType<typeof registeredAgent>>;

/** Crée, illustre, soumet puis fait approuver une annonce (même parcours que tests/immo.test.ts). */
async function publish(owner: Ag, mod: Ag, rubric: 'immo' | 'transfer', body: Record<string, unknown>) {
  const created = await owner.post(`/api/${rubric}/my-listings`, body);
  expect(created.status).toBe(201);
  await owner.a.post(`/api/${rubric}/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(), 'p.jpg').expect(201);
  await owner.post(`/api/${rubric}/my-listings/${created.body.id}/submit`).expect(200);
  await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'approve' }).expect(200);
  return created.body as { id: string; slug: string };
}

/** Quatre annonces Immo publiées (D la plus récente) et un brouillon. */
async function catalogue() {
  const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'proprio@example.ma' });
  const mod = await staffAgent('nadia@wisal.ma', 'moderator');
  const a = await publish(owner, mod, 'immo', immo());
  const c = await publish(
    owner,
    mod,
    'immo',
    immo({ category: 'equipped_cabinet', title: 'Cabinet dentaire équipé à reprendre au centre-ville', district: 'Gauthier', surfaceM2: 90, price: 25000 }),
  );
  const b = await publish(
    owner,
    mod,
    'immo',
    immo({ category: 'bare_premises', title: 'Local nu en rez-de-chaussée sur avenue passante', description: 'Local brut de 200 m² sur une avenue très fréquentée, vitrine large, idéal commerce ou agence bancaire.', city: 'Marrakech', district: 'Guéliz', surfaceM2: 200 }),
  );
  // D : « cabinet dentaire » seulement dans la description, publiée en dernier
  const d = await publish(
    owner,
    mod,
    'immo',
    immo({ category: 'bare_premises', title: 'Local commercial lumineux proche du tramway', description: 'Grand local au calme, très lumineux, qui conviendrait à un cabinet dentaire : arrivées d’eau possibles, parking.', city: 'Rabat', district: 'Agdal', surfaceM2: 150 }),
  );
  // Ordre de publication certain (tri « recent » vérifiable)
  const t0 = Date.now();
  for (const [i, l] of [a, c, b, d].entries()) await db.update(listings).set({ publishedAt: new Date(t0 - (10 - i) * 60_000) }).where(eq(listings.id, l.id));
  // Brouillon : jamais trouvé, ni en recherche ni en suggestion
  const draft = await owner.post('/api/immo/my-listings', immo({ title: 'Plateau confidentiel encore en brouillon' }));
  expect(draft.status).toBe(201);
  return { owner, mod, a, b, c, d };
}

const slugs = (res: { body: { items: { slug: string }[] } }) => res.body.items.map((i) => i.slug);

describe('recherche Immo tolérante (plein texte + trigrammes)', () => {
  it('trouve malgré les accents absents et les fautes de frappe', async () => {
    const { a, c, d } = await catalogue();
    const { a: pub } = await agent();
    // Sans accent : quartier « Maârif »
    expect(slugs(await pub.get('/api/immo/listings?q=maarif'))).toEqual([a.slug]);
    // Sans accent, plusieurs mots : « Plateau médical »
    expect(slugs(await pub.get('/api/immo/listings?q=plateau%20medical'))).toContain(a.slug);
    // Faute de frappe dans un mot du titre
    expect(slugs(await pub.get('/api/immo/listings?q=plateu'))).toEqual([a.slug]);
    // Faute de frappe dans une expression : « cabinet dentarie »
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet%20dentarie'))).toEqual(expect.arrayContaining([a.slug, c.slug]));
    // Plein texte dans la description, sans accent : « arrivees » (forme accentuée en base, racine française)
    expect(slugs(await pub.get('/api/immo/listings?q=arrivees'))).toEqual(expect.arrayContaining([a.slug, d.slug]));
    // Rien d'inventé : un mot absent ne renvoie rien ; la saisie n'est jamais interprétée comme du SQL ou un motif
    expect((await pub.get('/api/immo/listings?q=zzqxw')).body.total).toBe(0);
    expect((await pub.get('/api/immo/listings?q=%25')).body.total).toBe(0);
    expect((await pub.get("/api/immo/listings?q=' or 1=1 --")).status).toBe(200);
    // Le brouillon n'apparaît jamais
    expect(slugs(await pub.get('/api/immo/listings?q=confidentiel'))).toEqual([]);
  });

  it('trie par pertinence par défaut avec q, sans écraser un tri explicite', async () => {
    const { a, b, c, d } = await catalogue();
    const { a: pub } = await agent();
    const relevant = slugs(await pub.get('/api/immo/listings?q=cabinet%20dentaire'));
    // Les deux titres qui contiennent l'expression passent devant D (description seulement), pourtant plus récente
    expect(relevant).toHaveLength(3);
    expect(relevant.slice(0, 2).sort()).toEqual([a.slug, c.slug].sort());
    expect(relevant[2]).toBe(d.slug);
    // sort=relevance explicite : même ordre
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet%20dentaire&sort=relevance'))).toEqual(relevant);
    // Tri explicite respecté : plus récentes d'abord (D, puis C, puis A)
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet%20dentaire&sort=recent'))).toEqual([d.slug, c.slug, a.slug]);
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet%20dentaire&sort=surface_desc'))).toEqual([d.slug, a.slug, c.slug]);
    // Sans q : plus récentes d'abord, comme avant
    expect(slugs(await pub.get('/api/immo/listings'))).toEqual([d.slug, b.slug, c.slug, a.slug]);
    // Tri inconnu refusé (validation Zod)
    expect((await pub.get('/api/immo/listings?q=cabinet&sort=pertinence')).status).toBe(400);
  });

  it('combine q avec les filtres existants (ville, catégorie, surface, prix, rayon PostGIS)', async () => {
    const { a, c, d } = await catalogue();
    const { a: pub } = await agent();
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet&city=casablanca'))).toEqual(expect.arrayContaining([a.slug, c.slug]));
    expect((await pub.get('/api/immo/listings?q=cabinet&city=casablanca')).body.total).toBe(2);
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet&city=Casablanca&category=equipped_cabinet'))).toEqual([c.slug]);
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet%20dentaire&minSurface=100'))).toEqual([a.slug, d.slug]);
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet&maxPrice=20000&city=Casablanca'))).toEqual([a.slug]);
    expect(slugs(await pub.get('/api/immo/listings?q=cabinet%20dentaire&city=Rabat'))).toEqual([d.slug]);
    expect((await pub.get('/api/immo/listings?q=cabinet&city=Tanger')).body.total).toBe(0);
    // Filtre géographique PostGIS inchangé : A est positionnée, rayon de 2 km autour d'elle
    await db.update(listings).set({ lat: 33.58712, lng: -7.63241 }).where(eq(listings.id, a.id));
    const near = await pub.get('/api/immo/listings?q=cabinet&near=33.5871,-7.6324&radius=2000');
    expect(near.status).toBe(200);
    expect(slugs(near)).toEqual([a.slug]);
    // Contrat de réponse inchangé
    const res = await pub.get('/api/immo/listings?q=plateau');
    expect(Object.keys(res.body).sort()).toEqual(['featured', 'featuredTotal', 'items', 'page', 'pages', 'perPage', 'total']);
    expect(res.body.items[0]).not.toHaveProperty('searchText');
    expect(res.body.items[0]).not.toHaveProperty('searchVector');
  });
});

describe('recherche Cession', () => {
  it('tolère une faute de frappe et ne renvoie que des annonces publiées', async () => {
    const seller = await registeredAgent({ email: 'cedant@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const body = {
      transaction: 'full_sale',
      category: 'general',
      title: 'Cabinet d’omnipratique à céder, patientèle fidèle',
      description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.',
      city: 'Rabat',
      district: 'Agdal',
      price: 1_200_000,
      details: { revenueRange: '1m_2m', chairs: 2, staffCount: 2, yearsActive: 18, premises: 'lease', reason: 'retirement', priceVisible: false },
    };
    const l = await publish(seller, mod, 'transfer', body);
    await seller.post('/api/transfer/my-listings', { ...body, title: 'Cabinet d’orthodontie confidentiel non publié' }).expect(201);
    const { a: pub } = await agent();
    expect(slugs(await pub.get('/api/transfer/listings?q=omnipratque'))).toEqual([l.slug]);
    expect(slugs(await pub.get('/api/transfer/listings?q=patientele'))).toEqual([l.slug]);
    expect(slugs(await pub.get('/api/transfer/listings?q=orthodontie'))).toEqual([]);
    expect((await pub.get('/api/transfer/listings?q=cabinet&sort=price_asc')).status).toBe(200);
  });
});

describe('suggestions GET /api/search/suggest', () => {
  it('titres et villes proches, annonces publiées uniquement', async () => {
    const { a } = await catalogue();
    const { a: pub } = await agent();
    const res = await pub.get('/api/search/suggest?q=plato&rubric=immo');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.body.items.map((i: { slug: string }) => i.slug)).toEqual([a.slug]);
    expect(Object.keys(res.body.items[0]).sort()).toEqual(['city', 'rubric', 'slug', 'title']);
    // Le brouillon « Plateau confidentiel… » n'est jamais suggéré
    const all = await pub.get('/api/search/suggest?q=plateau');
    expect(all.body.items.map((i: { title: string }) => i.title).join(' ')).not.toContain('confidentiel');
    // Annonce expirée ou archivée : plus suggérée
    await db.update(listings).set({ status: 'expired' }).where(eq(listings.id, a.id));
    expect((await pub.get('/api/search/suggest?q=plateau')).body.items).toEqual([]);
    // Villes : début du nom, sans tenir compte de la casse ni des accents, avec le nombre d'annonces publiées
    const cities = await pub.get('/api/search/suggest?q=casa');
    expect(cities.body.cities).toEqual([{ name: 'Casablanca', count: 1 }]);
    expect((await pub.get('/api/search/suggest?q=marakech')).body.cities).toEqual([{ name: 'Marrakech', count: 1 }]);
    // Casse différente : une seule ville, les deux annonces comptées ; une ville sans rapport n'est pas proposée
    await db.update(listings).set({ status: 'published' }).where(eq(listings.id, a.id));
    await db.update(listings).set({ city: 'CASABLANCA' }).where(eq(listings.id, a.id));
    const merged = await pub.get('/api/search/suggest?q=casa&rubric=immo');
    expect(merged.body.cities).toHaveLength(1);
    expect(merged.body.cities[0].name.toLowerCase()).toBe('casablanca');
    expect(merged.body.cities[0].count).toBe(2);
    // Validation Zod
    expect((await pub.get('/api/search/suggest?q=a')).status).toBe(400);
    expect((await pub.get('/api/search/suggest?q=plateau&rubric=career')).status).toBe(400);
    expect((await pub.get('/api/search/suggest?q=plateau&limit=50')).status).toBe(400);
  });
});

describe('index utilisés (EXPLAIN)', () => {
  /** Plan d'une requête Drizzle ; parcours séquentiel désactivé pour vérifier que l'index peut servir malgré une petite table de test. */
  async function plan(query: { toSQL(): { sql: string; params: unknown[] } }) {
    const { sql: text, params } = query.toSQL();
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('set local enable_seqscan = off');
      const res = await client.query(`explain ${text}`, params);
      await client.query('rollback');
      return res.rows.map((r: Record<string, string>) => r['QUERY PLAN']).join('\n');
    } finally {
      client.release();
    }
  }

  it('annonces, articles et équipement passent par les index GIN', async () => {
    const listingPlan = await plan(db.select({ id: listings.id }).from(listings).where(textMatch({ vector: listings.searchVector, text: listings.searchText }, 'cabinet dentarie')));
    // Plan affiché dans le journal de la CI (mesure de la PR)
    process.stdout.write(`EXPLAIN annonces (q = « cabinet dentarie »)\n${listingPlan}` + "\n");
    expect(listingPlan).toContain('listings_search_vector_gin');
    expect(listingPlan).toContain('listings_search_text_trgm');

    const articlePlan = await plan(db.select({ id: cmsPages.id }).from(cmsPages).where(textMatch({ vector: cmsPages.searchVector, text: cmsPages.searchText }, 'autoclave')));
    // Plan affiché dans le journal de la CI (mesure de la PR)
    process.stdout.write(`EXPLAIN articles (q = « autoclave »)\n${articlePlan}` + "\n");
    expect(articlePlan).toContain('cms_pages_search_vector_gin');
    expect(articlePlan).toContain('cms_pages_search_text_trgm');

    const equipPlan = await plan(db.select({ id: products.id }).from(products).where(containsText(products.searchText, 'fauteuil')));
    // Plan affiché dans le journal de la CI (mesure de la PR)
    process.stdout.write(`EXPLAIN équipement (q = « fauteuil »)\n${equipPlan}` + "\n");
    expect(equipPlan).toContain('products_search_text_trgm');

    // Les colonnes générées sont bien remplies par la base
    const [row] = await db.execute<{ v: string; t: string }>(sql`select to_tsvector('french', wisal_unaccent('Arrivées d''eau à Maârif')) as v, wisal_unaccent(lower('Maârif Œil')) as t`).then((r) => r.rows);
    expect(row!.t).toBe('maarif oeil');
    expect(row!.v).toContain('maarif');
  });
});
