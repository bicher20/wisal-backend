import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages, listings, supplyProducts, taxonomyTerms, users } from '../src/db/schema.js';
import { citySlug } from '../src/modules/seo/seo.service.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { eq } from 'drizzle-orm';

beforeEach(resetDb);

const day = 86_400_000;

async function seedListings() {
  const owner = await registeredAgent({ email: 'proprio@exemple.ma' });
  const [u] = await db.select().from(users).where(eq(users.email, 'proprio@exemple.ma'));
  const base = { transaction: 'location', category: 'local', description: 'Local adapté à un cabinet dentaire.', ownerId: u!.id, publishedAt: new Date() };
  const rows = [
    ...[1, 2, 3].map((i) => ({ ...base, rubric: 'immo' as const, title: `Local ${i}`, slug: `local-${i}`, city: 'Fès', status: 'published' as const, expiresAt: new Date(Date.now() + 30 * day) })),
    { ...base, rubric: 'immo' as const, title: 'Local Rabat', slug: 'local-rabat', city: 'Rabat', status: 'published' as const, expiresAt: new Date(Date.now() + 30 * day) },
    { ...base, rubric: 'immo' as const, title: 'Brouillon', slug: 'brouillon', city: 'Rabat', status: 'draft' as const, expiresAt: new Date(Date.now() + 30 * day) },
    { ...base, rubric: 'career' as const, transaction: 'cdi', category: 'assistant', title: 'Offre active', slug: 'offre-active', city: 'Casablanca', status: 'published' as const, expiresAt: new Date(Date.now() + 10 * day) },
    { ...base, rubric: 'career' as const, transaction: 'cdi', category: 'assistant', title: 'Offre expirée', slug: 'offre-expiree', city: 'Casablanca', status: 'published' as const, expiresAt: new Date(Date.now() - day) },
  ];
  await db.insert(listings).values(rows);
  return owner;
}

describe('SEO : plan du site par rubrique', () => {
  it('liste les annonces publiées, exclut brouillons et offres expirées, chemins du site', async () => {
    await seedListings();
    const { a } = await agent();
    const immo = await a.get('/api/seo/sitemap/immo').expect(200);
    const paths = immo.body.items.map((i: { path: string }) => i.path);
    expect(paths).toContain('/immo/annonce/local-1');
    expect(paths).not.toContain('/immo/annonce/brouillon');
    expect(immo.body.items[0].lastmod).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(immo.headers['cache-control']).toContain('max-age=300');

    const career = await a.get('/api/seo/sitemap/career').expect(200);
    expect(career.body.items.map((i: { path: string }) => i.path)).toEqual(['/career/offre-active']);

    expect((await a.get('/api/seo/sitemap/inconnu')).status).toBe(400);
  });

  it('index : seulement les sections non vides, avec la date la plus récente ; rubriques absentes sans erreur', async () => {
    await seedListings();
    const { a } = await agent();
    const idx = await a.get('/api/seo/sitemap').expect(200);
    const names = idx.body.sections.map((s: { name: string }) => s.name);
    expect(names).toEqual(expect.arrayContaining(['immo', 'career', 'villes']));
    expect(names).not.toContain('transfer');
    // Sections d'autres branches : vides (table absente ou sans données) mais jamais en erreur
    for (const s of ['lab', 'design', 'build', 'supply', 'media', 'academy', 'campus']) expect((await a.get(`/api/seo/sitemap/${s}`)).status).toBe(200);
  });

  it('supply : pages catégories avec au moins un produit actif (sous-catégories comprises), puis fiches produits', async () => {
    // Catégories Fournitures : termes de la taxonomie (schéma « supply.category », #50)
    const cat = (slug: string, labelFr: string, sortOrder: number, parentId?: string) => db.insert(taxonomyTerms).values({ scheme: 'supply.category', code: slug, slug, labelFr, sortOrder, parentId: parentId ?? null }).returning();
    const [hygiene] = await cat('hygiene', 'Hygiène', 1);
    const [gants] = await cat('gants', 'Gants', 1, hygiene!.id);
    const [empreintes] = await cat('empreintes', 'Empreintes', 2);
    await cat('vide', 'Vide', 3);
    const old = new Date(Date.now() - 10 * day);
    const recent = new Date(Date.now() - day);
    await db.insert(supplyProducts).values([
      { slug: 'gants-nitrile', name: 'Gants nitrile', categoryId: gants!.id, status: 'active', updatedAt: recent },
      { slug: 'masques', name: 'Masques', categoryId: hygiene!.id, status: 'active', updatedAt: old },
      { slug: 'alginate', name: 'Alginate', categoryId: empreintes!.id, status: 'draft' },
    ]);
    const { a } = await agent();
    const res = await a.get('/api/seo/sitemap/supply').expect(200);
    const items = res.body.items as { path: string; lastmod: string }[];
    const paths = items.map((i) => i.path);
    // catégories d'abord (pages de base du catalogue), puis les fiches produits actives
    expect(paths.slice(0, 2).sort()).toEqual(['/supply?categorie=gants', '/supply?categorie=hygiene']);
    expect(paths.slice(2).sort()).toEqual(['/supply/gants-nitrile', '/supply/masques']);
    // la catégorie parente prend la date du produit le plus récent de ses sous-catégories
    expect(items.find((i) => i.path === '/supply?categorie=hygiene')!.lastmod).toBe(recent.toISOString());
    expect(paths).not.toContain('/supply?categorie=empreintes'); // seulement un brouillon
    expect(paths).not.toContain('/supply?categorie=vide');
  });

  it('pages villes : indexables à partir de 3 annonces actives, adresse sans accents', async () => {
    await seedListings();
    const { a } = await agent();
    const res = await a.get('/api/seo/cities?rubric=immo').expect(200);
    const fes = res.body.items.find((c: { city: string }) => c.city === 'Fès');
    const rabat = res.body.items.find((c: { city: string }) => c.city === 'Rabat');
    expect(fes).toMatchObject({ slug: 'fes', count: 3, indexable: true });
    expect(rabat).toMatchObject({ count: 1, indexable: false });
    const villes = await a.get('/api/seo/sitemap/villes').expect(200);
    expect(villes.body.items.map((i: { path: string }) => i.path)).toEqual(['/immo/ville/fes']);
    expect(citySlug('Béni Mellal')).toBe('beni-mellal');
  });

  it('pages CMS : légales à la racine, arabe préfixé, noindex exclu', async () => {
    await db.insert(cmsPages).values([
      { type: 'legal', slug: 'mentions-legales', locale: 'fr', title: 'Mentions légales', status: 'published' },
      { type: 'legal', slug: 'mentions-legales', locale: 'ar', title: 'إشعار قانوني', status: 'published' },
      { type: 'page', slug: 'cachee', locale: 'fr', title: 'Cachée', status: 'published', seo: { noindex: true } },
      { type: 'page', slug: 'brouillon', locale: 'fr', title: 'Brouillon', status: 'draft' },
    ]);
    const { a } = await agent();
    const res = await a.get('/api/seo/sitemap/pages').expect(200);
    expect(res.body.items.map((i: { path: string }) => i.path).sort()).toEqual(['/ar/mentions-legales', '/mentions-legales']);
  });
});

describe('SEO : réglages par rubrique et rapport', () => {
  it('la rédaction modifie le SEO des rubriques ; lecture publique ; refus aux visiteurs et longueurs bornées', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const { a, csrf } = await agent();
    expect((await a.put('/api/admin/seo/rubrics').set('X-CSRF-Token', csrf).send({ value: {} })).status).toBe(401);
    const put = (value: unknown) => editor.a.put('/api/admin/seo/rubrics').set('X-CSRF-Token', editor.csrf).send({ value });
    await put({ immo: { title: 'Locaux pour cabinet dentaire au Maroc', description: 'Location et vente de locaux adaptés aux cabinets dentaires, vérifiés par Wisal.' } }).expect(200);
    expect((await put({ immo: { title: 'x'.repeat(71) } })).status).toBe(400);
    expect((await put({ inconnue: { title: 'x' } })).status).toBe(400);
    const pub = await a.get('/api/seo/rubrics').expect(200);
    expect(pub.body.immo.title).toBe('Locaux pour cabinet dentaire au Maroc');
  });

  it('rapport « Contenus sans description »', async () => {
    await db.insert(cmsPages).values([
      { type: 'guide', slug: 'sans-rien', locale: 'fr', title: 'Sans description', status: 'published' },
      { type: 'guide', slug: 'complet', locale: 'fr', title: 'Complet', status: 'published', seo: { description: 'Une description de longueur correcte pour les résultats de recherche Google au Maroc.' } },
      { type: 'page', slug: 'exclue', locale: 'fr', title: 'Exclue', status: 'published', seo: { noindex: true } },
    ]);
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const res = await editor.get('/api/admin/seo/missing').expect(200);
    expect(res.body.pages.map((p: { slug: string }) => p.slug)).toEqual(['sans-rien']);
    expect(res.body.pages[0].issues).toContain('Aucune description');
    expect(res.body.rubricsWithoutDescription).toContain('immo');
    const { a } = await agent();
    expect((await a.get('/api/admin/seo/missing')).status).toBe(401);
  });
});

describe('SEO : offre d’emploi', () => {
  it('la fiche publique expose la date de fin (JobPosting.validThrough)', async () => {
    await seedListings();
    const { a } = await agent();
    const res = await a.get('/api/career/jobs/offre-active').expect(200);
    expect(res.body.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});
