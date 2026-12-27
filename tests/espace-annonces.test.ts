import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import request from 'supertest';
import { academyRegistrations, auditLogs, equipCategories, jobApplications, leads, listingPhotos, listingPromotions, listings, payments, products, promotionOrders, users } from '../src/db/schema.js';
import { computeHash } from '../src/modules/payments/cmi.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { revalidationRequests } from '../src/shared/revalidate.js';
import { app, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

const signedApproved = (oid: string, amount: string) => {
  const f = { oid, amount, currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: `T${oid.slice(-6)}`, clientid: '600000000' };
  return { ...f, HASH: computeHash(f, 'CLE_MAGASIN_TEST') };
};

/**
 * Espace annonceur (19/12/2026) : suppression définitive si rien n'est lié (sinon seulement « Retirer »),
 * droits OpenFGA (propriétaire uniquement), effacement des fichiers, audit, revalidation ; reventes de matériel
 * gérées de bout en bout ; données d'exemple hors du plan du site.
 */
// Revalidation du site activée pour ce fichier (comme en production), quel que soit l'environnement (CI sans .env)
const saved = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
beforeAll(() => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
});
beforeEach(async () => {
  await resetDb();
  revalidationRequests.length = 0;
});
afterAll(async () => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = saved.u;
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = saved.t;
  await rm('./storage-test', { recursive: true, force: true });
});

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const del = (ag: Ag, url: string) => ag.a.delete(url).set('X-CSRF-Token', ag.csrf);
const jpeg = () => sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 200, g: 190, b: 180 } } }).jpeg().toBuffer();
const photo = async (ag: Ag, url: string) => ag.a.post(url).set('X-CSRF-Token', ag.csrf).attach('photos', await jpeg(), 'p.jpg').expect(201);
const fileOf = (key: string) => path.resolve('./storage-test/public', key);

const immo = {
  transaction: 'rent',
  category: 'medical_floor',
  title: 'Plateau médical de 120 m² idéal cabinet dentaire',
  description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
  city: 'Casablanca',
  price: 18000,
  priceUnit: 'month',
  surfaceM2: 120,
  details: {},
};
const sale = {
  transaction: 'full_sale',
  category: 'general',
  title: 'Cabinet d’omnipratique à céder, patientèle fidèle',
  description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.',
  city: 'Rabat',
  price: 1_200_000,
  details: { revenueRange: '1m_2m', chairs: 2, yearsActive: 18, priceVisible: false },
};

async function publishedImmo(owner: Ag, mod: Ag) {
  const c = await owner.post('/api/immo/my-listings', immo);
  expect(c.status).toBe(201);
  await photo(owner, `/api/immo/my-listings/${c.body.id}/photos`);
  await owner.post(`/api/immo/my-listings/${c.body.id}/submit`).expect(200);
  await mod.post(`/api/admin/moderation/listings/${c.body.id}/decision`, { decision: 'approve' }).expect(200);
  await flushOutbox();
  return c.body as { id: string; slug: string };
}

describe('suppression définitive d’une annonce par l’annonceur', () => {
  it('supprime une annonce sans lien : fichiers effacés, droits retirés, audit, revalidation, disparition du site', async () => {
    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await publishedImmo(owner, mod);
    const [ph] = await db.select().from(listingPhotos).where(eq(listingPhotos.listingId, l.id));
    expect(existsSync(fileOf(`${ph!.storageKey}-lg.webp`))).toBe(true);

    // L'espace annonce d'avance ce qui est possible
    const mine = await owner.get('/api/immo/my-listings');
    expect(mine.body.items[0]).toMatchObject({ id: l.id, deletable: true, blockers: [] });

    revalidationRequests.length = 0;
    expect((await del(owner, `/api/immo/my-listings/${l.id}`)).status).toBe(204);
    expect(await db.select().from(listings).where(eq(listings.id, l.id))).toHaveLength(0);
    expect(existsSync(fileOf(`${ph!.storageKey}-lg.webp`))).toBe(false);
    expect(existsSync(fileOf(`${ph!.storageKey}-sm.webp`))).toBe(false);
    expect(revalidationRequests.flat()).toEqual(expect.arrayContaining(['immo-listings', `immo-listing-${l.slug}`, 'sitemap']));
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'listing.deleted'), eq(auditLogs.targetId, l.id)));
    expect(log?.meta).toMatchObject({ rubric: 'immo', photos: 1 });
    expect((await owner.a.get(`/api/immo/listings/${l.slug}`)).status).toBe(404);
    expect((await owner.get('/api/immo/my-listings')).body.items).toHaveLength(0);
    // Le droit OpenFGA a été retiré avec l'annonce
    await flushOutbox();
    expect((await del(owner, `/api/immo/my-listings/${l.id}`)).status).toBe(404);
  });

  it('refuse la suppression si l’annonce a reçu une demande de dossier : 409 et message clair ; le retrait reste possible', async () => {
    const seller = await registeredAgent({ email: 'cedant@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const c = await seller.post('/api/transfer/my-listings', sale);
    await photo(seller, `/api/transfer/my-listings/${c.body.id}/photos`);
    await seller.post(`/api/transfer/my-listings/${c.body.id}/submit`).expect(200);
    await mod.post(`/api/admin/moderation/listings/${c.body.id}/decision`, { decision: 'approve' }).expect(200);
    const buyer = await registeredAgent({ email: 'repreneur@example.ma', accountType: 'buyer', organizationName: undefined });
    await buyer.post(`/api/transfer/listings/${c.body.id}/access`, { message: 'Chirurgien-dentiste, 8 ans d’expérience, projet d’installation à Rabat.', acceptNda: true, ndaVersion: NDA_VERSION }).expect(201);
    await flushOutbox();

    const mine = await seller.get('/api/transfer/my-listings');
    expect(mine.body.items[0]).toMatchObject({ deletable: false, blockers: ['access_requests'] });
    const refused = await del(seller, `/api/transfer/my-listings/${c.body.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('LISTING_LINKED');
    expect(refused.body.message).toMatch(/demandes d’accès au dossier.*retirer/);
    expect(await db.select().from(listings).where(eq(listings.id, c.body.id))).toHaveLength(1);
    expect((await seller.post(`/api/transfer/my-listings/${c.body.id}/archive`)).body.status).toBe('archived');
  });

  it('#56 : une commande de mise en avant non payée ne bloque pas (annulée, rappel tardif refusé) ; une commande payée bloque', async () => {
    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    const [bossUser] = await db.select().from(users).where(eq(users.email, 'boss@wisal.ma'));
    await setSetting(db, 'promotions.offers', [{ key: 'semaine', label: '7 jours', days: 7, priceMad: 250, priority: 6 }], bossUser!.id);
    void boss;

    // 1. Commande en attente (client parti chez la banque) + commande déjà abandonnée : supprimable
    const l = await publishedImmo(owner, mod);
    const buy = await owner.post(`/api/promotions/listings/${l.id}/buy`, { offerKey: 'semaine' });
    expect(buy.status).toBe(201);
    const [ownerUser] = await db.select().from(users).where(eq(users.email, 'proprio@example.ma'));
    await db.insert(promotionOrders).values({ listingId: l.id, userId: ownerUser!.id, offerKey: 'semaine', label: '7 jours', days: 7, priority: 6, priceCents: 25000, status: 'cancelled' });
    expect((await owner.get('/api/immo/my-listings')).body.items[0]).toMatchObject({ id: l.id, deletable: true, blockers: [] });
    expect((await del(owner, `/api/immo/my-listings/${l.id}`)).status).toBe(204);
    const [pay] = await db.select().from(payments).where(eq(payments.reference, buy.body.reference));
    expect(pay).toMatchObject({ status: 'cancelled' });
    expect(await db.select().from(promotionOrders).where(eq(promotionOrders.listingId, l.id))).toHaveLength(0);
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'listing.deleted'), eq(auditLogs.targetId, l.id)));
    expect(log?.meta).toMatchObject({ cancelledOrders: 1 });
    // La banque valide après coup : rien n'est capturé (pré-autorisation libérée), aucune mise en avant créée
    const cb = await request(app).post('/api/payments/cmi/callback').type('form').send(signedApproved(buy.body.reference, '250.00'));
    expect(cb.text).toBe('FAILURE');
    expect((await db.select().from(payments).where(eq(payments.reference, buy.body.reference)))[0]?.status).toBe('cancelled');
    expect(await db.select().from(listingPromotions)).toHaveLength(0);

    // 2. Commande payée : la suppression est refusée (commande et paiement réels), la commande reste intacte
    const l2 = await publishedImmo(owner, mod);
    const buy2 = await owner.post(`/api/promotions/listings/${l2.id}/buy`, { offerKey: 'semaine' });
    const cb2 = await request(app).post('/api/payments/cmi/callback').type('form').send(signedApproved(buy2.body.reference, '250.00'));
    expect(cb2.text).toBe('ACTION=POSTAUTH');
    const r = await del(owner, `/api/immo/my-listings/${l2.id}`);
    expect(r.status).toBe(409);
    expect(r.body.details).toEqual({ blockers: ['orders', 'payments'] });
    expect((await db.select().from(promotionOrders).where(eq(promotionOrders.listingId, l2.id)))[0]?.status).toBe('paid');
  });

  it('les contacts « Contacter » (leads) ne bloquent pas la suppression ; le lead reste dans le CRM', async () => {
    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await publishedImmo(owner, mod);
    const dr = await registeredAgent({ email: 'dr.contact@example.ma' });
    expect((await dr.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, est-il possible de visiter samedi ?' })).status).toBe(201);
    expect((await owner.get('/api/immo/my-listings')).body.items[0]).toMatchObject({ deletable: true, blockers: [] });
    expect((await del(owner, `/api/immo/my-listings/${l.id}`)).status).toBe(204);
    expect((await db.select().from(leads)).length).toBe(1);
  });

  it('refuse la suppression d’une offre avec candidature, et d’une annonce avec commande de mise en avant payée', async () => {
    const dr = await registeredAgent({ email: 'dr.hind@example.ma' });
    const job = await dr.post('/api/career/my-jobs', {
      transaction: 'cdi',
      category: 'dental_assistant',
      title: 'Assistante dentaire confirmée (H/F)',
      description: 'Cabinet moderne au centre de Casablanca cherche une assistante dentaire confirmée pour un poste à temps plein, stérilisation et accueil.',
      city: 'Casablanca',
      details: { experienceLevel: 'experienced', schedule: 'full_time' },
    });
    expect(job.status).toBe(201);
    const cand = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined });
    const [candUser] = await db.select().from(users).where(eq(users.email, 'salma@example.ma'));
    await db.insert(jobApplications).values({ listingId: job.body.id, candidateId: candUser!.id, cvDocumentId: randomUUID() });
    await flushOutbox();
    const jobs = await dr.get('/api/career/my-jobs');
    expect(jobs.body.items[0]).toMatchObject({ canDelete: true, deletable: false, blockers: ['applications'] });
    const r1 = await del(dr, `/api/career/my-jobs/${job.body.id}`);
    expect(r1.status).toBe(409);
    expect(r1.body.message).toMatch(/candidatures/);
    void cand;

    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const l = await owner.post('/api/immo/my-listings', immo);
    const [ownerUser] = await db.select().from(users).where(eq(users.email, 'proprio@example.ma'));
    await db.insert(promotionOrders).values({ listingId: l.body.id, userId: ownerUser!.id, offerKey: 'week', label: 'Semaine', days: 7, priority: 5, priceCents: 9900, status: 'paid' });
    await flushOutbox();
    const r2 = await del(owner, `/api/immo/my-listings/${l.body.id}`);
    expect(r2.status).toBe(409);
    expect(r2.body.details).toEqual({ blockers: ['orders'] });
  });

  it('refuse la suppression à un non-propriétaire : autre utilisateur, admin de l’agence, modérateur Wisal', async () => {
    const agency = await registeredAgent({ email: 'agence@example.ma', accountType: 'agency', organizationName: 'Agence Atlas' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await publishedImmo(agency, mod);
    const intruder = await registeredAgent({ email: 'intrus@example.ma' });
    await flushOutbox();
    expect((await del(intruder, `/api/immo/my-listings/${l.id}`)).status).toBe(403);
    // Le modérateur peut modifier (can_edit) mais pas supprimer définitivement (can_delete : propriétaire uniquement)
    expect((await del(mod, `/api/immo/my-listings/${l.id}`)).status).toBe(403);
    // Mauvaise rubrique : introuvable
    expect((await del(agency, `/api/transfer/my-listings/${l.id}`)).status).toBe(404);
    expect(await db.select().from(listings).where(eq(listings.id, l.id))).toHaveLength(1);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'listing.deleted'))).toHaveLength(0);
  });

  it('republier une annonce retirée la renvoie en vérification', async () => {
    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await publishedImmo(owner, mod);
    expect((await owner.post(`/api/immo/my-listings/${l.id}/republish`)).body.code).toBe('INVALID_STATUS');
    await owner.post(`/api/immo/my-listings/${l.id}/archive`).expect(200);
    const r = await owner.post(`/api/immo/my-listings/${l.id}/republish`);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('pending_review');
  });
});

describe('demandes d’accès au dossier (écran du cédant)', () => {
  it('liste les demandes pré-qualifiées de toutes ses cessions ; notification vers l’écran ; décision', async () => {
    const seller = await registeredAgent({ email: 'cedant@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const c = await seller.post('/api/transfer/my-listings', sale);
    await photo(seller, `/api/transfer/my-listings/${c.body.id}/photos`);
    await seller.post(`/api/transfer/my-listings/${c.body.id}/submit`).expect(200);
    await mod.post(`/api/admin/moderation/listings/${c.body.id}/decision`, { decision: 'approve' }).expect(200);
    const buyer = await registeredAgent({ email: 'repreneur@example.ma', accountType: 'buyer', organizationName: undefined, firstName: 'Omar' });
    const r = await buyer.post(`/api/transfer/listings/${c.body.id}/access`, { message: 'Chirurgien-dentiste, 8 ans d’expérience, projet d’installation à Rabat.', acceptNda: true, ndaVersion: NDA_VERSION, shareConsentVersion: (await buyer.get('/api/transfer/share-consent')).body.version });
    await flushOutbox();
    // Pas encore pré-qualifiée : invisible pour le cédant
    expect((await seller.get('/api/transfer/my-access-requests')).body.items).toHaveLength(0);
    await sales.post(`/api/admin/transfer/access-requests/${r.body.id}`, { decision: 'prequalify' }).expect(200);
    const list = await seller.get('/api/transfer/my-access-requests');
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ id: r.body.id, listingId: c.body.id, listingSlug: c.body.slug, status: 'prequalified', buyer: { firstName: 'Omar' } });
    const notifs = await seller.get('/api/notifications');
    expect(notifs.body.items.find((n: { type: string }) => n.type === 'transfer.access_request').link).toBe(`/espace/cessions/demandes?annonce=${c.body.id}`);
    // Un autre utilisateur ne voit rien
    expect((await buyer.get('/api/transfer/my-access-requests')).body.items).toHaveLength(0);
    await seller.post(`/api/transfer/my-listings/${c.body.id}/access-requests/${r.body.id}`, { decision: 'approve' }).expect(200);
    expect((await seller.get('/api/transfer/my-access-requests')).body.items[0].status).toBe('approved');
  });
});

describe('reventes de matériel (espace praticien)', () => {
  const body = async () => ({
    categoryId: (await db.select().from(equipCategories).where(eq(equipCategories.slug, 'sterilisation-autoclaves')))[0]!.id,
    name: 'Autoclave classe B 18 L',
    description: 'Autoclave entretenu chaque année, carnet de maintenance disponible, cause changement de cabinet.',
    condition: 'used',
    basePrice: 22_000,
    yearOfPurchase: 2021,
  });

  it('modifier, retirer, republier, supprimer (photos effacées) ; un tiers ne peut rien faire', async () => {
    const dr = await registeredAgent();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const c = await dr.post('/api/equip/my-resales', await body());
    expect(c.status).toBe(201);
    const id = c.body.id as string;
    await photo(dr, `/api/equip/my-resales/${id}/photos`);
    await photo(dr, `/api/equip/my-resales/${id}/photos`);
    await dr.post(`/api/equip/my-resales/${id}/submit`).expect(200);
    await mod.post(`/api/admin/equip/resales/${id}/verify`, { decision: 'reject', reason: 'Photo de la plaque signalétique manquante.' }).expect(200);
    await flushOutbox();

    const list = await dr.get('/api/equip/my-resales');
    expect(list.body.items[0]).toMatchObject({ id, status: 'rejected', rejectionReason: 'Photo de la plaque signalétique manquante.', deletable: true, photosCount: 2 });
    const detail = await dr.get(`/api/equip/my-resales/${id}`);
    expect(detail.body).toMatchObject({ name: 'Autoclave classe B 18 L', yearOfPurchase: 2021 });
    expect(detail.body.photos).toHaveLength(2);

    const up = await dr.a.patch(`/api/equip/my-resales/${id}`).set('X-CSRF-Token', dr.csrf).send({ basePrice: 20_000, yearOfPurchase: 2022 });
    expect(up.status).toBe(200);
    await dr.post(`/api/equip/my-resales/${id}/submit`).expect(200);
    await mod.post(`/api/admin/equip/resales/${id}/verify`, { decision: 'approve' }).expect(200);
    const [p] = await db.select().from(products).where(eq(products.id, id));
    expect(p).toMatchObject({ status: 'published', basePrice: 20_000, verifiedByWisal: true });

    // Modifier une revente en ligne la renvoie en vérification (badge retiré tant que non revue)
    await dr.a.patch(`/api/equip/my-resales/${id}`).set('X-CSRF-Token', dr.csrf).send({ basePrice: 19_000 }).expect(200);
    expect((await db.select().from(products).where(eq(products.id, id)))[0]).toMatchObject({ status: 'pending_review', verifiedByWisal: false });

    const other = await registeredAgent({ email: 'autre@example.ma' });
    await flushOutbox();
    expect((await other.post(`/api/equip/my-resales/${id}/archive`)).status).toBe(403);
    expect((await del(other, `/api/equip/my-resales/${id}`)).status).toBe(403);
    expect((await del(mod, `/api/equip/my-resales/${id}`)).status).toBe(403);

    expect((await dr.post(`/api/equip/my-resales/${id}/archive`)).body.status).toBe('archived');
    expect((await dr.a.patch(`/api/equip/my-resales/${id}`).set('X-CSRF-Token', dr.csrf).send({ basePrice: 1000 })).body.code).toBe('ARCHIVED');
    expect((await dr.post(`/api/equip/my-resales/${id}/republish`)).body.status).toBe('pending_review');

    const keys = detail.body.photos.map((x: { large: string }) => x.large.split('/media/')[1]);
    expect(keys.every((k: string) => existsSync(fileOf(k)))).toBe(true);
    revalidationRequests.length = 0;
    expect((await del(dr, `/api/equip/my-resales/${id}`)).status).toBe(204);
    expect(await db.select().from(products).where(eq(products.id, id))).toHaveLength(0);
    expect(keys.some((k: string) => existsSync(fileOf(k)))).toBe(false);
    expect(revalidationRequests.flat()).toEqual(expect.arrayContaining(['equip-products', 'sitemap']));
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'equip.resale_deleted'))).toHaveLength(1);
  });
});

describe('formations : suppression par l’organisme propriétaire', () => {
  const course = {
    title: 'Chirurgie guidée en implantologie',
    summary: 'Planifier et poser des implants avec un guide chirurgical, du scanner à la pose.',
    description: 'Une journée pratique pour maîtriser la chirurgie guidée : planification numérique, conception du guide, protocole opératoire et cas cliniques.',
    objectives: ['Planifier un cas simple'],
    theme: 'implantologie',
    audiences: ['dentist'],
    format: 'in_person',
    durationHours: 7,
    trainers: 'Dr Salma Idrissi',
  };

  it('supprimable sans inscription ; refusée avec une inscription ou par un tiers', async () => {
    const org = await registeredAgent({ email: 'contact@implanto.ma', accountType: 'training_org', organizationName: 'Implanto Academy' });
    await flushOutbox();
    const orgId = (await org.get('/api/academy/manage/organizations')).body.items[0].id as string;
    const a = await org.post('/api/academy/manage/courses', { ...course, organizationId: orgId });
    const b = await org.post('/api/academy/manage/courses', { ...course, title: 'Parodontologie au quotidien', organizationId: orgId });
    const intruder = await registeredAgent({ email: 'intrus@example.ma' });
    await flushOutbox();
    const [u] = await db.select().from(users).where(eq(users.email, 'intrus@example.ma'));
    await db.insert(academyRegistrations).values({ courseId: b.body.id, userId: u!.id, status: 'confirmed' });

    const mine = await org.get('/api/academy/manage/courses');
    const byId = Object.fromEntries(mine.body.items.map((c: { id: string }) => [c.id, c]));
    expect(byId[a.body.id]).toMatchObject({ deletable: true });
    expect(byId[b.body.id]).toMatchObject({ deletable: false, blockers: ['registrations'] });

    expect((await del(intruder, `/api/academy/manage/courses/${a.body.id}`)).status).toBe(403);
    const refused = await del(org, `/api/academy/manage/courses/${b.body.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/inscriptions/);
    expect((await del(org, `/api/academy/manage/courses/${a.body.id}`)).status).toBe(204);
    expect((await org.get('/api/academy/manage/courses')).body.items).toHaveLength(1);
  });
});

describe('données d’exemple : jamais dans le plan du site', () => {
  it('exclut les annonces et reventes d’exemple du plan du site et des pages villes', async () => {
    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const real = await publishedImmo(owner, mod);
    const example = await publishedImmo(owner, mod);
    await db.update(listings).set({ isExample: true }).where(eq(listings.id, example.id));

    const immoMap = (await owner.a.get('/api/seo/sitemap/immo').expect(200)).body.items.map((i: { path: string }) => i.path);
    expect(immoMap).toContain(`/immo/annonce/${real.slug}`);
    expect(immoMap).not.toContain(`/immo/annonce/${example.slug}`);
    const cities = (await owner.a.get('/api/seo/cities?rubric=immo').expect(200)).body.items;
    expect(cities[0]).toMatchObject({ city: 'Casablanca', count: 1 });
  });
});
