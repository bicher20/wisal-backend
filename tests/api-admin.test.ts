import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { campusEvents, equipCategories, products, supplyVariants, users } from '../src/db/schema.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Manques d'API signalés par l'admin (lot M1) : reventes lues par la modération, dates Campus, stock attendu, recherche Fournitures. */
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table supply_variants, supply_products restart identity cascade`);
});

type Staff = Awaited<ReturnType<typeof staffAgent>>;
const patch = (ag: Staff, url: string, body: object) => ag.a.patch(url).set('X-CSRF-Token', ag.csrf).send(body);

describe('équipement : liste pour la modération (A10-4)', () => {
  it('elle lit les reventes, pas le catalogue ni ses coefficients ; le catalogue lit tout ; les autres rien', async () => {
    await registeredAgent();
    const [seller] = await db.select().from(users);
    const [cat] = await db.select().from(equipCategories).where(eq(equipCategories.slug, 'fauteuils'));
    const row = (over: object) => ({ categoryId: cat!.id, name: 'x', slug: 'x', description: 'd', specs: {}, status: 'pending_review' as const, ...over });
    await db.insert(products).values([row({ name: 'Autoclave occasion', slug: 'autoclave', sellerType: 'practitioner', sellerId: seller!.id, basePrice: 100 }), row({ name: 'Fauteuil neuf', slug: 'fauteuil', sellerType: 'wisal', coefficient: 1.4, basePrice: 200 })]);
    const url = '/api/admin/equip/products';
    const names = async (ag: Staff, qs = '') => ((await ag.get(url + qs)).body.items as { name: string }[] | undefined)?.map((p) => p.name).sort();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect(await names(mod, '?status=pending_review')).toEqual(['Autoclave occasion']);
    expect((await mod.get(`${url}?seller=wisal`)).status).toBe(403);
    expect(await names(await staffAgent('karim@wisal.ma', 'sales'))).toEqual(['Autoclave occasion', 'Fauteuil neuf']);
    expect((await (await staffAgent('lina@wisal.ma', 'notifications_manager')).get(url)).status).toBe(403);
    expect((await patch(mod, `${url}/${(await db.select().from(products))[0]!.id}`, { name: 'Autre nom' })).status).toBe(403);
  });
});

describe('Campus : champs vidés et dates (A03-17)', () => {
  it('null efface les champs facultatifs ; date de début jamais effacée ; dates contrôlées avant l’écriture', async () => {
    const editor = await staffAgent('lina@wisal.ma', 'editor');
    const day = (n: number) => new Date(Date.UTC(2027, 4, n, 9)).toISOString();
    const base = { title: 'Forum des métiers dentaires', kind: 'fair', description: 'Rencontres entre étudiants et cabinets recruteurs.', city: 'Rabat', status: 'published' };
    expect((await editor.post('/api/admin/campus/events', { ...base, startsAt: null })).status).toBe(400);
    const { id } = (await editor.post('/api/admin/campus/events', { ...base, startsAt: day(10), endsAt: day(12), venue: 'Faculté', organizer: 'Wisal', externalUrl: 'https://exemple.ma' }).expect(201)).body;
    const url = `/api/admin/campus/events/${id}`;
    const row = async () => (await db.select().from(campusEvents).where(eq(campusEvents.id, id)))[0]!;
    // Refus : rien n'est enregistré, pas même le titre envoyé avec
    expect((await patch(editor, url, { title: 'Titre refusé', startsAt: day(15) })).body.code).toBe('INVALID_DATES');
    expect((await patch(editor, url, { endsAt: day(9) })).body.code).toBe('INVALID_DATES');
    expect((await patch(editor, url, { startsAt: null })).status).toBe(400);
    expect(await row()).toMatchObject({ title: base.title, startsAt: new Date(day(10)), endsAt: new Date(day(12)) });
    await patch(editor, url, { endsAt: null, venue: null, organizer: null, externalUrl: null }).expect(200);
    expect(await row()).toMatchObject({ endsAt: null, venue: null, organizer: null, externalUrl: null, status: 'published', city: 'Rabat' });
    await patch(editor, url, { startsAt: day(20) }).expect(200);
  });
});

describe('Fournitures', () => {
  const create = async (sales: Staff, name: string, sku: string, brand?: string) => (await sales.post('/api/admin/supply/products', { name, ...(brand ? { brand } : {}), status: 'active', variants: [{ sku, label: 'M', priceCents: 12_000, stock: 20 }] }).expect(201)).body.id as string;

  it('stock attendu différent : 409, rien n’est enregistré ; juste ou absent : enregistré (A02-7)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await create(sales, 'Gants nitrile', 'GN-M');
    const [v] = await db.update(supplyVariants).set({ stock: 17 }).returning(); // trois ventes depuis l'ouverture de l'écran
    const url = `/api/admin/supply/variants/${v!.id}`;
    const row = async () => (await db.select().from(supplyVariants))[0]!;
    const refused = await patch(sales, url, { priceCents: 13_000, stock: 50, expectedStock: 20 });
    expect([refused.status, refused.body.code, refused.body.details]).toEqual([409, 'STOCK_CHANGED', { stock: 17 }]);
    expect(await row()).toMatchObject({ priceCents: 12_000, stock: 17 });
    await patch(sales, url, { stock: 47, expectedStock: 17 }).expect(200);
    await patch(sales, url, { stock: 40 }).expect(200);
    expect((await row()).stock).toBe(40);
  });

  it('recherche par nom sans accents, marque ou référence (A02-10)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await create(sales, 'Fraises diamantées', 'FD_01', 'Komet');
    await create(sales, 'Gants nitrile', 'GN-M');
    const names = async (q: string) => (await sales.get('/api/admin/supply/products').query({ q })).body.items.map((p: { name: string }) => p.name);
    expect(await names('diamantees')).toEqual(['Fraises diamantées']);
    expect(await names('KOMET')).toEqual(['Fraises diamantées']);
    expect(await names('gn-m')).toEqual(['Gants nitrile']);
    expect(await names('D_0')).toEqual(['Fraises diamantées']);
    expect(await names('N_M')).toEqual([]);
    expect(await names('introuvable')).toEqual([]);
    expect(await names('')).toHaveLength(2);
  });
});
