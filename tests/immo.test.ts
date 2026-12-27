import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leads, listings, organizations, reports } from '../src/db/schema.js';
import { runListingLifecycle } from '../src/modules/listings/listings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

const jpeg = (w = 1200, h = 800) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 190, b: 170 } } })
    .withExif({ IFD0: { Copyright: 'test' } })
    .jpeg()
    .toBuffer();

const listing = (over: Record<string, unknown> = {}) => ({
  transaction: 'rent',
  category: 'medical_floor',
  title: 'Plateau médical de 120 m² idéal cabinet dentaire',
  description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
  city: 'Casablanca',
  district: 'Maârif',
  addressPrivate: '12 rue Exemple',
  lat: 33.58712,
  lng: -7.63241,
  locationConfirmed: true,
  price: 18000,
  priceUnit: 'month',
  surfaceM2: 120,
  details: { floor: 2, elevator: true, roomsPossible: 3, waterAndDrainage: true, parking: false },
  ...over,
});

/** Crée une annonce avec photo et la soumet. */
async function publishedListing(owner: Awaited<ReturnType<typeof registeredAgent>>, mod: Awaited<ReturnType<typeof staffAgent>>, over = {}) {
  const created = await owner.post('/api/immo/my-listings', listing(over));
  expect(created.status).toBe(201);
  await owner.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(), 'photo.jpg').expect(201);
  await owner.post(`/api/immo/my-listings/${created.body.id}/submit`).expect(200);
  await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'approve' }).expect(200);
  return created.body as { id: string; slug: string };
}

describe('publication d’une annonce Immo', () => {
  it('brouillon → photo obligatoire → modération → en ligne, avec notification', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'proprio@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const created = await owner.post('/api/immo/my-listings', listing());
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('draft');
    expect(created.body.slug).toMatch(/^plateau-medical-de-120-m-ideal-cabinet-dentaire-casablanca-[a-z2-9]{6}$/);

    const noPhoto = await owner.post(`/api/immo/my-listings/${created.body.id}/submit`);
    expect(noPhoto.body.code).toBe('PHOTO_REQUIRED');

    const up = await owner.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(), 'p1.jpg');
    expect(up.status).toBe(201);
    const sub = await owner.post(`/api/immo/my-listings/${created.body.id}/submit`);
    expect(sub.body.status).toBe('pending_review');

    // Invisible tant que non modérée
    expect((await owner.a.get('/api/immo/listings')).body.total).toBe(0);
    const reject = await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'reject' });
    expect(reject.body.code).toBe('REASON_REQUIRED');
    await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'approve' }).expect(200);

    const search = await owner.a.get('/api/immo/listings?city=casablanca');
    expect(search.body.total).toBe(1);
    const card = search.body.items[0];
    expect(card.photo).toMatch(/^http:\/\/localhost:4000\/media\/listings\/.+-sm\.webp$/);
    expect(card).not.toHaveProperty('addressPrivate');

    const notifs = await owner.get('/api/notifications');
    expect(notifs.body.items.map((n: { type: string }) => n.type)).toContain('listing.published');
  });

  it('une agence vérifiée publie directement', async () => {
    const agency = await registeredAgent({ accountType: 'agency', organizationName: 'Agence Atlas', email: 'agence@example.ma' });
    await db.update(organizations).set({ verificationStatus: 'approved' });
    const created = await agency.post('/api/immo/my-listings', listing());
    await agency.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', agency.csrf).attach('photos', await jpeg(), 'a.jpg');
    const sub = await agency.post(`/api/immo/my-listings/${created.body.id}/submit`);
    expect(sub.body.status).toBe('published');
    const detail = await agency.a.get(`/api/immo/listings/${created.body.slug}`);
    expect(detail.body.verified).toBe(true);
    expect(detail.body.publisher).toBe('Agence Atlas');
  });

  it('refuse les types de compte non autorisés et les champs invalides', async () => {
    const candidate = await registeredAgent({ accountType: 'candidate', organizationName: undefined, email: 'c@example.ma' });
    expect((await candidate.post('/api/immo/my-listings', listing())).status).toBe(403);
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'o@example.ma' });
    const bad = await owner.post('/api/immo/my-listings', listing({ transaction: 'sale', priceUnit: 'month', lat: 48.85 }));
    expect(bad.status).toBe(400);
    const paths = bad.body.details.map((i: { path: string[] }) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['lat', 'priceUnit']));
  });

  it('une modification d’annonce publiée repasse en modération', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await publishedListing(owner, mod);
    const upd = await owner.a.patch(`/api/immo/my-listings/${l.id}`).set('X-CSRF-Token', owner.csrf).send({ price: 15000 });
    expect(upd.body.status).toBe('pending_review');
  });

  it('personne d’autre ne peut modifier l’annonce', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const other = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'autre@example.ma' });
    const created = await owner.post('/api/immo/my-listings', listing());
    await flushOutbox();
    const res = await other.a.patch(`/api/immo/my-listings/${created.body.id}`).set('X-CSRF-Token', other.csrf).send({ price: 1 });
    expect(res.status).toBe(403);
    // Un brouillon n'est pas visible publiquement
    expect((await other.a.get(`/api/immo/listings/${created.body.slug}`)).status).toBe(404);
  });
});

describe('photos', () => {
  it('réencode en WebP, supprime les métadonnées, refuse les faux fichiers et les SVG', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const created = await owner.post('/api/immo/my-listings', listing());
    const url = `/api/immo/my-listings/${created.body.id}/photos`;

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const r1 = await owner.a.post(url).set('X-CSRF-Token', owner.csrf).attach('photos', svg, { filename: 'x.jpg', contentType: 'image/jpeg' });
    expect(r1.body.code).toBe('UNSUPPORTED_FILE');

    const r2 = await owner.a.post(url).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(200, 150), 'petit.jpg');
    expect(r2.body.code).toBe('IMAGE_TOO_SMALL');

    await owner.a.post(url).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(4000, 3000), 'grand.jpg').expect(201);
    const [row] = await db.select().from(listings);
    const { storage } = await import('../src/shared/storage/storage.js');
    const detail = await owner.a.get(`/api/immo/listings/${row!.slug}`);
    const key = new URL(detail.body.photos[0].large).pathname.replace('/media/', '');
    const chunks: Buffer[] = [];
    for await (const c of await storage.get('public', key)) chunks.push(c as Buffer);
    const meta = await sharp(Buffer.concat(chunks)).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(1600);
    expect(meta.exif).toBeUndefined();
  });
});

describe('recherche, détail, contact', () => {
  it('filtre, trie, sépare « À la une » des résultats et arrondit la position', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const a = await publishedListing(owner, mod, { price: 12000, title: 'Local nu 80 m² à Gauthier pour cabinet', district: 'Gauthier', surfaceM2: 80, details: { elevator: false } });
    const b = await publishedListing(owner, mod, { price: 25000 });
    await publishedListing(owner, mod, { city: 'Rabat', district: 'Agdal' });

    const cheap = await owner.a.get('/api/immo/listings?city=Casablanca&maxPrice=15000');
    expect(cheap.body.items.map((i: { id: string }) => i.id)).toEqual([a.id]);
    const elevator = await owner.a.get('/api/immo/listings?city=Casablanca&elevator=true');
    expect(elevator.body.items.map((i: { id: string }) => i.id)).toEqual([b.id]);
    const sorted = await owner.a.get('/api/immo/listings?city=Casablanca&sort=price_asc');
    expect(sorted.body.items.map((i: { price: number }) => i.price)).toEqual([12000, 25000]);

    await mod.post(`/api/admin/moderation/listings/${a.id}/feature`, { days: 7 }).expect(200);
    const featured = await owner.a.get('/api/immo/listings?city=Casablanca&sort=price_desc');
    // « À la une » dans un encart séparé ; les résultats organiques ne l'épinglent plus et l'excluent
    expect(featured.body.featured.map((i: { id: string }) => i.id)).toEqual([a.id]);
    expect(featured.body.featured[0].featuredKind).toBe('editorial');
    expect(featured.body.items.map((i: { id: string }) => i.id)).toEqual([b.id]);
    expect(featured.body).toMatchObject({ total: 2, featuredTotal: 1 });

    const detail = await owner.a.get(`/api/immo/listings/${b.slug}`);
    expect(detail.body.lat).toBe(33.585);
    expect(detail.body.lng).toBe(-7.63);
  });

  it('le contact crée un lead Immo tracé, notifie l’annonceur et compte les vues', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await publishedListing(owner, mod);
    const dr = await registeredAgent({ email: 'dr.karim@example.ma' });
    const visitor = await dr.a.get(`/api/immo/listings/${l.slug}`);
    expect(visitor.body).not.toHaveProperty('addressPrivate');
    expect(visitor.body).not.toHaveProperty('viewsCount');

    const self = await owner.post(`/api/immo/listings/${l.id}/contact`, { message: 'Test de mon annonce' });
    expect(self.body.code).toBe('OWN_LISTING');
    const res = await dr.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, est-il possible de visiter samedi ?', source: { utmSource: 'instagram' } });
    expect(res.status).toBe(201);

    const [lead] = await db.select().from(leads);
    expect(lead?.rubric).toBe('immo');
    expect(lead?.subjectId).toBe(l.id);
    const [row] = await db.select().from(listings).where(eq(listings.id, l.id));
    expect(row?.contactsCount).toBe(1);
    expect(row?.viewsCount).toBe(1);

    // Contact direct désactivé par défaut : le téléphone reste masqué
    expect((await dr.get(`/api/immo/listings/${l.id}/phone`)).status).toBe(403);
    await mod.post(`/api/admin/moderation/listings/${l.id}/contact-mode`, { mode: 'direct' }).expect(200);
    expect((await dr.get(`/api/immo/listings/${l.id}/phone`)).body.phone).toBe('+212612345678');
  });

  it('favoris et signalement', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await publishedListing(owner, mod);
    const dr = await registeredAgent({ email: 'dr.karim@example.ma' });
    await dr.post(`/api/immo/listings/${l.id}/favorite`).expect(204);
    await dr.post(`/api/immo/listings/${l.id}/favorite`).expect(204); // idempotent
    expect((await dr.get('/api/favorites')).body.items).toHaveLength(1);
    // Double clic : la modération ne reçoit qu'un signalement
    for (const r of await Promise.all([1, 2, 3].map(() => dr.post(`/api/immo/listings/${l.id}/report`, { reason: 'already_rented' })))) expect(r.status).toBe(202);
    const open = await mod.get('/api/admin/moderation/reports');
    expect(open.body.items).toHaveLength(1);
    await mod.post(`/api/admin/moderation/reports/${open.body.items[0].id}`, { status: 'resolved' }).expect(200);
    const [r] = await db.select().from(reports);
    expect(r?.status).toBe('resolved');
    // Déjà traité, ou autre motif : un nouveau signalement
    await dr.post(`/api/immo/listings/${l.id}/report`, { reason: 'already_rented' }).expect(202);
    await dr.post(`/api/immo/listings/${l.id}/report`, { reason: 'fraud' }).expect(202);
    expect(await db.select().from(reports)).toHaveLength(3);
  });
});

describe('cycle de vie', () => {
  it('rappel avant expiration (automatisation, J-3 par défaut), puis expiration, puis prolongation', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await publishedListing(owner, mod);
    // Une minute de marge : écrite et relue dans la même milliseconde, l'échéance était à trois jours pile, donc pas encore à rappeler
    await db.update(listings).set({ expiresAt: new Date(Date.now() + 3 * 24 * 3600_000 - 60_000) }).where(eq(listings.id, l.id));
    devOutbox.length = 0;
    expect(await runListingLifecycle(db)).toEqual({ reminded: 1, expired: 0 });
    expect(await runListingLifecycle(db)).toEqual({ reminded: 0, expired: 0 }); // un seul rappel
    expect(devOutbox[0]?.subject).toMatch(/^Votre annonce expire le /);
    expect(devOutbox[0]?.text).toContain(`/espace/annonces?renouveler=${l.id}`);

    await db.update(listings).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(listings.id, l.id));
    expect((await runListingLifecycle(db)).expired).toBe(1);
    expect((await owner.a.get('/api/immo/listings')).body.total).toBe(0);
    const renewed = await owner.post(`/api/immo/my-listings/${l.id}/renew`);
    expect(renewed.body.status).toBe('published');
  });

  it('baromètre : rien publié sous 5 annonces, médiane au m² au-delà', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    for (const price of [10000, 12000, 14000, 16000]) await publishedListing(owner, mod, { price, surfaceM2: 100 });
    expect((await owner.a.get('/api/immo/barometer')).body.items).toHaveLength(0);
    await publishedListing(owner, mod, { price: 30000, surfaceM2: 100 });
    const b = await owner.a.get('/api/immo/barometer');
    expect(b.body.items[0]).toMatchObject({ city: 'Casablanca', transaction: 'rent', n: 5, medianPerM2: 140 });
    expect(b.body.externalReferences.length).toBeGreaterThan(0);
  });
});
