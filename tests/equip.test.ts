import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { equipCategories, leads, products } from '../src/db/schema.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, registeredAgent, resetDb, staffAgent, verrouTenu } from './helpers.js';

beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

const jpeg = () => sharp({ create: { width: 900, height: 700, channels: 3, background: { r: 230, g: 230, b: 235 } } }).jpeg().toBuffer();
const catId = async (slug: string) => (await db.select().from(equipCategories).where(eq(equipCategories.slug, slug)))[0]!.id;

async function catalogue() {
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const fauteuils = await catId('fauteuils');
  const mk = async (body: Record<string, unknown>) => {
    const r = await sales.post('/api/admin/equip/products', { categoryId: fauteuils, ...body });
    expect(r.status).toBe(201);
    await sales.post(`/api/admin/equip/products/${r.body.id}/status`, { status: 'published' }).expect(200);
    return r.body as { id: string; slug: string };
  };
  const a = await mk({ name: 'Fauteuil X5', brand: 'Alpha', priceMode: 'shown', basePrice: 100_000, specs: { Éclairage: 'LED', Garantie: '2 ans', Commande: 'Pédale' }, services: ['installation', 'financing'] });
  const b = await mk({ name: 'Fauteuil Z3', brand: 'Beta', priceMode: 'from', basePrice: 80_000, specs: { Éclairage: 'LED', Garantie: '3 ans' } });
  const c = await mk({ name: 'Fauteuil Premium', brand: 'Gamma', priceMode: 'quote' });
  return { sales, a, b, c, fauteuils };
}

describe('catalogue et prix', () => {
  it('applique les coefficients (produit > catégorie > global) et l’arrondi', async () => {
    const { sales, a, b, fauteuils } = await catalogue();
    const { a: pub } = await agent();
    let list = await pub.get('/api/equip/products?category=fauteuils&sort=price_asc');
    expect(list.body.items.map((i: { price: number | null }) => i.price)).toEqual([80_000, 100_000, null]);

    await setSetting(db, 'equip.pricing', { globalCoefficient: 1.2, roundTo: 100 }, sales.id);
    await sales.a.patch(`/api/admin/equip/categories/${fauteuils}`).set('X-CSRF-Token', sales.csrf).send({ slug: 'fauteuils', name: 'Fauteuils et units', coefficient: 1.1, parentId: null, position: 10 }).expect(200);
    await sales.a.patch(`/api/admin/equip/products/${a.id}`).set('X-CSRF-Token', sales.csrf).send({ coefficient: 0.95 }).expect(200);
    list = await pub.get('/api/equip/products?category=fauteuils&sort=price_asc');
    const prices = Object.fromEntries(list.body.items.map((i: { id: string; price: number | null }) => [i.id, i.price]));
    expect(prices[a.id]).toBe(95_000); // coefficient produit
    expect(prices[b.id]).toBe(88_000); // coefficient catégorie 1,1
    expect(list.body.brands).toEqual(['Alpha', 'Beta', 'Gamma']);

    const filtered = await pub.get('/api/equip/products?maxPrice=90000');
    expect(filtered.body.items.map((i: { id: string }) => i.id)).toEqual([b.id]);
  });

  it('les sous-catégories sont incluses dans la catégorie parente', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const sub = await catId('radiologie-capteurs');
    const r = await sales.post('/api/admin/equip/products', { categoryId: sub, name: 'Capteur intra-oral T2', priceMode: 'quote' });
    await sales.post(`/api/admin/equip/products/${r.body.id}/status`, { status: 'published' });
    const { a } = await agent();
    expect((await a.get('/api/equip/products?category=radiologie')).body.total).toBe(1);
    const detail = await a.get(`/api/equip/products/${r.body.slug}`);
    expect(detail.body.breadcrumb.map((b: { slug: string }) => b.slug)).toEqual(['radiologie', 'radiologie-capteurs']);
    expect(detail.body).not.toHaveProperty('basePrice');
  });

  it('catalogue All Medical Dental masqué tant que l’interrupteur est désactivé', async () => {
    const { sales, a } = await catalogue();
    await db.update(products).set({ source: 'all_medical_dental' }).where(eq(products.id, a.id));
    const { a: pub } = await agent();
    expect((await pub.get('/api/equip/products')).body.total).toBe(2);
    expect((await pub.get(`/api/equip/products/${a.slug}`)).status).toBe(404);
    await setSetting(db, 'equip.allMedicalDental', { enabled: true }, sales.id);
    expect((await pub.get('/api/equip/products')).body.total).toBe(3);
  });

  it('catalogue All Medical Dental masqué : absent aussi des similaires, refusé au comparateur et au devis (A02-12)', async () => {
    const { sales, a, b, c } = await catalogue();
    await db.update(products).set({ source: 'all_medical_dental' }).where(eq(products.id, a.id));
    const pub = await agent();
    const related = async () => ((await pub.get(`/api/equip/products/${b.slug}`)).body.related as { id: string }[]).map((r) => r.id).sort();
    const quote = () => pub.post('/api/equip/requests', { productIds: [a.id], action: 'quote', name: 'Samir Bennani', email: 'samir@example.ma', phone: '0661223344' });
    expect(await related()).toEqual([c.id]);
    expect((await pub.post('/api/equip/compare', { ids: [a.id, b.id] })).body.code).toBe('UNKNOWN_PRODUCT');
    expect((await quote()).body.code).toBe('UNKNOWN_PRODUCT');
    await setSetting(db, 'equip.allMedicalDental', { enabled: true }, sales.id);
    expect(await related()).toEqual([a.id, c.id].sort());
    expect((await pub.post('/api/equip/compare', { ids: [a.id, b.id] })).status).toBe(200);
    expect((await quote()).status).toBe(201);
  });

  it('plus de 2 000 produits : total exact, tri et marques sur tout le catalogue (A08-2)', async () => {
    const { sales, fauteuils } = await catalogue();
    const rows = Array.from({ length: 2001 }, (_, i) => ({ categoryId: fauteuils, slug: `lot-${i}`, name: `Lot ${i}`, brand: i === 2000 ? 'Zeta' : 'Delta', status: 'published' as const, priceMode: 'shown' as const, basePrice: 1000 + i, createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000) }));
    for (let i = 0; i < rows.length; i += 500) await db.insert(products).values(rows.slice(i, i + 500));
    await db.insert(products).values({ categoryId: fauteuils, slug: 'le-plus-recent', name: 'Le plus récent', brand: 'Omega', status: 'published', priceMode: 'shown', basePrice: 900_000, createdAt: new Date(Date.now() + 60_000) });
    await setSetting(db, 'equip.pricing', { globalCoefficient: 1.15, roundTo: 10 }, sales.id);
    const { a: pub } = await agent();
    const recent = (await pub.get('/api/equip/products?sort=recent')).body;
    expect(recent.total).toBe(2005);
    expect(recent.items[0].slug).toBe('le-plus-recent');
    expect(recent.brands).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma', 'Omega', 'Zeta']);
    const slugs = new Set<string>();
    for (let p = 1; p <= 3; p++) for (const i of (await pub.get(`/api/equip/products?sort=price_desc&page=${p}`)).body.items) slugs.add(i.slug);
    expect(slugs.size).toBe(3 * recent.perPage);
    const desc = (await pub.get('/api/equip/products?sort=price_desc')).body.items as { price: number | null }[];
    expect(desc.slice(0, 4).map((i) => i.price)).toEqual([1_035_000, 115_000, 92_000, 3450]);
    // Prix filtré = prix affiché (coefficient et arrondi compris)
    const cheap = (await pub.get('/api/equip/products?sort=price_asc&maxPrice=1150')).body;
    expect(cheap.items.every((i: { price: number }) => i.price <= 1150)).toBe(true);
    expect(cheap.total).toBe(rows.filter((r) => Math.round((r.basePrice * 1.15) / 10) * 10 <= 1150).length);
  });

  it('seule l’équipe catalogue gère les produits ; deux niveaux de catégories maximum', async () => {
    const dr = await registeredAgent();
    expect((await dr.post('/api/admin/equip/products', { categoryId: await catId('fauteuils'), name: 'Test' })).status).toBe(403);
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const deep = await sales.post('/api/admin/equip/categories', { slug: 'test-trop-profond', name: 'Trop profond', parentId: await catId('radiologie-capteurs') });
    expect(deep.body.code).toBe('TOO_DEEP');
    const ok = await sales.post('/api/admin/equip/categories', { slug: 'test-loupes', name: 'Loupes', parentId: await catId('mobilier') });
    expect(ok.status).toBe(201);
  });
});

describe('comparateur et demandes', () => {
  it('aligne les caractéristiques et signale les différences', async () => {
    const { a, b } = await catalogue();
    const ag = await agent();
    const res = await ag.post('/api/equip/compare', { ids: [a.id, b.id] });
    const row = (k: string) => res.body.rows.find((r: { key: string }) => r.key === k);
    expect(row('Éclairage')).toMatchObject({ values: ['LED', 'LED'], differs: false });
    expect(row('Commande')).toMatchObject({ values: ['Pédale', '—'], differs: true });
    expect(row('Prix').values).toEqual(['100000 MAD', 'À partir de 80000 MAD']);
  });

  it('demande de devis → lead Equip avec les produits, sans nommer de fournisseur', async () => {
    const { sales, a, b } = await catalogue();
    // Produit du catalogue partenaire « All Medical Dental », le seul fournisseur connu de la base
    await db.update(products).set({ source: 'all_medical_dental', externalId: 'REF-FOURNISSEUR-77' }).where(eq(products.id, a.id));
    await setSetting(db, 'equip.allMedicalDental', { enabled: true }, sales.id);
    const dr = await registeredAgent();
    devOutbox.length = 0;
    const res = await dr.post('/api/equip/requests', { productIds: [a.id, b.id], action: 'demo', preferredSlots: ['Samedi matin'], wantsFinancing: true, city: 'Tanger' });
    expect(res.status).toBe(201);
    const [lead] = await db.select().from(leads);
    expect(lead?.type).toBe('demande_demo');
    expect((lead?.data as { products: unknown[] }).products).toHaveLength(2);
    // Ni la réponse, ni le suivi, ni l'e-mail au demandeur ne nomment le fournisseur
    const ack = devOutbox.filter((m) => m.to === 'dr.amal@example.ma');
    expect(ack).toHaveLength(1);
    const mine = await dr.get(`/api/leads/mine/${lead!.id}`);
    expect(mine.status).toBe(200);
    expect(JSON.stringify([res.body, mine.body, ack])).not.toMatch(/all[ _]medical[ _]dental|REF-FOURNISSEUR/i);
  });
});

describe('revente par un praticien', () => {
  it('soumission avec 2 photos minimum, vérification Wisal, tag « Vérifié »', async () => {
    const dr = await registeredAgent();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const body = { categoryId: await catId('sterilisation-autoclaves'), name: 'Autoclave classe B 18 L', description: 'Autoclave entretenu chaque année, carnet de maintenance disponible, cause changement de cabinet.', condition: 'used', basePrice: 22_000, yearOfPurchase: 2021 };
    expect((await owner.post('/api/equip/my-resales', body)).status).toBe(403);
    const created = await dr.post('/api/equip/my-resales', body);
    expect(created.status).toBe(201);
    await dr.a.post(`/api/equip/my-resales/${created.body.id}/photos`).set('X-CSRF-Token', dr.csrf).attach('photos', await jpeg(), 'a.jpg');
    expect((await dr.post(`/api/equip/my-resales/${created.body.id}/submit`)).body.code).toBe('PHOTO_REQUIRED');
    await dr.a.post(`/api/equip/my-resales/${created.body.id}/photos`).set('X-CSRF-Token', dr.csrf).attach('photos', await jpeg(), 'b.jpg');
    await dr.post(`/api/equip/my-resales/${created.body.id}/submit`).expect(200);

    const { a: pub } = await agent();
    expect((await pub.get('/api/equip/products?seller=practitioner')).body.total).toBe(0);
    expect((await mod.post(`/api/admin/equip/resales/${created.body.id}/verify`, { decision: 'reject' })).body.code).toBe('REASON_REQUIRED');
    await mod.post(`/api/admin/equip/resales/${created.body.id}/verify`, { decision: 'approve' }).expect(200);

    const list = await pub.get('/api/equip/products?seller=practitioner');
    expect(list.body.items[0]).toMatchObject({ price: 22_000, verifiedByWisal: true, condition: 'used' });
    const detail = await pub.get(`/api/equip/products/${created.body.slug}`);
    expect(detail.body.specs['Année d’achat']).toBe('2021');
  });
});

describe('vérification d’une revente par la modération (E17)', () => {
  /** Revente soumise, son vendeur et une modératrice sans droit sur le catalogue. */
  async function soumise() {
    const dr = await registeredAgent();
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    const r = await dr.post('/api/equip/my-resales', { categoryId: await catId('fauteuils'), name: 'Fauteuil A-dec 500', brand: 'A-dec', description: 'Fauteuil révisé chaque année, visible au cabinet sur rendez-vous.', condition: 'used', basePrice: 45_000 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const photos = async (n: number) => {
      const q = dr.a.post(`/api/equip/my-resales/${r.body.id}/photos`).set('X-CSRF-Token', dr.csrf);
      for (let i = 0; i < n; i++) q.attach('photos', await jpeg(), `p${i}.jpg`);
      return (await q.expect(201)).body.items as { id: string }[];
    };
    const ids = (await photos(3)).map((x) => x.id);
    await dr.post(`/api/equip/my-resales/${r.body.id}/submit`).expect(200);
    const url = `/api/equip/products/${r.body.slug}`;
    const verifier = (updatedAt?: string) => mod.post(`/api/admin/equip/resales/${r.body.id}/verify`, { decision: 'approve', ...(updatedAt ? { updatedAt } : {}) }).then((x) => x);
    return { dr, mod, id: r.body.id as string, slug: r.body.slug as string, ids, photos, url, verifier, version: async () => (await mod.get(url)).body.updatedAt as string };
  }

  it('fiche complète pour la modération, sans donnée du vendeur ; rien pour un produit Wisal ni pour un autre compte', async () => {
    const { mod, url, dr } = await soumise();
    const vue = await mod.get(url);
    expect(vue.status).toBe(200);
    expect(vue.body).toMatchObject({ name: 'Fauteuil A-dec 500', description: expect.stringContaining('révisé'), status: 'pending_review', updatedAt: expect.stringMatching(/^\d{4}-.*Z$/) });
    expect(vue.body.photos).toHaveLength(3);
    const [p] = await db.select().from(products).where(eq(products.slug, url.split('/').at(-1)!));
    for (const secret of [p!.sellerId!, dr.user.email as string, dr.user.lastName as string]) expect(JSON.stringify(vue.body)).not.toContain(secret);
    for (const champ of ['basePrice', 'coefficient', 'sku', 'source']) expect(vue.body).not.toHaveProperty(champ);

    const autre = await registeredAgent({ email: 'autre@example.ma', organizationName: 'Cabinet Autre' });
    expect((await autre.get(url)).status).toBe(404);
    expect((await (await agent()).get(url)).status).toBe(404);
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const w = await sales.post('/api/admin/equip/products', { categoryId: await catId('fauteuils'), name: 'Produit Wisal en brouillon', priceMode: 'quote' });
    expect((await mod.get(`/api/equip/products/${w.body.slug}`)).status).toBe(404);
    await sales.post(`/api/admin/equip/products/${w.body.id}/status`, { status: 'published' }).expect(200);
    const publie = await mod.get(`/api/equip/products/${w.body.slug}`);
    expect(publie.body).not.toHaveProperty('updatedAt');
    expect((await sales.get(url)).body.updatedAt).toBe(vue.body.updatedAt);
  });

  it('lue en vérification ou refusée, jamais en brouillon ni retirée, dans la fiche comme dans la liste (S8)', async () => {
    const { mod, url, id } = await soumise();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const liste = async (qui: typeof mod, suite = '') => ((await qui.get(`/api/admin/equip/products?seller=practitioner${suite}`)).body.items as { id: string }[]).some((x) => x.id === id);
    const vu: Record<string, [number, boolean]> = {};
    for (const status of ['draft', 'archived', 'rejected', 'pending_review'] as const) {
      await db.update(products).set({ status }).where(eq(products.id, id));
      vu[status] = [(await mod.get(url)).status, await liste(mod)];
      expect([(await sales.get(url)).status, await liste(sales)]).toEqual([200, true]); // droit catalogue inchangé
    }
    expect(vu).toEqual({ draft: [404, false], archived: [404, false], rejected: [200, true], pending_review: [200, true] });
    await db.update(products).set({ status: 'draft' }).where(eq(products.id, id));
    expect(await liste(mod, '&status=draft')).toBe(false);
  });

  it('version relue exigée : texte, photo ajoutée, retirée ou déplacée → 409, rien n’est publié', async () => {
    const s = await soumise();
    const changements: [string, () => Promise<unknown>][] = [
      ['texte', () => s.dr.a.patch(`/api/equip/my-resales/${s.id}`).set('X-CSRF-Token', s.dr.csrf).send({ basePrice: 40_000 }).expect(200)],
      ['photo ajoutée', () => s.photos(1)],
      ['photo retirée', () => s.dr.a.delete(`/api/equip/my-resales/${s.id}/photos/${s.ids[0]}`).set('X-CSRF-Token', s.dr.csrf).expect(204)],
      ['ordre', () => s.dr.post(`/api/equip/my-resales/${s.id}/photos/order`, { ids: [s.ids[2], s.ids[1]] }).expect(204)],
    ];
    for (const [nom, changer] of changements) {
      const avant = await s.version();
      await changer();
      const res = await s.verifier(avant);
      expect([nom, res.status, res.body.code]).toEqual([nom, 409, 'RESALE_CHANGED']);
      expect((await db.select().from(products).where(eq(products.id, s.id)))[0]).toMatchObject({ status: 'pending_review', verifiedByWisal: false });
    }
    expect((await s.verifier(await s.version())).body).toMatchObject({ status: 'published', verifiedByWisal: true });
  });

  it('modification en cours pendant la décision : la décision attend, puis refuse', async () => {
    const s = await soumise();
    const avant = await s.version();
    const res = await verrouTenu(
      (c) => c.query(`update products set description = 'Autre texte', updated_at = now() where id = $1`, [s.id]),
      () => s.verifier(avant),
    );
    expect([res.status, res.body.code]).toEqual([409, 'RESALE_CHANGED']);
  });

  it('sans version (admin actuel) : la décision passe ; deux décisions ensemble : une seule', async () => {
    const s = await soumise();
    const deux = await Promise.all([s.verifier(), s.verifier()]);
    expect(deux.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(deux.find((x) => x.status === 409)!.body.code).toBe('INVALID_STATUS');
  });

  it('liste de l’admin : première photo de chaque produit', async () => {
    const s = await soumise();
    const items = (await s.mod.get('/api/admin/equip/products?status=pending_review')).body.items as { id: string; photo: string | null }[];
    expect(items.find((x) => x.id === s.id)!.photo).toBe((await s.mod.get(s.url)).body.photos[0].small);
  });
});

describe('import du catalogue', () => {
  const csv = (rows: string[]) => Buffer.from(['reference;nom;marque;modele;categorie;etat;garantie_mois;mode_prix;prix_base;coefficient;services;caracteristiques;description', ...rows].join('\n'));

  it('simulation puis import, mise à jour par référence, tout ou rien en cas d’erreur', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const tpl = await sales.get('/api/admin/equip/import/template.csv');
    expect(tpl.text).toContain('reference;nom;marque');

    const good = csv(['FAU-1;Fauteuil A;Alpha;A1;fauteuils;neuf;24;à partir de;120 000;;installation|formation;Éclairage: LED | Têtière: double;Desc', 'AUT-1;Autoclave B;Beta;;sterilisation-autoclaves;reconditionné;12;affiché;30000;;;;']);
    const dry = await sales.a.post('/api/admin/equip/import').set('X-CSRF-Token', sales.csrf).attach('file', good, 'catalogue.csv');
    expect(dry.body).toMatchObject({ dryRun: true, total: 2, created: 2, updated: 0, errors: [] });
    expect(await db.select().from(products)).toHaveLength(0);

    const real = await sales.a.post('/api/admin/equip/import?dryRun=false').set('X-CSRF-Token', sales.csrf).attach('file', good, 'catalogue.csv');
    expect(real.body).toMatchObject({ dryRun: false, created: 2 });
    const [fa] = await db.select().from(products).where(eq(products.sku, 'FAU-1'));
    expect(fa).toMatchObject({ basePrice: 120_000, priceMode: 'from', condition: 'new', status: 'draft', services: ['installation', 'training'] });
    expect(fa?.specs).toEqual({ Éclairage: 'LED', Têtière: 'double' });

    const update = csv(['FAU-1;Fauteuil A;Alpha;A1;fauteuils;neuf;24;affiché;115000;;;;', 'BAD-1;Inconnu;;;categorie-inexistante;neuf;;devis;;;;;']);
    const withError = await sales.a.post('/api/admin/equip/import?dryRun=false').set('X-CSRF-Token', sales.csrf).attach('file', update, 'maj.csv');
    expect(withError.body.dryRun).toBe(true);
    expect(withError.body.errors[0]).toMatchObject({ line: 3, reference: 'BAD-1' });
    expect((await db.select().from(products).where(eq(products.sku, 'FAU-1')))[0]?.basePrice).toBe(120_000); // rien appliqué
  });

  it('refuse un fichier qui n’est ni CSV ni Excel', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const res = await sales.a.post('/api/admin/equip/import').set('X-CSRF-Token', sales.csrf).attach('file', await jpeg(), 'catalogue.csv');
    expect(res.body.code).toBe('UNSUPPORTED_FILE');
  });
});

describe('catalogue : carte et devis sans compte', () => {
  it('la carte porte la catégorie et le libellé de l’état', async () => {
    await catalogue();
    const res = await (await agent()).get('/api/equip/products');
    expect(res.body.items[0].category).toEqual({ slug: 'fauteuils', name: expect.any(String) });
    expect(res.body.items[0].conditionLabel).toBe('Neuf');
  });

  it('invité : devis avec coordonnées ; champ piège → 202 sans lead ; sans coordonnées → 400', async () => {
    const { a } = await catalogue();
    const ag = await agent();
    const body = { productIds: [a.id], action: 'quote', name: 'Samir Bennani', email: 'samir@example.ma', phone: '0661223344' };
    expect((await ag.post('/api/equip/requests', { productIds: [a.id], action: 'quote' })).status).toBe(400);
    expect((await ag.post('/api/equip/requests', { ...body, website: 'http://spam' })).status).toBe(202);
    expect(await db.select().from(leads)).toHaveLength(0);
    const ok = await ag.post('/api/equip/requests', body);
    expect(ok.status).toBe(201);
    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({ type: 'demande_devis', guestEmail: 'samir@example.ma', requesterId: null });
  });
});
