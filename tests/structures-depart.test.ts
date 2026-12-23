import { rm } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db, type DbOrTx } from '../src/db/client.js';
import { listings, memberships, organizationRecruiters, users } from '../src/db/schema.js';
import { check, enqueueTuples, orgRef, userRef } from '../src/modules/authz/authz.service.js';
import { detachMember, repairDepartedMembers } from '../src/modules/organizations/organizations.members.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Départ d'un membre d'une structure : plus aucun droit, la structure garde tout (A03-2, A15-2). */
beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const send = (ag: Ag, method: 'patch' | 'delete' | 'put', url: string, body?: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body ?? {});

const job = { transaction: 'cdi', category: 'dental_assistant', title: 'Assistante dentaire confirmée', description: 'Cabinet moderne à Maârif recherche une assistante dentaire : accueil, aide au fauteuil, stérilisation, gestion des rendez-vous. Expérience souhaitée.', city: 'Casablanca', price: 5000, details: { experienceLevel: 'experienced', schedule: 'full_time' } };
const sale = { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.', city: 'Rabat', price: 1_200_000, details: { chairs: 2 } };

/** Cabinet de Dr Amal ; Karim (sans structure à lui) en est administrateur et recruteur, et y a publié une offre et une cession. */
async function cabinet() {
  const amal = await registeredAgent();
  const karim = await registeredAgent({ email: 'karim@example.ma', firstName: 'Karim', organizationName: 'Ancien cabinet de Karim' });
  const karimId = await userId('karim@example.ma');
  await db.delete(memberships).where(eq(memberships.userId, karimId));
  const orgId = (await amal.get('/api/auth/me')).body.organizations[0].id as string;
  await amal.post(`/api/account/organizations/${orgId}/members`, { email: 'karim@example.ma', role: 'admin' }).expect(201);
  await amal.post(`/api/career/organizations/${orgId}/recruiters`, { userId: karimId }).expect(201);
  const offer = await karim.post('/api/career/my-jobs', { ...job, organizationId: orgId });
  expect(offer.status, JSON.stringify(offer.body)).toBe(201);
  const deal = await karim.post('/api/transfer/my-listings', { ...sale, organizationId: orgId });
  expect(deal.status, JSON.stringify(deal.body)).toBe(201);
  await db.update(listings).set({ status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }).where(eq(listings.id, offer.body.id));
  await karim.a.post(`/api/transfer/my-listings/${deal.body.id}/documents`).set('X-CSRF-Token', karim.csrf).attach('file', pdf, 'Bilan.pdf').expect(201);
  // Annonce personnelle, sans structure
  const [own] = await db.insert(listings).values({ rubric: 'immo', transaction: 'rent', category: 'local', title: 'Local personnel', slug: 'local-personnel', description: 'x', city: 'Fès', ownerId: karimId }).returning();

  const salma = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined, firstName: 'Salma' });
  await send(salma, 'put', '/api/career/profile', { headline: 'Assistante dentaire, 5 ans', profession: 'dental_assistant', experienceLevel: 'experienced', yearsExperience: 5, city: 'Casablanca', contractTypes: ['cdi'], skills: [], visibility: 'searchable' }).expect(200);
  await salma.a.post('/api/career/profile/cv').set('X-CSRF-Token', salma.csrf).attach('cv', pdf, 'CV Salma.pdf').expect(201);
  const application = await salma.post(`/api/career/jobs/${offer.body.id}/apply`, {});
  expect(application.status, JSON.stringify(application.body)).toBe(201);
  await flushOutbox();
  return { amal, karim, karimId, orgId, jobId: offer.body.id as string, dealId: deal.body.id as string, ownId: own!.id, applicationId: application.body.id as string };
}
type Ctx = Awaited<ReturnType<typeof cabinet>>;

/** Tous les accès de la structure, vus par `ag` : candidatures, CV, modification, dossier de cession. */
const access = async (ag: Ag, c: Ctx) => ({
  candidatures: (await ag.get(`/api/career/my-jobs/${c.jobId}/applications`)).status,
  candidature: (await ag.get(`/api/career/received/${c.applicationId}`)).status,
  cv: (await ag.get(`/api/career/received/${c.applicationId}/cv-link`)).status,
  modification: (await send(ag, 'patch', `/api/career/my-jobs/${c.jobId}`, { price: 5200 })).status,
  dossier: (await ag.get(`/api/transfer/listings/${c.dealId}/documents`)).status,
});
const ALL = (status: number) => ({ candidatures: status, candidature: status, cv: status, modification: status, dossier: status });

async function expectGone(c: Ctx) {
  await flushOutbox();
  expect(await access(c.karim, c)).toEqual(ALL(403));
  expect((await c.karim.get('/api/career/my-jobs')).body.items).toEqual([]);
  expect(await check(c.karimId, 'recruiter', orgRef(c.orgId))).toBe(false);
  expect(await check(c.karimId, 'can_edit', `listing:${c.jobId}`)).toBe(false);
  expect(await db.select().from(organizationRecruiters)).toHaveLength(0);
  // La structure garde l'accès, par son propriétaire ; l'annonce personnelle reste à Karim
  expect(await access(c.amal, c)).toEqual(ALL(200));
  const amalId = await userId('dr.amal@example.ma');
  const owners = Object.fromEntries((await db.select().from(listings)).map((l) => [l.id, l.ownerId]));
  expect(owners).toEqual({ [c.jobId]: amalId, [c.dealId]: amalId, [c.ownId]: c.karimId });
}

describe('départ d’un membre d’une structure', () => {
  it('retiré par le propriétaire : ni candidatures, ni CV, ni annonces, ni dossier de cession', async () => {
    const c = await cabinet();
    expect(await access(c.karim, c)).toEqual(ALL(200));
    await send(c.amal, 'delete', `/api/account/organizations/${c.orgId}/members/${c.karimId}`).expect(204);
    await expectGone(c);
    expect((await send(c.amal, 'delete', `/api/account/organizations/${c.orgId}/members/${c.karimId}`)).status).toBe(404);
  });

  it('retiré par l’équipe Wisal : même effet', async () => {
    const c = await cabinet();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await send(mod, 'delete', `/api/admin/accounts/organizations/${c.orgId}/members/${c.karimId}`).expect(204);
    await expectGone(c);
  });

  it('reprise des départs passés : simulation sans effet, puis correction, puis plus rien à faire', async () => {
    const c = await cabinet();
    // Ancien retrait : adhésion et rôle seulement
    await db.delete(memberships).where(and(eq(memberships.userId, c.karimId), eq(memberships.organizationId, c.orgId)));
    await enqueueTuples(db, { deletes: [{ user: userRef(c.karimId), relation: 'admin', object: orgRef(c.orgId) }] });
    await flushOutbox();
    const before = (await db.select().from(listings).where(eq(listings.id, c.jobId)))[0]!;

    const plan = await repairDepartedMembers(db, { apply: false });
    const amalId = await userId('dr.amal@example.ma');
    expect(plan).toMatchObject({ recruteurs: 1, aDecider: [] });
    expect(plan.transferees).toEqual([
      { annonce: c.jobId, titre: job.title, rubrique: 'career', statut: 'published', structure: 'Cabinet Dentaire Amal', de: { id: c.karimId, nom: 'Karim Bennani' }, vers: { id: amalId, nom: 'Amal Bennani' } },
      expect.objectContaining({ annonce: c.dealId, rubrique: 'transfer' }),
    ]);
    expect((await c.karim.get(`/api/career/received/${c.applicationId}`)).status).toBe(200);
    expect(await repairDepartedMembers(db, { apply: true })).toEqual(plan);
    expect((await db.select().from(listings).where(eq(listings.id, c.jobId)))[0]!.updatedAt).toEqual(before.updatedAt);
    await expectGone(c);
    expect(await repairDepartedMembers(db, { apply: true })).toEqual({ recruteurs: 0, transferees: [], aDecider: [] });
  });
});

const immo = { transaction: 'rent', category: 'medical_floor', title: 'Plateau médical à louer', description: 'Plateau traversant au 3e étage avec ascenseur, arrivées d’eau pour trois fauteuils.', city: 'Fès', surfaceM2: 90 };

/** Karim administre le cabinet d'Amal ; `own` : il a aussi le sien. */
async function deputy(own: boolean) {
  const amal = await registeredAgent();
  const karim = await registeredAgent({ email: 'karim@example.ma', firstName: 'Karim', organizationName: 'Cabinet de Karim' });
  const karimId = await userId('karim@example.ma');
  const ownId = (await karim.get('/api/auth/me')).body.organizations[0].id as string;
  if (!own) await db.delete(memberships).where(eq(memberships.userId, karimId));
  const orgId = (await amal.get('/api/auth/me')).body.organizations[0].id as string;
  await amal.post(`/api/account/organizations/${orgId}/members`, { email: 'karim@example.ma', role: 'admin' }).expect(201);
  await flushOutbox();
  const create = async (body: object, path = '/api/immo/my-listings') => {
    const r = await karim.post(path, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const row = async (id: string) => (await db.select().from(listings).where(eq(listings.id, id)))[0]!;
  return { amal, karim, karimId, amalId: await userId('dr.amal@example.ma'), orgId, ownId, create, row };
}

describe('structure d’une annonce et annonces personnelles (B5, E2)', () => {
  it('sans choix : sa propre structure, sinon l’unique qu’il administre, sinon aucune ; choix explicite respecté et contrôlé', async () => {
    const c = await deputy(true);
    // Adhésion au cabinet d'Amal rendue plus ancienne : la propriété compte d'abord
    await db.update(memberships).set({ createdAt: new Date(0) }).where(eq(memberships.organizationId, c.orgId));
    expect((await c.row(await c.create(immo))).organizationId).toBe(c.ownId);
    expect((await c.row(await c.create({ ...immo, organizationId: c.orgId }))).organizationId).toBe(c.orgId);
    expect((await c.row(await c.create({ ...immo, organizationId: null }))).organizationId).toBeNull();
    const nora = await registeredAgent({ email: 'dr.nora@example.ma', organizationName: 'Cabinet Nora' });
    const noraOrg = (await nora.get('/api/auth/me')).body.organizations[0].id as string;
    expect((await c.karim.post('/api/immo/my-listings', { ...immo, organizationId: noraOrg })).status).toBe(403);

    await db.delete(memberships).where(and(eq(memberships.userId, c.karimId), eq(memberships.organizationId, c.ownId)));
    expect((await c.row(await c.create(immo))).organizationId).toBe(c.orgId);
    await db.insert(memberships).values({ userId: c.karimId, organizationId: noraOrg, role: 'admin' });
    expect((await c.row(await c.create(immo))).organizationId).toBeNull();
    // Simple membre : ne publie pas au nom de la structure
    await db.delete(memberships).where(and(eq(memberships.userId, c.karimId), eq(memberships.organizationId, noraOrg)));
    await db.update(memberships).set({ role: 'member' }).where(eq(memberships.userId, c.karimId));
    expect((await c.row(await c.create(immo))).organizationId).toBeNull();
    expect((await c.karim.post('/api/immo/my-listings', { ...immo, organizationId: c.orgId })).status).toBe(403);
  });

  it('il a sa propre structure : ses annonces rattachées d’office lui restent, détachées ; celle qu’il a choisie passe au propriétaire', async () => {
    const c = await deputy(true);
    const chosen = await c.create({ ...immo, organizationId: c.orgId });
    const guessed = await c.create({ ...immo, organizationId: null });
    await db.update(listings).set({ organizationId: c.orgId }).where(eq(listings.id, guessed)); // ancien rattachement automatique
    await enqueueTuples(db, { writes: [{ user: orgRef(c.orgId), relation: 'organization', object: `listing:${guessed}` }] });
    await flushOutbox();
    expect(await check(c.amalId, 'can_edit', `listing:${guessed}`)).toBe(true);
    await send(c.amal, 'delete', `/api/account/organizations/${c.orgId}/members/${c.karimId}`).expect(204);
    await flushOutbox();
    expect(await c.row(chosen)).toMatchObject({ ownerId: c.amalId, organizationId: c.orgId });
    expect(await c.row(guessed)).toMatchObject({ ownerId: c.karimId, organizationId: null });
    expect(await check(c.karimId, 'can_edit', `listing:${guessed}`)).toBe(true);
    expect(await check(c.amalId, 'can_edit', `listing:${guessed}`)).toBe(false);
  });

  it('cession rattachée sans choix : le dossier reste au cédant', async () => {
    const c = await deputy(false);
    const deal = await c.create(sale, '/api/transfer/my-listings');
    const local = await c.create(immo);
    await send(c.amal, 'delete', `/api/account/organizations/${c.orgId}/members/${c.karimId}`).expect(204);
    await flushOutbox();
    expect(await c.row(deal)).toMatchObject({ ownerId: c.karimId, organizationId: null });
    expect(await c.row(local)).toMatchObject({ ownerId: c.amalId, organizationId: c.orgId });
    expect((await c.amal.get(`/api/transfer/listings/${deal}/documents`)).status).toBe(403);
    expect((await c.karim.get(`/api/transfer/listings/${deal}/documents`)).status).toBe(200);
  });

  it('reprise : les cas douteux et les structures sans responsable actif sont listés, jamais modifiés (E8)', async () => {
    const c = await deputy(false);
    const deal = await c.create(sale, '/api/transfer/my-listings');
    const local = await c.create(immo);
    await db.delete(memberships).where(and(eq(memberships.userId, c.karimId), eq(memberships.organizationId, c.orgId)));
    const summary = async (apply: boolean) => {
      const r = await repairDepartedMembers(db, { apply });
      return { transferees: r.transferees.map((x) => x.annonce), aDecider: r.aDecider.map((x) => [x.annonce, x.motif]) };
    };
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, c.amalId));
    expect(await summary(true)).toEqual({ transferees: [], aDecider: [[deal, 'cession'], [local, 'structure_sans_responsable_actif']] });
    await db.update(users).set({ status: 'active' }).where(eq(users.id, c.amalId));
    expect(await summary(true)).toEqual({ transferees: [local], aDecider: [[deal, 'cession']] });
    expect(await c.row(deal)).toMatchObject({ ownerId: c.karimId, organizationId: c.orgId });
    expect((await c.row(local)).ownerId).toBe(c.amalId);
    // Il possède maintenant une autre structure
    await db.update(listings).set({ ownerId: c.karimId }).where(eq(listings.id, local));
    await db.insert(memberships).values({ userId: c.karimId, organizationId: c.ownId, role: 'owner' });
    expect(await summary(true)).toEqual({ transferees: [], aDecider: [[deal, 'cession'], [local, 'possede_une_autre_structure']] });
  });

  it('propriétaire désactivé au moment du départ : rien ne passe à un compte inactif (E8)', async () => {
    const c = await deputy(false);
    const local = await c.create(immo);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, c.amalId));
    await send(mod, 'delete', `/api/admin/accounts/organizations/${c.orgId}/members/${c.karimId}`).expect(204);
    expect(await c.row(local)).toMatchObject({ ownerId: c.karimId, organizationId: null });
  });

  it('pendant le retrait : ni recruteur nommé, ni annonce rattachée (E3)', async () => {
    const c = await deputy(false);
    const leave = (tx: DbOrTx) => detachMember(tx, c.orgId, c.karimId);
    const back = () => db.insert(memberships).values({ userId: c.karimId, organizationId: c.orgId, role: 'admin' });
    const named = await during(leave, () => c.amal.post(`/api/career/organizations/${c.orgId}/recruiters`, { userId: c.karimId }).then((r) => r));
    expect(named.body.code).toBe('NOT_MEMBER');
    expect(await db.select().from(organizationRecruiters)).toHaveLength(0);
    await back();
    const created = await during(leave, () => c.karim.post('/api/immo/my-listings', immo).then((r) => r));
    expect(created.status).toBe(201);
    expect((await c.row(created.body.id)).organizationId).toBeNull();
  });
});
