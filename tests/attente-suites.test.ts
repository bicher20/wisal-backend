import { and, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, auditLogs, contentTrash, documents, leadRoutingRules, leads, listingPhotos, listings, notifications, projectRequests, supplyQuotes, users } from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
import { updateStaffAccess, upsertRole } from '../src/modules/admin/admin.service.js';
import { signedLink, storeDocument } from '../src/modules/documents/documents.service.js';
import { createLead } from '../src/modules/leads/leads.service.js';
import { detachMember } from '../src/modules/organizations/organizations.members.js';
import { D, equipe, pdf, rattachee, sale, send, URL, userId, type Ag } from './cession.helpers.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Annonce en attente, comptes supprimés, droits commerciaux : suites du contrôle de l'étape 3 (T1 à T15). */
beforeEach(resetDb);

const supprimer = (ag: Ag) => send(ag, 'delete', '/api/account', { password: 'MotDePasse2026', confirm: 'SUPPRIMER' });
const enLigne = async (id: string) => JSON.stringify((await (await agent()).get('/api/transfer/listings')).body).includes(id);

describe('corbeille (T1)', () => {
  it('mise à la corbeille avant le départ : jamais purgée ; restaurée, elle reste retirée et en attente', async () => {
    const c = await rattachee();
    await send(c.mod as Ag, 'delete', `/api/admin/content/listings/${c.id}`).expect(200);
    await c.partir();
    await purgeExpiredTrash(db, new Date(Date.now() + 400 * D));
    expect([await db.select().from(listings), await db.select().from(documents), await db.select().from(contentTrash)].map((x) => x.length)).toEqual([1, 1, 1]);
    const [t] = await db.select().from(contentTrash);
    await c.mod.post(`/api/admin/content/trash/${t!.id}/restore`).expect(200);
    expect(await c.row(c.id)).toMatchObject({ status: 'archived', heldAt: expect.any(Date) });
    expect(await enLigne(c.id)).toBe(false);
  });

  it('attribuée depuis la corbeille : elle en sort, retirée ; son destinataire la remet en ligne', async () => {
    const c = await rattachee();
    await db.insert(listingPhotos).values({ listingId: c.id, storageKey: 'p', width: 1, height: 1, position: 0 });
    await send(c.mod as Ag, 'delete', `/api/admin/content/listings/${c.id}`).expect(200);
    await c.partir();
    await c.trancher('organization').expect(200);
    expect((await c.row(c.id)).status).toBe('archived');
    await purgeExpiredTrash(db, new Date(Date.now() + 400 * D));
    await flushOutbox();
    await c.amal.post(`${URL}/${c.id}/republish`).expect(200);
    expect((await c.row(c.id)).status).toBe('pending_review');
  });
});

it('hors modération, une annonce en attente répond comme une annonce introuvable, partout (T2, T15)', async () => {
  const c = await rattachee();
  const doc = (await db.select().from(documents))[0]!;
  const slug = (await c.row(c.id)).slug;
  const lien = signedLink(doc.id, c.karimId).url;
  expect((await c.karim.get(lien)).status).toBe(200);
  await c.partir();
  const RIEN = crypto.randomUUID();
  const [demande] = await db.select().from(accessRequests);
  const inconnu = await registeredAgent({ email: 'inconnu@example.ma' });
  const sales = await staffAgent('com@wisal.ma', 'sales');
  const routes: [string, string, object?][] = [
    ['get', `/api/transfer/listings/:id/documents`],
    ['get', `${URL}/:id/access-requests`],
    ['get', `/api/account/listings/:id`],
    ['post', `/api/account/listings/:id/renew`],
    ['patch', `${URL}/:id`, { title: 'Un autre titre pour voir' }],
    ['post', `${URL}/:id/submit`],
    ['post', `${URL}/:id/renew`],
    ['post', `${URL}/:id/archive`],
    ['post', `${URL}/:id/republish`],
    ['delete', `${URL}/:id`],
    ['post', `${URL}/:id/access-requests/${demande!.id}`, { decision: 'revoke' }],
    ['delete', `${URL}/:id/documents/${doc.id}`],
    ['delete', `/api/immo/my-listings/:id`],
    ['post', `/api/transfer/listings/:id/finance`, { partnerConsent: false }],
    ['post', `/api/immo/listings/:id/favorite`],
    ['delete', `/api/immo/listings/:id/favorite`],
    ['post', `/api/immo/listings/:id/report`, { reason: 'fraud' }],
    ['post', '/api/promotions/listings/:id/buy', { offerKey: 'week' }],
  ];
  const appel = async (ag: Ag, [m, url, body]: (typeof routes)[number], id: string) => {
    const r = await ag.a[m as 'get'](url.replace(':id', id)).set('X-CSRF-Token', ag.csrf).send(JSON.parse(JSON.stringify(body ?? {}).replace(':id', id)));
    return [r.status, r.body];
  };
  // Avant même que la file ait retiré les droits, puis après (les deux parties)
  const absente = new Map<string, unknown>();
  for (const [nom, ag] of Object.entries({ parti: c.karim, responsable: c.amal, repreneur: c.buyer, inconnu, commercial: sales as Ag }))
    for (const r of routes) {
      const cle = `${nom} ${r[0]} ${r[1]}`;
      absente.set(cle, await appel(ag, r, RIEN));
      expect(await appel(ag, r, c.id), cle).toEqual(absente.get(cle));
    }
  await flushOutbox();
  for (const [nom, ag] of Object.entries({ parti: c.karim, responsable: c.amal }))
    for (const r of routes) expect(await appel(ag, r, c.id), r[1]).toEqual(absente.get(`${nom} ${r[0]} ${r[1]}`));
  for (const ag of [c.karim, c.amal, inconnu]) {
    const fiche = async (s: string) => { const r = await ag.get(`/api/transfer/listings/${s}`); return [r.status, r.body]; };
    expect(await fiche(slug)).toEqual(await fiche('annonce-absente'));
    const piece = async (id: string) => { const r = await ag.get(`/api/transfer/documents/${id}/link`); return [r.status, r.body]; };
    expect(await piece(doc.id)).toEqual(await piece(RIEN));
  }
  // Lien signé reçu juste avant le départ
  const r = await c.karim.get(lien);
  expect([r.status, r.body]).toEqual([404, (await c.karim.get(signedLink(RIEN, c.karimId).url)).body]);
  expect((await c.mod.get(`/api/transfer/listings/${c.id}/documents`)).status).toBe(200);
}, 180_000);

describe('gestes simultanés (T4, T5)', () => {
  it('« Republier » pendant le départ : refusé ; une annonce en attente ne s’approuve pas', async () => {
    const c = await rattachee();
    await db.update(listings).set({ status: 'archived' }).where(eq(listings.id, c.id));
    await db.insert(listingPhotos).values({ listingId: c.id, storageKey: 'p', width: 1, height: 1, position: 0 });
    const r = await during((tx) => detachMember(tx, c.orgId, c.karimId), () => c.karim.post(`${URL}/${c.id}/republish`).then((x) => x));
    expect(r.status).toBe(404);
    expect(await c.row(c.id)).toMatchObject({ status: 'archived', heldAt: expect.any(Date) });
    await db.update(listings).set({ status: 'pending_review' }).where(eq(listings.id, c.id));
    expect((await c.mod.post(`/api/admin/moderation/listings/${c.id}/decision`, { decision: 'approve' })).body.code).toBe('LISTING_ON_HOLD');
  });

  it('modification de l’équipe pendant le départ : l’attente reste, les détails sont fusionnés, l’équipe peut trancher', async () => {
    const c = await rattachee();
    const url = `/api/admin/content/listings/${c.id}`;
    await during(
      async (tx) => {
        await detachMember(tx, c.orgId, c.karimId);
        await tx.update(listings).set({ details: { chairs: 2, yearsActive: 18 } }).where(eq(listings.id, c.id));
      },
      () => send(c.mod as Ag, 'patch', url, { data: { details: { chairs: 3 } } }).then((x) => x),
    );
    const l = await c.row(c.id);
    expect(l).toMatchObject({ status: 'archived', heldAt: expect.any(Date), heldOrganizationId: c.orgId, organizationId: null });
    expect(l.details).toMatchObject({ chairs: 3, yearsActive: 18 });
    expect((await c.dossier()).slice(0, 2)).toEqual([404, 404]);
    await c.trancher('organization').expect(200);
  });

  it('structure changée par l’équipe pendant le départ : refusée', async () => {
    const c = await rattachee();
    const r = await during((tx) => detachMember(tx, c.orgId, c.karimId), () => send(c.mod as Ag, 'patch', `/api/admin/content/listings/${c.id}`, { organizationId: null, data: {} }).then((x) => x));
    expect(r.body.code).toBe('LISTING_ON_HOLD');
  });
});

it('repreneur pré-qualifié pendant l’attente : refusé, la personne partie ne reçoit rien (T6)', async () => {
  const c = await rattachee();
  await db.update(accessRequests).set({ status: 'requested', decidedById: null });
  await c.partir();
  const sales = await staffAgent('com@wisal.ma', 'sales');
  const [q] = await db.select().from(accessRequests);
  const r = await sales.post(`/api/admin/transfer/access-requests/${q!.id}`, { decision: 'prequalify' });
  expect([r.status, r.body.code]).toEqual([409, 'LISTING_ON_HOLD']);
  expect(await db.select().from(notifications).where(and(eq(notifications.userId, c.karimId), eq(notifications.type, 'transfer.access_request')))).toEqual([]);
});

describe('décision et départ (T7, T8, T11)', () => {
  it('compte supprimé : l’annonce ne peut pas lui être attribuée, le dossier reste', async () => {
    const c = await rattachee();
    await supprimer(c.karim).expect(204);
    expect((await c.trancher('person')).body.code).toBe('MEMBER_INACTIVE');
    await purgeExpiredTrash(db);
    expect(await db.select().from(documents)).toHaveLength(1);
  });

  it('cession choisie pour la structure, sans responsable actif : mise en attente, dossier gardé même si l’auteur supprime son compte', async () => {
    const c = await equipe();
    const id = (await c.karim.post(URL, { ...sale, organizationId: c.orgId })).body.id as string;
    await c.karim.a.post(`${URL}/${id}/documents`).set('X-CSRF-Token', c.karim.csrf).attach('file', pdf, 'Bilan.pdf').expect(201);
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, c.amalId));
    await supprimer(c.karim).expect(204);
    expect(await c.row(id)).toMatchObject({ heldAt: expect.any(Date), heldOrganizationId: c.orgId });
    expect(await db.select().from(documents)).toHaveLength(1);
  });

  it('structure confirmée par l’équipe : c’est un choix, l’annonce suit la structure', async () => {
    const c = await rattachee();
    await send(c.mod as Ag, 'patch', `/api/admin/content/listings/${c.id}`, { organizationId: c.orgId, data: {} }).expect(200);
    await c.partir();
    expect(await c.row(c.id)).toMatchObject({ ownerId: c.amalId, heldAt: null });
  });
});

describe('droits commerciaux (T9, T10)', () => {
  const visiteur = { name: 'V', email: 'v@example.ma', phone: '+212611111111' };
  const demande = () => ({ rubric: 'finance' as const, type: 'demande_financement', message: `x ${Math.random()}`, data: {}, source: {}, partnerConsent: false });
  it('rôle retiré pendant la création d’une demande : la personne ne la reçoit pas ; confiée à la main ensuite, elle la garde quand un autre accès change', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const a = await staffAgent('a@wisal.ma', 'staff');
    const role = await upsertRole(db, { key: 'com', name: 'Com', relations: ['sales'] }, admin.id);
    await updateStaffAccess(db, a.id, { relations: ['staff'], roleIds: [role.id] }, admin.id);
    await db.insert(leadRoutingRules).values({ rubric: 'finance', assigneeIds: [a.id] });
    const l = await during((tx) => upsertRole(tx as never, { key: 'com', name: 'Com', relations: ['editor'] }, admin.id, role.id), () => createLead(db, visiteur, demande()));
    expect(l.assigneeId).toBeNull();
    // Décision du 17/12/2026 : un membre sans droit commercial traite les demandes qu'on lui confie, et ne voit qu'elles
    await admin.post(`/api/admin/crm/leads/${l.id}/assign`, { assigneeId: a.id }).expect(200);
    await updateStaffAccess(db, a.id, { relations: ['staff', 'moderator'], roleIds: [] }, admin.id);
    expect((await db.select().from(leads))[0]!.assigneeId).toBe(a.id);
  });
});

describe('compte supprimé et export (T3, T12, T13, T14)', () => {
  it('aucun nom de fichier au journal ; tout son dossier de cession part, pièce de l’équipe comprise', async () => {
    const dr = await registeredAgent();
    const id = await userId('dr.amal@example.ma');
    const mod = await staffAgent('m@wisal.ma', 'moderator');
    await dr.post('/api/projects', { rubric: 'design', city: 'Casablanca', message: 'Deux fauteuils à aménager.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, partnerConsent: false }).expect(201);
    const [p] = await db.select().from(projectRequests);
    const cession = (await dr.post(URL, { ...sale, organizationId: null }).expect(201)).body.id as string;
    const piece = (contextType: string, contextId: string, uploadedById: string) => storeDocument(db, { contextType, contextId, buffer: Buffer.concat([pdf, Buffer.from(`${contextType}${uploadedById}`)]), originalName: 'CIN Amal Bennani BE123456.pdf', uploadedById });
    for (const [t, i] of [['project_request', p!.id], ['lead', p!.leadId], ['data_room', cession]] as const) await piece(t, i, id);
    await piece('data_room', cession, mod.id);
    const retiree = await piece('project_request', p!.id, id);
    await send(dr, 'delete', `/api/projects/mine/${p!.id}/documents/${retiree.id}`).expect(204);
    await supprimer(dr).expect(204);
    expect(await db.select().from(documents)).toEqual([]);
    const journal = await db.select().from(auditLogs).where(inArray(auditLogs.action, ['document.deleted', 'account.files_pending', 'account.files_erased']));
    expect(journal.length).toBeGreaterThanOrEqual(7);
    expect(JSON.stringify(await db.select({ meta: auditLogs.meta }).from(auditLogs))).not.toMatch(/CIN Amal|BE123456/);
  });

  it('export : ni pièce d’une annonce en attente, ni devis oublié', async () => {
    const c = await rattachee();
    await db.insert(supplyQuotes).values(Array.from({ length: 60 }, (_, i) => ({ number: `D-${i}`, userId: c.karimId, subtotalCents: 1, lines: [], validUntil: new Date() })) as never);
    await c.partir();
    const data = (await c.karim.get('/api/account/export').expect(200)).body;
    expect(data.documents).toEqual([]);
    expect(data.supplyQuotes).toHaveLength(60);
    expect(JSON.stringify(data)).not.toContain(c.id);
  });
});
