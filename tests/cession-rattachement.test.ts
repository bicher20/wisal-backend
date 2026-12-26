import { and, desc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, documents, listings, memberships, notifications, organizations, staffNotifications, users } from '../src/db/schema.js';
import { repairDepartedMembers } from '../src/modules/organizations/organizations.members.js';
import { equipe, rattachee, sale, send, URL, type Ag } from './cession.helpers.js';
import { flushOutbox, resetDb, staffAgent } from './helpers.js';

/** Cession publiée par un membre d'une structure : au nom de qui, et que devient-elle à son départ (R3, décision du 23/12/2026). */
beforeEach(resetDb);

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
    expect(await c.dossier()).toEqual([404, 404, 404]);
    await flushOutbox();
    expect(await c.dossier()).toEqual([404, 404, 404]);
    expect((await c.mod.get(`/api/transfer/listings/${c.id}/documents`)).status).toBe(200);
    expect(await c.row(c.id)).toMatchObject({ status: 'archived', heldAt: expect.any(Date), heldOrganizationId: c.orgId });
    expect(await db.select().from(documents)).toHaveLength(1);

    for (const ag of [c.karim, c.amal]) {
      expect((await ag.get(URL)).body.items).toEqual([]);
      expect((await send(ag, 'patch', `${URL}/${c.id}`, { title: 'Un autre titre pour voir' })).status).toBe(404);
      expect((await ag.post(`${URL}/${c.id}/republish`)).status).toBe(404);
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

  it('liste de l’équipe : filtre « en attente d’attribution », avec la structure concernée', async () => {
    const c = await rattachee();
    const liste = async (q: string) => (await c.mod.get(`/api/admin/content/listings?${q}`).expect(200)).body as { items: { id: string; heldOrganizationName: string | null }[]; total: number };
    expect(await liste('held=true')).toMatchObject({ items: [], total: 0 });
    await c.partir();
    const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, c.orgId));
    expect(await liste('held=true')).toMatchObject({ items: [{ id: c.id, heldOrganizationName: org!.name }], total: 1 });
    expect((await liste('held=false')).items.map((l) => l.id)).not.toContain(c.id);
    await c.trancher('person').expect(200);
    expect((await liste('held=true')).total).toBe(0);
    expect((await c.mod.get(`/api/admin/content/listings/${c.id}`)).body.heldOrganizationName).toBeNull();
  });

  it('déjà à la corbeille au départ de son auteur : dans la même liste (A22, N5)', async () => {
    const c = await rattachee();
    await send(c.mod as Ag, 'delete', `/api/admin/content/listings/${c.id}`).expect((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300));
    await c.partir();
    const { items } = (await c.mod.get('/api/admin/content/listings?held=true').expect(200)).body as { items: { id: string; trashId: string | null }[] };
    expect(items).toMatchObject([{ id: c.id, trashId: expect.any(String) }]);
    await c.trancher('person').expect(200);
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
    expect(await c.row(c.id)).toMatchObject({ ownerId: c.amalId, organizationId: c.orgId, status: 'archived', heldAt: null, heldOrganizationId: null });
    expect(await c.dossier()).toEqual([200, 403, 403]);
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
