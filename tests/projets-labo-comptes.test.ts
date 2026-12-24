import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, documents, labOrders, labProfiles, leadEvents, leads, leadStages, listings, memberships, notifications, organizations, proProfiles, projectForwards, projectQuotes, users } from '../src/db/schema.js';
import { check, enqueueTuples, userRef } from '../src/modules/authz/authz.service.js';
import { forwardProject } from '../src/modules/designbuild/designbuild.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { acceptPros, agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Aménagement, travaux, laboratoires et suppression de compte (lot B5, étape 2). */
beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const jpeg = () => sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 220, g: 225, b: 230 } } }).jpeg().toBuffer();
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const remove = (ag: Ag) => ag.a.delete('/api/account').set('X-CSRF-Token', ag.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' });

/** Professionnel avec sa structure et sa fiche publiée. */
async function publishedPro(email: string, name = 'Atelier Concept') {
  const pro = await registeredAgent({ email });
  const created = await pro.post('/api/pros/me/profiles', { organizationName: name, rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] });
  expect(created.status).toBe(201);
  await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, created.body.id));
  await flushOutbox();
  return { ...pro, id: created.body.id as string, slug: created.body.slug as string, uid: await userId(email), orgId: created.body.organizationId as string };
}
const brief = (over: Record<string, unknown> = {}) => ({ rubric: 'design', city: 'Casablanca', message: 'Deux fauteuils à aménager.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, partnerConsent: true, ...over });

/** Projet d'un praticien, avec un plan déposé, transmis à `pro`. */
async function forwarded(pro: { id: string }) {
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const dentist = await registeredAgent({ email: 'dr@example.ma' });
  const projectId = (await dentist.post('/api/projects', brief())).body.id as string;
  const doc = await dentist.a.post(`/api/projects/mine/${projectId}/documents`).set('X-CSRF-Token', dentist.csrf).attach('file', pdf, 'plan.pdf');
  expect(doc.status, JSON.stringify(doc.body)).toBe(201);
  await sales.post(`/api/admin/designbuild/projects/${projectId}/forward`, { profileIds: [pro.id] }).expect(201);
  await acceptPros(projectId);
  const [f] = await db.select().from(projectForwards);
  return { sales, dentist, projectId, docId: doc.body.id as string, forwardId: f!.id };
}

describe('demande de projet sans compte (A04-3)', () => {
  it('avec l’e-mail d’un compte existant : le professionnel ne voit que les coordonnées saisies', async () => {
    const pro = await publishedPro('archi@example.ma');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await registeredAgent();
    const visitor = await agent();
    await visitor.post('/api/projects', { ...brief(), name: 'Visiteur Inconnu', email: 'dr.amal@example.ma', phone: '0699999999' }).expect(201);
    const [lead] = await db.select().from(leads);
    expect(lead!.requesterId).toBe(await userId('dr.amal@example.ma'));
    await sales.post(`/api/admin/designbuild/projects/${lead!.subjectId}/forward`, { profileIds: [pro.id] }).expect(201);
    await acceptPros(lead!.subjectId!);
    const [f] = await db.select().from(projectForwards);
    const seen = await pro.get(`/api/pros/me/requests/${f!.id}`);
    expect(seen.body.contact).toEqual({ name: 'Visiteur Inconnu', email: 'dr.amal@example.ma', phone: '+212699999999' });
    expect(JSON.stringify(seen.body)).not.toMatch(/Bennani|\+212612345678/);
  });
});

describe('accès du professionnel après la transmission (A06-8)', () => {
  const access = async (pro: Ag, c: { forwardId: string; docId: string }) => {
    const r = await pro.get(`/api/pros/me/requests/${c.forwardId}`);
    return { fiche: r.status, contact: Boolean(r.body.contact), pieces: r.body.documents?.length ?? 0, lien: (await pro.get(`/api/projects/documents/${c.docId}/link`)).status, liste: (await pro.get('/api/pros/me/requests')).body.items.length };
  };

  it('fiche suspendue : plus rien ; fiche en vérification : le travail en cours continue', async () => {
    const pro = await publishedPro('archi@example.ma');
    const c = await forwarded(pro);
    const open = { fiche: 200, contact: true, pieces: 1, lien: 200, liste: 1 };
    expect(await access(pro, c)).toEqual(open);
    await db.update(proProfiles).set({ status: 'pending' }).where(eq(proProfiles.id, pro.id));
    expect(await access(pro, c)).toEqual(open);
    await db.update(proProfiles).set({ status: 'suspended' }).where(eq(proProfiles.id, pro.id));
    const shut = await access(pro, c);
    expect(shut).toMatchObject({ fiche: 403, contact: false, liste: 0 });
    expect(shut.lien).toBeGreaterThanOrEqual(403);
    expect((await pro.post(`/api/pros/me/requests/${c.forwardId}/quote`, { message: 'Un devis malgré tout.' })).status).toBe(403);
  });

  it('projet annulé : coordonnées et pièces retirées, le professionnel et le commercial sont prévenus (A04-11)', async () => {
    const pro = await publishedPro('archi@example.ma');
    const declined = await publishedPro('autre@example.ma', 'Autre atelier');
    const c = await forwarded(pro);
    await c.sales.post(`/api/admin/designbuild/projects/${c.projectId}/forward`, { profileIds: [declined.id] }).expect(201);
    await db.update(projectForwards).set({ status: 'declined' }).where(eq(projectForwards.profileId, declined.id));
    await db.update(leads).set({ assigneeId: c.sales.id });
    await c.dentist.post(`/api/projects/mine/${c.projectId}/cancel`).expect(204);
    expect(await access(pro, c)).toMatchObject({ fiche: 200, contact: false, pieces: 0 });
    expect((await access(pro, c)).lien).toBeGreaterThanOrEqual(403);
    const told = await db.select().from(notifications).where(eq(notifications.type, 'project.cancelled'));
    expect(told.map((n) => n.userId).sort()).toEqual([pro.uid, c.sales.id].sort());
    expect((await db.select().from(leadEvents)).filter((e) => (e.meta as { kind?: string } | null)?.kind === 'project_cancelled')).toHaveLength(1);
    // Deux annulations simultanées ou successives : une seule compte
    expect((await c.dentist.post(`/api/projects/mine/${c.projectId}/cancel`)).status).toBe(400);
  });

  it('projet terminé : seul un professionnel qui a envoyé un devis garde les coordonnées', async () => {
    const pro = await publishedPro('archi@example.ma');
    const c = await forwarded(pro);
    await c.sales.post(`/api/admin/designbuild/projects/${c.projectId}/status`, { status: 'completed' }).expect(204);
    expect(await access(pro, c)).toMatchObject({ contact: false, pieces: 0 });
    await db.update(projectForwards).set({ status: 'quoted' });
    expect(await access(pro, c)).toMatchObject({ contact: true, pieces: 1, lien: 200 });
  });

  it('deux transmissions simultanées ne dépassent pas le maximum', async () => {
    const a = await publishedPro('a@example.ma', 'Atelier A');
    const b = await publishedPro('b@example.ma', 'Atelier B');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await setSetting(db, 'designbuild.maxForwards', 1, sales.id);
    const dentist = await registeredAgent({ email: 'dr@example.ma' });
    const id = (await dentist.post('/api/projects', brief())).body.id as string;
    const res = await during(
      (tx) => forwardProject(tx as typeof db, sales.id, id, { profileIds: [a.id] }),
      () => sales.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [b.id] }).then((r) => r),
    );
    expect(res.body.code).toBe('TOO_MANY_FORWARDS');
    expect(await db.select().from(projectForwards)).toHaveLength(1);
  });
});

describe('photos d’une fiche publiée (A04-5)', () => {
  it('l’ajout renvoie la fiche en vérification, avec ses photos à l’écran de modération', async () => {
    const pro = await publishedPro('archi@example.ma');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const visitor = await agent();
    await visitor.get(`/api/pros/${pro.slug}`).expect(200);
    const added = await pro.a.post(`/api/pros/me/profiles/${pro.id}/photos`).set('X-CSRF-Token', pro.csrf).attach('photos', await jpeg(), 'p.jpg');
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ status: 'pending', items: [{ width: 1200 }] });
    expect((await visitor.get(`/api/pros/${pro.slug}`)).status).toBe(404);
    const queue = await mod.get('/api/admin/designbuild/profiles?status=pending');
    expect(queue.body.items[0].photos).toHaveLength(1);
    await mod.post(`/api/admin/designbuild/profiles/${pro.id}/moderate`, { decision: 'approve' }).expect(200);
    expect((await visitor.get(`/api/pros/${pro.slug}`)).body.photos).toHaveLength(1);
  });
});

async function lab(email = 'labo@atlas.ma') {
  const ag = await registeredAgent({ email, accountType: 'lab', organizationName: 'Laboratoire Atlas' });
  const orgId = (await ag.get('/api/auth/me')).body.organizations[0].id as string;
  await db.update(organizations).set({ verificationStatus: 'approved' }).where(eq(organizations.id, orgId));
  await db.insert(labProfiles).values({ organizationId: orgId, slug: 'labo-atlas', description: 'Prothèse dentaire à Casablanca.', workTypes: ['couronne'], materials: ['zircone'], published: true });
  await flushOutbox();
  return { ...ag, orgId };
}
const order = (labOrganizationId: string) => ({ labOrganizationId, patientRef: 'AB-0142', workType: 'couronne', teeth: [16], material: 'zircone', shadeSystem: 'vita_classical', shade: 'A2', dueDate: null, notes: '' });

describe('laboratoires', () => {
  it('l’équipe lit le bon, ni ses messages ni ses pièces (A04-6)', async () => {
    const l = await lab();
    const dentist = await registeredAgent();
    const { id } = (await dentist.post('/api/lab/orders', order(l.orgId))).body;
    await flushOutbox();
    await dentist.post(`/api/lab/orders/${id}/messages`, { body: 'Photo du patient jointe.' }).expect(201);
    const file = await dentist.a.post(`/api/lab/orders/${id}/files`).set('X-CSRF-Token', dentist.csrf).attach('file', pdf, 'photo.pdf');
    expect(file.status).toBe(201);
    for (const relation of ['sales', 'moderator', 'super_admin']) {
      const staff = await staffAgent(`${relation.replace('_', '.')}@wisal.ma`, relation);
      expect((await staff.get(`/api/lab/orders/${id}`)).status, relation).toBe(200);
      expect((await staff.get(`/api/lab/orders/${id}/messages`)).status, relation).toBe(403);
      expect((await staff.get(`/api/lab/files/${file.body.id}/link`)).status, relation).toBe(403);
    }
    for (const ag of [dentist, l]) {
      await ag.get(`/api/lab/orders/${id}/messages`).expect(200);
      await ag.get(`/api/lab/files/${file.body.id}/link`).expect(200);
    }
  });

  it('seul membre désactivé : le bon est refusé, rien n’est créé (A04-4)', async () => {
    const l = await lab();
    const dentist = await registeredAgent();
    await db.update(users).set({ status: 'disabled' }).where(eq(users.email, 'labo@atlas.ma'));
    expect(await dentist.post('/api/lab/orders', order(l.orgId)).then((r) => [r.status, r.body.code])).toEqual([409, 'LAB_UNAVAILABLE']);
    expect((await dentist.get('/api/lab/orders?as=dentist')).body.total).toBe(0);
  });
});

describe('compte supprimé et structures', () => {
  it('seul membre : fiches laboratoire et professionnelle retirées des annuaires (A04-4)', async () => {
    const l = await lab();
    const pro = await publishedPro('archi@example.ma');
    const visitor = await agent();
    expect((await visitor.get('/api/lab/labs')).body.total).toBe(1);
    expect((await visitor.get('/api/pros')).body.total).toBe(1);
    await remove(l).expect(204);
    await remove(pro).expect(204);
    expect((await visitor.get('/api/lab/labs')).body.total).toBe(0);
    expect((await visitor.get('/api/pros')).body.total).toBe(0);
    expect((await db.select().from(proProfiles))[0]!.status).toBe('suspended');
    expect((await (await registeredAgent()).post('/api/lab/orders', order(l.orgId))).status).toBe(404);
  });

  it('simple membre : ses annonces de structure passent au propriétaire et restent en ligne, il quitte la liste (décision du 23/12/2026)', async () => {
    const l = await lab();
    const karim = await registeredAgent({ email: 'karim@example.ma', accountType: 'candidate', organizationName: undefined });
    const karimId = await userId('karim@example.ma');
    await l.post(`/api/account/organizations/${l.orgId}/members`, { email: 'karim@example.ma', role: 'admin' }).expect(201);
    const row = (over: object) => ({ rubric: 'immo' as const, transaction: 'rent', category: 'medical_floor', status: 'published' as const, title: 'Annonce', description: 'd', city: 'Fès', ownerId: karimId, publishedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000), slug: '', ...over });
    const [ofLab, own] = await db.insert(listings).values([row({ slug: 'structure', organizationId: l.orgId, addressPrivate: '1 rue A' }), row({ slug: 'perso', addressPrivate: '2 rue B' })]).returning();
    await remove(karim).expect(204);
    const after = Object.fromEntries((await db.select().from(listings).where(inArray(listings.id, [ofLab!.id, own!.id]))).map((x) => [x.slug, [x.ownerId, x.status, x.addressPrivate]]));
    expect(after).toEqual({ structure: [await userId('labo@atlas.ma'), 'published', '1 rue A'], perso: [karimId, 'archived', null] });
    expect(await db.select().from(memberships).where(eq(memberships.userId, karimId))).toHaveLength(0);
    expect((await db.select().from(labProfiles))[0]!.published).toBe(true);
  });

  it('cédant : les dossiers de cession ouverts sont fermés, le repreneur est prévenu', async () => {
    const seller = await registeredAgent();
    const sellerId = await userId('dr.amal@example.ma');
    const buyer = await registeredAgent({ email: 'repreneur@example.ma', accountType: 'buyer', organizationName: undefined });
    const buyerId = await userId('repreneur@example.ma');
    const [deal] = await db.insert(listings).values({ rubric: 'transfer', transaction: 'full_sale', category: 'general', status: 'published', title: 'Cabinet à céder', slug: 'cabinet', description: 'd', city: 'Rabat', ownerId: sellerId, publishedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }).returning();
    const [lead] = await db.insert(leads).values({ reference: 'T-1', rubric: 'transfer', type: 'demande_dossier', requesterId: buyerId, stageId: (await db.select().from(leadStages).where(eq(leadStages.key, 'new')))[0]!.id, slaDueAt: new Date(), data: {}, source: {} }).returning();
    await db.insert(accessRequests).values({ listingId: deal!.id, buyerId, message: 'm', ndaVersion: '1', ndaAcceptedAt: new Date(), leadId: lead!.id, status: 'approved', decidedById: sellerId, decidedAt: new Date() });
    await enqueueTuples(db, { writes: [{ user: userRef(buyerId), relation: 'viewer', object: `data_room:${deal!.id}` }] });
    await flushOutbox();
    expect((await buyer.get(`/api/transfer/listings/${deal!.id}/documents`)).status).toBe(200);
    await remove(seller).expect(204);
    await flushOutbox();
    expect((await buyer.get(`/api/transfer/listings/${deal!.id}/documents`)).status).toBe(403);
    expect(await check(buyerId, 'can_view', `data_room:${deal!.id}`)).toBe(false);
    expect((await db.select().from(accessRequests))[0]!.status).not.toBe('approved');
    expect(await db.select().from(notifications).where(eq(notifications.type, 'transfer.access_revoked'))).toHaveLength(1);
  });
});

describe('retrait d’une pièce', () => {
  const drop = (ag: Ag, url: string) => ag.a.delete(url).set('X-CSRF-Token', ag.csrf);

  it('projet : le praticien seulement, tant que la demande est ouverte ; devis : le professionnel qui l’a envoyé', async () => {
    const pro = await publishedPro('archi@example.ma');
    const c = await forwarded(pro);
    const piece = `/api/projects/mine/${c.projectId}/documents/${c.docId}`;
    expect((await drop(pro, piece)).status).toBe(404);
    const quote = await pro.a.post(`/api/pros/me/requests/${c.forwardId}/quote`).set('X-CSRF-Token', pro.csrf).field('message', 'Devis complet, plans et suivi.').field('amountMad', '1000').attach('file', pdf, { filename: 'devis.pdf', contentType: 'application/pdf' });
    expect(quote.status, JSON.stringify(quote.body)).toBe(201);
    const quoteDoc = `/api/pros/me/requests/${c.forwardId}/documents/${quote.body.documentId}`;
    expect((await drop(c.dentist, quoteDoc)).status).toBe(404);
    // Pièce d'un autre dossier : introuvable, même pour quelqu'un qui a le droit de retirer les siennes
    expect((await drop(pro, `/api/pros/me/requests/${c.forwardId}/documents/${c.docId}`)).status).toBe(404);
    await drop(pro, quoteDoc).expect(204);
    expect((await db.select().from(projectQuotes))[0]).toMatchObject({ documentId: null, amountMad: 1000 });
    await drop(c.dentist, piece).expect(204);
    expect(await db.select().from(documents)).toHaveLength(0);
    const kept = await c.dentist.a.post(`/api/projects/mine/${c.projectId}/documents`).set('X-CSRF-Token', c.dentist.csrf).attach('file', pdf, 'plan.pdf').expect(201);
    await c.dentist.post(`/api/projects/mine/${c.projectId}/cancel`).expect(204);
    expect((await drop(c.dentist, `/api/projects/mine/${c.projectId}/documents/${kept.body.id}`)).body.code).toBe('CLOSED');
  });

  it('bon de laboratoire : chaque côté retire ses pièces, jamais l’équipe ; bon clôturé : refus', async () => {
    const l = await lab();
    const dentist = await registeredAgent();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { id } = (await dentist.post('/api/lab/orders', order(l.orgId))).body;
    await flushOutbox();
    const add = async (ag: Ag, name: string) => (await ag.a.post(`/api/lab/orders/${id}/files`).set('X-CSRF-Token', ag.csrf).attach('file', pdf, name).expect(201)).body.id as string;
    const url = (doc: string) => `/api/lab/orders/${id}/files/${doc}`;
    const [mine, theirs] = [await add(dentist, 'empreinte.pdf'), await add(l, 'schema.pdf')];
    for (const [ag, doc] of [[dentist, theirs], [l, mine], [sales, mine]] as const) expect((await drop(ag, url(doc))).status).toBe(403);
    await drop(dentist, url(mine)).expect(204);
    await db.update(labOrders).set({ status: 'delivered' });
    expect((await drop(l, url(theirs))).body.code).toBe('ORDER_CLOSED');
    expect((await db.select().from(documents)).map((d) => d.id)).toEqual([theirs]);
  });
});
