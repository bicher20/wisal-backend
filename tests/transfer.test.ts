import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, auditLogs, documentAccessLogs, leads } from '../src/db/schema.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { agent as agentFresh, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

const jpeg = () => sharp({ create: { width: 1000, height: 700, channels: 3, background: { r: 210, g: 200, b: 190 } } }).jpeg().toBuffer();
// PDF minimal valide (détecté par son en-tête %PDF)
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

const sale = (over: Record<string, unknown> = {}) => ({
  transaction: 'full_sale',
  category: 'general',
  title: 'Cabinet d’omnipratique à céder, patientèle fidèle',
  description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.',
  city: 'Rabat',
  district: 'Agdal',
  price: 1_200_000,
  details: { revenueRange: '1m_2m', chairs: 2, staffCount: 2, yearsActive: 18, premises: 'lease', reason: 'retirement', priceVisible: false },
  ...over,
});

async function setup() {
  const seller = await registeredAgent({ email: 'cedant@example.ma' });
  const mod = await staffAgent('nadia@wisal.ma', 'moderator');
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const created = await seller.post('/api/transfer/my-listings', sale());
  expect(created.status).toBe(201);
  await seller.a.post(`/api/transfer/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', seller.csrf).attach('photos', await jpeg(), 'c.jpg').expect(201);
  await seller.post(`/api/transfer/my-listings/${created.body.id}/submit`).expect(200);
  await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'approve' }).expect(200);
  const buyer = await registeredAgent({ email: 'repreneur@example.ma', accountType: 'buyer', organizationName: undefined });
  return { seller, mod, sales, buyer, listing: created.body as { id: string; slug: string } };
}

describe('annonce de cession', () => {
  it('est anonyme : ni nom de cabinet, ni prix masqué, ni position', async () => {
    const { buyer, listing } = await setup();
    const res = await buyer.a.get(`/api/transfer/listings/${listing.slug}`);
    expect(res.body.publisher).toBeNull();
    expect(res.body.price).toBeNull();
    expect(res.body.lat).toBeNull();
    const list = await buyer.a.get('/api/transfer/listings?city=Rabat');
    expect(list.body.items[0].publisher).toBeNull();
  });

  it('le cédant retire son annonce : elle disparaît du site ; un tiers ne peut pas la retirer', async () => {
    const { seller, buyer, listing } = await setup();
    expect((await buyer.post(`/api/transfer/my-listings/${listing.id}/archive`)).status).toBe(403);
    const res = await seller.post(`/api/transfer/my-listings/${listing.id}/archive`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('archived');
    expect((await buyer.a.get(`/api/transfer/listings/${listing.slug}`)).status).toBe(404);
    expect((await buyer.a.get('/api/transfer/listings?city=Rabat')).body.items).toHaveLength(0);
  });

  it('un praticien publie une cession, un repreneur une recherche', async () => {
    const buyer = await registeredAgent({ email: 'r@example.ma', accountType: 'buyer', organizationName: undefined });
    expect((await buyer.post('/api/transfer/my-listings', sale())).body.code).toBe('INVALID_TRANSACTION');
    expect((await buyer.post('/api/transfer/my-listings', sale({ transaction: 'wanted', details: { budgetMax: 1_500_000 } }))).status).toBe(201);
    const owner = await registeredAgent({ email: 'o@example.ma', accountType: 'owner', organizationName: undefined });
    expect((await owner.post('/api/transfer/my-listings', sale())).status).toBe(403);
  });
});

describe('accès au dossier', () => {
  it('NDA → pré-qualification Wisal → validation cédant → data room, tout est tracé', async () => {
    const { seller, sales, buyer, listing } = await setup();

    // Data room fermée avant validation
    expect((await buyer.get(`/api/transfer/listings/${listing.id}/documents`)).status).toBe(403);

    const noNda = await buyer.post(`/api/transfer/listings/${listing.id}/access`, { message: 'Chirurgien-dentiste, 8 ans d’expérience, projet d’installation à Rabat.', ndaVersion: NDA_VERSION });
    expect(noNda.status).toBe(400);
    const oldNda = await buyer.post(`/api/transfer/listings/${listing.id}/access`, { message: 'Chirurgien-dentiste, 8 ans d’expérience, projet d’installation.', acceptNda: true, ndaVersion: '2020-01' });
    expect(oldNda.body.code).toBe('NDA_OUTDATED');
    const req = await buyer.a.post(`/api/transfer/listings/${listing.id}/access`).set('X-CSRF-Token', buyer.csrf).set('User-Agent', 'Navigateur test').send({ message: 'Chirurgien-dentiste, 8 ans d’expérience, projet d’installation à Rabat.', acceptNda: true, ndaVersion: NDA_VERSION });
    expect(req.status).toBe(201);
    const [stored] = await db.select().from(accessRequests);
    expect(stored?.ndaVersion).toBe(NDA_VERSION);
    expect(stored?.ndaUserAgent).toBe('Navigateur test');
    const [lead] = await db.select().from(leads);
    expect(lead?.type).toBe('demande_dossier');
    expect((await buyer.post(`/api/transfer/listings/${listing.id}/access`, { message: 'Deuxième demande pour le même dossier.', acceptNda: true, ndaVersion: NDA_VERSION })).body.code).toBe('ALREADY_REQUESTED');

    // Le cédant ne voit pas encore la demande (non pré-qualifiée) et ne peut pas l'approuver
    expect((await seller.get(`/api/transfer/my-listings/${listing.id}/access-requests`)).body.items).toHaveLength(0);
    expect((await seller.post(`/api/transfer/my-listings/${listing.id}/access-requests/${req.body.id}`, { decision: 'approve' })).body.code).toBe('NOT_PREQUALIFIED');

    const queue = await sales.get('/api/admin/transfer/access-requests');
    expect(queue.body.items).toHaveLength(1);
    await sales.post(`/api/admin/transfer/access-requests/${req.body.id}`, { decision: 'prequalify' }).expect(200);
    expect((await seller.get(`/api/transfer/my-listings/${listing.id}/access-requests`)).body.items).toHaveLength(1);
    await seller.post(`/api/transfer/my-listings/${listing.id}/access-requests/${req.body.id}`, { decision: 'approve' }).expect(200);
    await flushOutbox();

    // Le cédant dépose un document, le repreneur le télécharge par lien signé
    const up = await seller.a.post(`/api/transfer/my-listings/${listing.id}/documents`).set('X-CSRF-Token', seller.csrf).attach('file', pdf, '../../Bilan 2025.pdf');
    expect(up.status).toBe(201);
    expect(up.body.filename).toBe('Bilan 2025.pdf');

    const docs = await buyer.get(`/api/transfer/listings/${listing.id}/documents`);
    expect(docs.body.role).toBe('viewer');
    expect(docs.body).not.toHaveProperty('accessLog');
    const link = await buyer.get(`/api/transfer/documents/${docs.body.items[0].id}/link`);
    expect(link.body.url).toMatch(/^\/api\/files\//);
    const file = await buyer.get(link.body.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('attachment');
    expect(file.headers['x-content-type-options']).toBe('nosniff');

    // Le lien ne marche pas pour quelqu'un d'autre
    const intruder = await registeredAgent({ email: 'x@example.ma' });
    expect((await intruder.get(link.body.url)).status).toBe(403);
    expect((await intruder.get(`/api/transfer/documents/${docs.body.items[0].id}/link`)).status).toBe(403);

    // Journal des consultations visible par le cédant
    const logs = await db.select().from(documentAccessLogs);
    expect(logs).toHaveLength(1);
    expect((await seller.get(`/api/transfer/listings/${listing.id}/documents`)).body.accessLog).toHaveLength(1);
    const ndaAudit = await db.select().from(auditLogs).where(eq(auditLogs.action, 'transfer.nda_accepted'));
    expect(ndaAudit).toHaveLength(1);
  });

  it('refuse les fichiers non autorisés dans la data room', async () => {
    const { seller, listing } = await setup();
    const res = await seller.a.post(`/api/transfer/my-listings/${listing.id}/documents`).set('X-CSRF-Token', seller.csrf).attach('file', Buffer.from('<html><script>alert(1)</script></html>'), 'bilan.pdf');
    expect(res.body.code).toBe('UNSUPPORTED_FILE');
  });
});

describe('outils', () => {
  it('estimation indicative avec coefficients réglables', async () => {
    const ag = await registeredAgent();
    const est = await ag.post('/api/transfer/valuation', { annualRevenue: 1_500_000, chairs: 2, yearsActive: 15, equipmentValue: 300_000 });
    // bonus = 1 + min(15*0.01, 0.1) + 1*0.03 = 1.13 → 0.4*1.5M*1.13 = 678 000 ; 0.7 → 1 186 500 ≈ 1 190 000
    expect(est.body.goodwill).toEqual({ low: 680_000, high: 1_190_000 });
    expect(est.body.total).toEqual({ low: 980_000, high: 1_490_000 });
    expect(est.body.disclaimer).toMatch(/indicative/);
  });

  it('« Financer cette reprise » crée un lead Finance prérempli', async () => {
    const { buyer, listing } = await setup();
    const res = await buyer.post(`/api/transfer/listings/${listing.id}/finance`, { personalContribution: 300_000, partnerConsent: true });
    expect(res.status).toBe(201);
    const [lead] = await db.select().from(leads).where(eq(leads.rubric, 'finance'));
    expect(lead?.type).toBe('financement_reprise');
    // Prix masqué : l'équipe le garde, le demandeur ne le relit jamais (prix affiché : tests/cession-prix-masque.test.ts)
    expect(lead?.data).toMatchObject({ askingPrice: 1_200_000, askingPriceVisible: false });
    const mine = await buyer.get(`/api/leads/mine/${lead!.id}`);
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.body)).not.toMatch(/askingPrice|1200000/);
  });

  it('formules de rémunération et NDA publics', async () => {
    const ag = await registeredAgent();
    const pricing = await ag.a.get('/api/transfer/pricing');
    expect(pricing.body.active.key).toBe('mixed');
    expect(pricing.body.formulas).toHaveLength(3);
    const nda = await ag.a.get('/api/transfer/nda');
    expect(nda.body.version).toBe(NDA_VERSION);
    expect(nda.body.text).toContain('ENGAGEMENT DE CONFIDENTIALITÉ');
  });
});

describe('modification partielle', () => {
  it('ne réinitialise pas les champs absents (prix visible conservé)', async () => {
    const seller = await registeredAgent({ email: 'c2@example.ma' });
    const created = await seller.post('/api/transfer/my-listings', sale({ details: { priceVisible: true, chairs: 3 } }));
    await seller.a.patch(`/api/transfer/my-listings/${created.body.id}`).set('X-CSRF-Token', seller.csrf).send({ details: { staffCount: 4 } }).expect(200);
    const { listings } = await import('../src/db/schema.js');
    const [row] = await db.select().from(listings).where(eq(listings.id, created.body.id));
    expect(row?.details).toMatchObject({ priceVisible: true, chairs: 3, staffCount: 4 });
  });
});

describe('cession : chiffres clés, filtres, mes demandes, cédant invité', () => {
  it('la carte montre les chiffres clés ; filtres tranche de CA, fauteuils, prix max (prix masqué exclu)', async () => {
    const { buyer, listing } = await setup();
    const list = await buyer.a.get('/api/transfer/listings');
    expect(list.body.items[0].keyFigures).toEqual({ revenueRange: '1m_2m', chairs: 2, yearsActive: 18 });
    const n = async (qs: string) => (await buyer.a.get(`/api/transfer/listings?${qs}`)).body.items.length;
    expect(await n('revenueRange=1m_2m')).toBe(1);
    expect(await n('revenueRange=gt_4m')).toBe(0);
    expect(await n('minChairs=2')).toBe(1);
    expect(await n('minChairs=3')).toBe(0);
    // Prix masqué : le filtre ne doit pas le révéler
    expect(await n('maxPrice=2000000')).toBe(0);
    expect((await buyer.a.get('/api/transfer/listings?revenueRange=nope')).status).toBe(400);
    expect(listing.slug).toBeTruthy();
  });

  it('le repreneur retrouve ses demandes d’accès au dossier', async () => {
    const { buyer, listing } = await setup();
    await buyer.post(`/api/transfer/listings/${listing.id}/access`, { message: 'Je suis praticien installé à Rabat, je cherche à reprendre un cabinet.', acceptNda: true, ndaVersion: NDA_VERSION }).expect(201);
    const res = await buyer.a.get('/api/transfer/my-requests');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([expect.objectContaining({ listingId: listing.id, listingSlug: listing.slug, status: 'requested', ndaVersion: NDA_VERSION })]);
    expect((await (await agentFresh()).get('/api/transfer/my-requests')).status).toBe(401);
  });

  it('cédant sans compte : demande cession_cabinet ; autres types refusés aux invités', async () => {
    const ag = await agentFresh();
    const guest = { rubric: 'transfer', type: 'cession_cabinet', city: 'Fès', message: 'Je souhaite céder mon cabinet.', name: 'Dr Amine', email: 'amine@example.ma', phone: '0661223344' };
    expect((await ag.post('/api/leads', { ...guest, type: 'demande_financement', rubric: 'finance' })).status).toBe(400);
    expect((await ag.post('/api/leads', { ...guest, website: 'x' })).status).toBe(202);
    const ok = await ag.post('/api/leads', guest);
    expect(ok.status).toBe(201);
    const rows = await db.select().from(leads).where(eq(leads.type, 'cession_cabinet'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rubric: 'transfer', guestEmail: 'amine@example.ma', requesterId: null });
  });
});

describe('modération : recherche', () => {
  it('filtre les annonces par texte (titre, ville) et par identifiant', async () => {
    const { mod, listing } = await setup();
    const n = async (q: string) => (await mod.get(`/api/admin/moderation/listings?status=published&q=${encodeURIComponent(q)}`)).body.items.length;
    expect(await n('omnipratique')).toBe(1);
    expect(await n('rabat')).toBe(1);
    expect(await n('introuvable')).toBe(0);
    expect(await n(listing.id)).toBe(1);
  });
});
