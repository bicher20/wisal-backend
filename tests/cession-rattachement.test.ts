import { and, desc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, auditLogs, documents, leads, leadStages, listings, memberships, notifications, staffNotifications, users } from '../src/db/schema.js';
import { enqueueTuples, orgRef, userRef } from '../src/modules/authz/authz.service.js';
import { repairDepartedMembers } from '../src/modules/organizations/organizations.members.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Cession publiée par un membre d'une structure : au nom de qui, et que devient-elle à son départ (R3, décision du 23/12/2026). */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const D = 86_400_000;
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const send = (ag: Ag, method: 'patch' | 'delete', url: string, body?: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body ?? {});
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const sale = { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.', city: 'Rabat', price: 1_200_000, details: { chairs: 2 } };
const URL = '/api/transfer/my-listings';

/** Karim administre le cabinet d'Amal ; `own` : il a aussi le sien. */
async function equipe(own = false) {
  const amal = await registeredAgent();
  const karim = await registeredAgent({ email: 'karim@example.ma', firstName: 'Karim', organizationName: 'Cabinet de Karim' });
  const [amalId, karimId] = [await userId('dr.amal@example.ma'), await userId('karim@example.ma')];
  const ownId = (await karim.get('/api/auth/me')).body.organizations[0].id as string;
  if (!own) await db.delete(memberships).where(eq(memberships.userId, karimId));
  const orgId = (await amal.get('/api/auth/me')).body.organizations[0].id as string;
  await amal.post(`/api/account/organizations/${orgId}/members`, { email: 'karim@example.ma', role: 'admin' }).expect(201);
  await flushOutbox();
  const row = async (id: string) => (await db.select().from(listings).where(eq(listings.id, id)))[0]!;
  return { amal, karim, amalId, karimId, orgId, ownId, row };
}

/** Cession en ligne rattachée d'office au cabinet (ancien comportement), avec un document et un repreneur accepté. */
async function rattachee(own = false) {
  const c = await equipe(own);
  const id = (await c.karim.post(URL, { ...sale, organizationId: null })).body.id as string;
  await db.update(listings).set({ organizationId: c.orgId, status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + D) }).where(eq(listings.id, id));
  await c.karim.a.post(`${URL}/${id}/documents`).set('X-CSRF-Token', c.karim.csrf).attach('file', pdf, 'Bilan.pdf').expect(201);
  const buyer = await registeredAgent({ email: 'repreneur@example.ma', accountType: 'buyer', organizationName: undefined });
  const buyerId = await userId('repreneur@example.ma');
  const [stage] = await db.select().from(leadStages).where(eq(leadStages.key, 'new'));
  const [lead] = await db.insert(leads).values({ reference: 'T-1', rubric: 'transfer', type: 'demande_dossier', requesterId: buyerId, stageId: stage!.id, slaDueAt: new Date(), data: {}, source: {} }).returning();
  await db.insert(accessRequests).values({ listingId: id, buyerId, message: 'm', ndaVersion: '1', ndaAcceptedAt: new Date(), leadId: lead!.id, status: 'approved', decidedById: c.karimId, decidedAt: new Date() });
  await enqueueTuples(db, { writes: [{ user: orgRef(c.orgId), relation: 'organization', object: `listing:${id}` }, { user: userRef(buyerId), relation: 'viewer', object: `data_room:${id}` }] });
  await flushOutbox();
  const dossier = async () => Promise.all([c.amal, c.karim, buyer].map(async (a) => (await a.get(`/api/transfer/listings/${id}/documents`)).status));
  const partir = async () => {
    await send(c.amal, 'delete', `/api/account/organizations/${c.orgId}/members/${c.karimId}`).expect(204);
  };
  const mod = await staffAgent('nadia@wisal.ma', 'moderator');
  const trancher = (to: string) => mod.post(`/api/admin/content/listings/${id}/attribution`, { to });
  return { ...c, id, buyer, dossier, partir, mod, trancher };
}

describe('publication : au nom de qui', () => {
  it('administrateur sans structure à lui : choix exigé, avec un code clair ; son nom ou la structure acceptés', async () => {
    const c = await equipe();
    const r = await c.karim.post(URL, sale);
    expect([r.status, r.body.code]).toEqual([400, 'ORGANIZATION_CHOICE_REQUIRED']);
    expect(r.body.details).toEqual({ organizations: [{ id: c.orgId, name: 'Cabinet Dentaire Amal' }] });
    expect(await db.select().from(listings)).toEqual([]);
    const mine = await c.karim.post(URL, { ...sale, organizationId: null });
    const theirs = await c.karim.post(URL, { ...sale, organizationId: c.orgId });
    expect([mine.status, theirs.status]).toEqual([201, 201]);
    expect([(await c.row(mine.body.id)).organizationId, (await c.row(theirs.body.id)).organizationId]).toEqual([null, c.orgId]);
    // Les autres annonces gardent leur règle : rattachées à l'unique structure administrée
    const immo = await c.karim.post('/api/immo/my-listings', { transaction: 'rent', category: 'medical_floor', title: 'Plateau médical à louer', description: 'Plateau traversant au 3e étage avec ascenseur, arrivées d’eau pour trois fauteuils.', city: 'Fès', surfaceM2: 90 });
    expect((await c.row(immo.body.id)).organizationId).toBe(c.orgId);
  });

  it('propriétaire d’une structure : jamais rattachée d’office, en son nom sans choix', async () => {
    const c = await equipe(true);
    const r = await c.karim.post(URL, sale);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await c.row(r.body.id)).organizationId).toBeNull();
  });
});

describe('départ sans choix explicite', () => {
  it('hors ligne, dossier fermé à tous, messages neutres, rien d’effacé ; seule l’équipe y accède encore', async () => {
    const c = await rattachee();
    expect(await c.dossier()).toEqual([200, 200, 200]);
    await c.partir();
    // Avant même le passage de la file des droits
    expect(await c.dossier()).toEqual([403, 403, 403]);
    await flushOutbox();
    expect(await c.dossier()).toEqual([403, 403, 403]);
    expect((await c.mod.get(`/api/transfer/listings/${c.id}/documents`)).status).toBe(200);
    expect((await c.row(c.id)).status).toBe('archived');
    expect(await db.select().from(documents)).toHaveLength(1);

    for (const ag of [c.karim, c.amal]) {
      expect((await ag.get(URL)).body.items).toEqual([]);
      expect((await send(ag, 'patch', `${URL}/${c.id}`, { title: 'Un autre titre pour voir' })).status).toBe(403);
      expect((await ag.post(`${URL}/${c.id}/republish`)).status).toBe(403);
      expect((await send(ag, 'delete', `${URL}/${c.id}`)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await c.karim.get('/api/transfer/my-access-requests')).body.items).toEqual([]);
    expect(JSON.stringify((await c.karim.get('/api/account/export')).body.listings)).not.toContain(c.id);

    const avis = await db.select().from(notifications).where(eq(notifications.type, 'organization.listing_on_hold'));
    expect(avis.map((n) => n.userId).sort()).toEqual([c.amalId, c.karimId].sort());
    for (const n of avis) expect(`${n.title} ${n.body} ${n.link ?? ''}`).not.toMatch(/omnipratique|cession|céder|Rabat/i);
    const [t] = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'moderation_queue')).orderBy(desc(staffNotifications.createdAt)).limit(1);
    expect(t!.payload).toMatchObject({ kind: 'listings_on_hold', organizationId: c.orgId, memberId: c.karimId, listings: [c.id] });
  });

  it('ni corbeille, ni remise en ligne, ni changement de structure avant la décision', async () => {
    const c = await rattachee();
    await c.partir();
    const admin = `/api/admin/content/listings/${c.id}`;
    for (const r of [await send(c.mod as Ag, 'delete', admin), await c.mod.post(`${admin}/status`, { action: 'publish' }), await send(c.mod as Ag, 'patch', admin, { organizationId: null, data: {} })]) expect([r.status, r.body.code]).toEqual([409, 'LISTING_ON_HOLD']);
  });

  it('attribuée à la structure : le responsable la retrouve, la personne partie n’y a plus aucun accès ; décision journalisée, une seule fois', async () => {
    const c = await rattachee();
    await c.partir();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await sales.post(`/api/admin/content/listings/${c.id}/attribution`, { to: 'organization' })).status).toBe(403);
    await c.trancher('organization').expect(200);
    await flushOutbox();
    expect(await c.row(c.id)).toMatchObject({ ownerId: c.amalId, organizationId: c.orgId, status: 'archived' });
    expect(await c.dossier()).toEqual([200, 403, 403]);
    expect((await c.row(c.id)).details).toEqual(expect.not.objectContaining({ decisionEnAttente: expect.anything() }));
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'listing.attributed'));
    expect(log).toMatchObject({ targetId: c.id, meta: { to: 'organization', organizationId: c.orgId, memberId: c.karimId } });
    expect((await c.trancher('person')).body.code).toBe('NOTHING_TO_ATTRIBUTE');
  });

  it('attribuée à la personne : elle seule la retrouve, la structure n’apprend rien', async () => {
    const c = await rattachee(true);
    await c.partir();
    await c.trancher('person').expect(200);
    await flushOutbox();
    expect(await c.row(c.id)).toMatchObject({ ownerId: c.karimId, organizationId: null, status: 'archived' });
    expect(await c.dossier()).toEqual([403, 200, 403]);
    const chezAmal = (await db.select().from(notifications).where(eq(notifications.userId, c.amalId))).map((n) => `${n.title} ${n.body}`).join(' ');
    expect(chezAmal).not.toMatch(/omnipratique|cession/i);
  });

  it('structure sans responsable actif : l’équipe ne peut pas la lui attribuer', async () => {
    const c = await rattachee();
    await c.partir();
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, c.amalId));
    expect((await c.trancher('organization')).body.code).toBe('NO_ACTIVE_MANAGER');
  });

  it('compte supprimé : le dossier en attente n’est pas effacé', async () => {
    const c = await rattachee();
    await send(c.karim, 'delete', '/api/account', { password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);
    expect(await db.select().from(documents)).toHaveLength(1);
    await c.trancher('organization').expect(200);
    expect((await c.row(c.id)).ownerId).toBe(c.amalId);
  });

  it('structure choisie à la publication : elle passe au responsable, comme avant', async () => {
    const c = await equipe();
    const id = (await c.karim.post(URL, { ...sale, organizationId: c.orgId })).body.id as string;
    await send(c.amal, 'delete', `/api/account/organizations/${c.orgId}/members/${c.karimId}`).expect(204);
    expect(await c.row(id)).toMatchObject({ ownerId: c.amalId, organizationId: c.orgId });
  });

  it('autre annonce douteuse : le responsable est prévenu sans titre', async () => {
    const c = await equipe(true);
    const id = (await c.karim.post('/api/immo/my-listings', { transaction: 'rent', category: 'medical_floor', title: 'Plateau secret de Karim', description: 'Plateau traversant au 3e étage avec ascenseur, arrivées d’eau pour trois fauteuils.', city: 'Fès', surfaceM2: 90, organizationId: null })).body.id as string;
    await db.update(listings).set({ organizationId: c.orgId }).where(eq(listings.id, id));
    await send(c.amal, 'delete', `/api/account/organizations/${c.orgId}/members/${c.karimId}`).expect(204);
    expect(await c.row(id)).toMatchObject({ ownerId: c.karimId, organizationId: null });
    const [n] = await db.select().from(notifications).where(and(eq(notifications.userId, c.amalId), eq(notifications.type, 'organization.listings_kept')));
    expect(`${n!.title} ${n!.body}`).not.toContain('secret');
  });
});

it('reprise des anciens départs : la cession reste à décider, jamais transférée ; l’équipe peut trancher', async () => {
  const c = await rattachee();
  await db.delete(memberships).where(and(eq(memberships.userId, c.karimId), eq(memberships.organizationId, c.orgId)));
  const r = await repairDepartedMembers(db, { apply: true });
  expect([r.transferees, r.aDecider.map((x) => [x.annonce, x.motif])]).toEqual([[], [[c.id, 'cession']]]);
  expect(await c.row(c.id)).toMatchObject({ ownerId: c.karimId, status: 'published' });
  await c.trancher('organization').expect(200);
  expect((await db.select().from(listings).where(inArray(listings.ownerId, [c.amalId]))).map((l) => l.id)).toEqual([c.id]);
});
