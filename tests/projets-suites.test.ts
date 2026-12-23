import { and, desc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { candidateProfiles, documents, leadEvents, leadRoutingRules, leads, listings, memberships, notifications, proProfiles, projectForwards, projectQuotes, projectRequests, staffNotifications, users } from '../src/db/schema.js';
import { setUserStatus } from '../src/modules/admin/admin.service.js';
import { enqueueTuples, orgRef } from '../src/modules/authz/authz.service.js';
import { cancelMyProject, setProjectStatus, submitQuote } from '../src/modules/designbuild/designbuild.service.js';
import { storeDocument } from '../src/modules/documents/documents.service.js';
import { createLead } from '../src/modules/leads/leads.service.js';
import { storage } from '../src/shared/storage/storage.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Projets, consentement et départs : suites de la contre-expertise de l'étape 2 (R1 à R9). */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const remove = (ag: Ag) => ag.a.delete('/api/account').set('X-CSRF-Token', ag.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' });
const patch = (ag: Ag, url: string, body: object) => ag.a.patch(url).set('X-CSRF-Token', ag.csrf).send(body);
const brief = (over: Record<string, unknown> = {}) => ({ rubric: 'design', city: 'Casablanca', message: 'Appelez-moi au 0612345678.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, partnerConsent: true, ...over });

async function pro() {
  const p = await registeredAgent({ email: 'archi@example.ma' });
  const r = await p.post('/api/pros/me/profiles', { organizationName: 'Atelier', rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] });
  await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, r.body.id));
  await flushOutbox();
  return { ...p, id: r.body.id as string, uid: await userId('archi@example.ma') };
}
async function transmis(over = {}) {
  const p = await pro();
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const d = await registeredAgent({ email: 'dr@example.ma' });
  const projectId = (await d.post('/api/projects', brief(over))).body.id as string;
  const doc = await d.a.post(`/api/projects/mine/${projectId}/documents`).set('X-CSRF-Token', d.csrf).attach('file', pdf, 'plan.pdf');
  expect(doc.status).toBe(201);
  await sales.post(`/api/admin/designbuild/projects/${projectId}/forward`, { profileIds: [p.id] }).expect(201);
  const [f] = await db.select().from(projectForwards);
  const vu = async () => {
    const r = await p.get(`/api/pros/me/requests/${f!.id}`);
    return { contact: r.body.contact, message: r.body.message, pieces: r.body.documents.length, lien: (await p.get(`/api/projects/documents/${doc.body.id}/link`)).status, city: r.body.city, chairs: r.body.details.chairs };
  };
  return { p, sales, d, projectId, forwardId: f!.id, vu };
}
const RIEN = { contact: null, message: null, pieces: 0, lien: 404, city: 'Casablanca', chairs: 2 };

describe('devis et clôture (R1, R7)', () => {
  it('devis envoyé pendant une annulation : refusé, projet toujours annulé, PDF effacé ; un devis attend une clôture en cours', async () => {
    const c = await transmis();
    const dr = await userId('dr@example.ma');
    let key = '';
    const file = async (requestId: string) => {
      const doc = await storeDocument(db, { contextType: 'project_quote', contextId: c.forwardId, buffer: Buffer.concat([pdf, Buffer.from('devis')]), originalName: 'devis.pdf', uploadedById: c.p.uid });
      key = doc.storageKey;
      await cancelMyProject(db, dr, requestId);
      return doc.id;
    };
    await expect(submitQuote(db, c.p.uid, c.forwardId, { message: 'Devis complet.' }, file)).rejects.toMatchObject({ code: 'CLOSED' });
    expect((await db.select().from(projectRequests))[0]!.status).toBe('cancelled');
    expect(await db.select().from(projectQuotes)).toEqual([]);
    expect(await db.select().from(documents).where(eq(documents.contextType, 'project_quote'))).toEqual([]);
    expect(await storage.exists('private', key)).toBe(false);

    await db.update(projectRequests).set({ status: 'forwarded' });
    const r = await during(
      (tx) => setProjectStatus(tx as never, c.sales.id, c.projectId, 'completed'),
      () => submitQuote(db, c.p.uid, c.forwardId, { message: 'Devis complet.' }).then(() => 'accepté', (e: { code?: string }) => e.code),
    );
    expect(r).toBe('CLOSED');
    expect((await db.select().from(projectRequests))[0]!.status).toBe('completed');
  });

  it('annulation par l’équipe : le professionnel est prévenu et perd l’accès', async () => {
    const c = await transmis();
    await c.sales.post(`/api/admin/designbuild/projects/${c.projectId}/status`, { status: 'cancelled' }).expect(204);
    const [n] = await db.select().from(notifications).where(and(eq(notifications.userId, c.p.uid), eq(notifications.type, 'project.cancelled')));
    expect(n).toMatchObject({ link: `/espace/pro/demandes/${c.forwardId}` });
    expect(n!.body).not.toContain('praticien');
    expect(await c.vu()).toMatchObject({ contact: null, pieces: 0, lien: 404 });
  });
});

describe('ce que le professionnel reçoit (R2, R4)', () => {
  it('sans consentement : ville et besoin seulement ; le CRM ne dit pas « transmis au partenaire »', async () => {
    const c = await transmis({ partnerConsent: false });
    expect(await c.vu()).toEqual(RIEN);
    const events = await db.select().from(leadEvents);
    expect(events.map((e) => e.type)).not.toContain('transferred_to_partner');
    expect(events.map((e) => e.meta)).toContainEqual(expect.objectContaining({ kind: 'project_forwarded', contactShared: false }));
  });

  it('avec consentement : tout ; compte supprimé ensuite : plus rien de personnel', async () => {
    const c = await transmis();
    expect(await c.vu()).toMatchObject({ contact: { email: 'dr@example.ma' }, message: 'Appelez-moi au 0612345678.', pieces: 1, lien: 200 });
    await remove(c.d).expect(204);
    expect(await c.vu()).toEqual(RIEN);
  });

  it('projet envoyé sans connexion, rattaché à un compte ensuite supprimé : coordonnées saisies effacées partout', async () => {
    const p = await pro();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const amal = await registeredAgent();
    const amalId = await userId('dr.amal@example.ma');
    const invite = { name: 'Amal Bennani', email: 'dr.amal@example.ma', phone: '0612345678' };
    await (await agent()).post('/api/projects', { ...brief(), ...invite }).expect(201);
    const [l] = await db.select().from(leads);
    expect(l).toMatchObject({ requesterId: amalId, guestName: 'Amal Bennani' });
    await sales.post(`/api/admin/designbuild/projects/${l!.subjectId}/forward`, { profileIds: [p.id] }).expect(201);
    // Même adresse, jamais rattachée au compte
    await (await agent()).post('/api/leads', { rubric: 'transfer', type: 'cession_cabinet', city: 'Rabat', message: 'Je cède.', partnerConsent: false, ...invite }).expect(201);
    await db.update(leads).set({ requesterId: null }).where(eq(leads.rubric, 'transfer'));
    await remove(amal).expect(204);
    const [f] = await db.select().from(projectForwards);
    expect((await p.get(`/api/pros/me/requests/${f!.id}`)).body).toMatchObject({ contact: null, message: null });
    const rows = await db.select().from(leads).orderBy(leads.createdAt);
    expect(rows.map((r) => [r.guestName, r.guestPhone, r.guestEmail])).toEqual([[null, null, null], [null, null, `supprime-${amalId}@wisal.invalid`]]);
    // Lecture protégée même si un compte supprimé avant cette règle garde des coordonnées saisies
    await db.update(leads).set({ guestName: 'Amal Bennani', guestEmail: 'x@example.ma', guestPhone: '+212612345678' }).where(eq(leads.id, l!.id));
    expect((await p.get(`/api/pros/me/requests/${f!.id}`)).body.contact).toBeNull();
  });
});

describe('cession et départ d’un administrateur (R3)', () => {
  const sale = { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.', city: 'Rabat', price: 1_200_000, details: { chairs: 2 } };
  async function depart(own: boolean) {
    const amal = await registeredAgent();
    const karim = await registeredAgent({ email: 'karim@example.ma', firstName: 'Karim', organizationName: 'Cabinet de Karim' });
    const [amalId, karimId] = [await userId('dr.amal@example.ma'), await userId('karim@example.ma')];
    if (!own) await db.delete(memberships).where(eq(memberships.userId, karimId));
    const orgId = (await amal.get('/api/auth/me')).body.organizations[0].id as string;
    await amal.post(`/api/account/organizations/${orgId}/members`, { email: 'karim@example.ma', role: 'admin' }).expect(201);
    await flushOutbox();
    const r = await karim.post('/api/transfer/my-listings', own ? { ...sale, organizationId: null } : sale);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    if (own) {
      // Ancien rattachement automatique, sans choix explicite
      await db.update(listings).set({ organizationId: orgId }).where(eq(listings.id, r.body.id));
      await enqueueTuples(db, { writes: [{ user: orgRef(orgId), relation: 'organization', object: `listing:${r.body.id}` }] });
    }
    await amal.a.delete(`/api/account/organizations/${orgId}/members/${karimId}`).set('X-CSRF-Token', amal.csrf).expect(204);
    await flushOutbox();
    const [l] = await db.select().from(listings).where(eq(listings.id, r.body.id));
    return { amal, karim, amalId, karimId, orgId, l: l! };
  }

  it('sans structure à lui : la cession du cabinet passe au propriétaire, dossier compris', async () => {
    const c = await depart(false);
    expect(c.l).toMatchObject({ ownerId: c.amalId, organizationId: c.orgId });
    expect((await c.amal.get(`/api/transfer/listings/${c.l.id}/documents`)).status).toBe(200);
    expect((await c.karim.get(`/api/transfer/listings/${c.l.id}/documents`)).status).toBe(403);
  });

  it('il possède une autre structure : elle lui reste, le propriétaire et l’équipe sont prévenus', async () => {
    const c = await depart(true);
    expect(c.l).toMatchObject({ ownerId: c.karimId, organizationId: null });
    const [n] = await db.select().from(notifications).where(and(eq(notifications.userId, c.amalId), eq(notifications.type, 'organization.listings_kept')));
    expect(n!.body).toContain(sale.title);
    const [t] = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'moderation_queue')).orderBy(desc(staffNotifications.createdAt)).limit(1);
    expect(t).toMatchObject({ payload: { organizationId: c.orgId, memberId: c.karimId, listings: [c.l.id] } });
  });
});

describe('consentement d’une demande répétée (R5)', () => {
  const base = { rubric: 'transfer' as const, type: 'cession_cabinet', city: 'Rabat', message: 'Je cède mon cabinet.', data: {}, source: {} };
  const etat = async (id: string) => Boolean((await db.select().from(leads).where(eq(leads.id, id)))[0]!.partnerConsentAt);

  it('compte : le dernier choix compte ; un accord retiré l’est avec une trace, le demandeur et le commercial le savent', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await db.insert(leadRoutingRules).values({ rubric: 'transfer', assigneeIds: [sales.id] });
    await registeredAgent();
    const dr = await userId('dr.amal@example.ma');
    const a = await createLead(db, dr, { ...base, partnerConsent: true });
    const accord = a.partnerConsentAt!;
    const b = await createLead(db, dr, { ...base, partnerConsent: false });
    expect([b.id, b.partnerConsentAt, await etat(a.id)]).toEqual([a.id, null, false]);
    const [e] = await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, a.id), sql`${leadEvents.meta}->>'kind' = 'repeated_request'`));
    expect(e!.meta).toMatchObject({ partnerConsent: false, consentWithdrawn: accord.toISOString() });
    const avertis = (await db.select().from(notifications).where(eq(notifications.type, 'lead.consent_withdrawn'))).map((n) => n.userId).sort();
    expect(avertis).toEqual([dr, sales.id].sort());
    expect((await createLead(db, dr, { ...base, partnerConsent: true })).id).toBe(a.id);
    expect(await etat(a.id)).toBe(true);
  });

  it('visiteur : ne peut pas ajouter un accord à une demande existante, une nouvelle s’ouvre ; il peut en retirer un', async () => {
    const v = { name: 'Yasmine A', email: 'y@example.ma', phone: '+212661223344' };
    const a = await createLead(db, v, { ...base, partnerConsent: false });
    const b = await createLead(db, v, { ...base, partnerConsent: true });
    expect(b.id).not.toBe(a.id);
    expect([await etat(a.id), await etat(b.id)]).toEqual([false, true]);
    expect((await createLead(db, v, { ...base, partnerConsent: false })).id).toBe(b.id);
    expect(await etat(b.id)).toBe(false);
  });
});

it('unité du prix : jamais effacée tant qu’un prix reste (R6)', async () => {
  const o = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
  const r = await o.post('/api/immo/my-listings', { transaction: 'rent', category: 'medical_floor', title: 'Plateau médical à louer au centre', description: 'Plateau lumineux au deuxième étage avec ascenseur, arrivées d’eau prévues, proche du tramway.', city: 'Casablanca', surfaceM2: 120, price: 12000, priceUnit: 'month', details: {} });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const url = `/api/immo/my-listings/${r.body.id}`;
  const refus = await patch(o, url, { priceUnit: null });
  expect([refus.status, refus.body.code]).toEqual([400, 'PRICE_UNIT_REQUIRED']);
  expect((await patch(o, url, { title: 'Plateau médical à louer, centre-ville' })).status).toBe(200);
  expect((await patch(o, url, { price: null, priceUnit: null })).status).toBe(200);
  expect((await patch(o, url, { price: 9000 })).status).toBe(400);
  expect((await patch(o, url, { price: 9000, priceUnit: 'month' })).status).toBe(200);
});

it('commercial désactivé pendant l’enregistrement d’une demande : il ne la garde pas (R8)', async () => {
  const admin = await staffAgent('sara@wisal.ma', 'super_admin');
  const a = await staffAgent('a@wisal.ma', 'sales');
  await db.insert(leadRoutingRules).values({ rubric: 'finance', assigneeIds: [a.id] });
  await registeredAgent();
  const dr = await userId('dr.amal@example.ma');
  let desactivation: Promise<void> | undefined;
  const lead = await createLead(db, dr, { rubric: 'finance', type: 'demande_financement', message: 'x', data: {}, source: {}, partnerConsent: false }, {
    within: async () => {
      desactivation = setUserStatus(db, a.id, 'disabled', admin.id);
      // Laisse la désactivation passer, ou attendre la fin de l'enregistrement
      await Promise.race([desactivation, new Promise((r) => setTimeout(r, 1500))]);
    },
  });
  await desactivation;
  expect((await db.select().from(leads).where(eq(leads.id, lead.id)))[0]!.assigneeId).toBeNull();
});

it('suppression de compte en échec : le CV est toujours là (R9)', async () => {
  const c = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined });
  const id = await userId('salma@example.ma');
  const cv = await storeDocument(db, { contextType: 'career_cv', contextId: id, buffer: pdf, originalName: 'cv.pdf', uploadedById: id });
  await db.insert(candidateProfiles).values({ userId: id, headline: 'h', profession: 'dental_assistant', experienceLevel: 'confirmed', yearsExperience: 3, city: 'Rabat', cvDocumentId: cv.id });
  const reste = async () => [(await db.select().from(documents)).length, await storage.exists('private', cv.storageKey)];
  await db.execute(sql`alter table users add constraint essai_echec check (last_name <> 'supprimé') not valid`);
  try {
    expect((await remove(c)).status).toBe(500);
  } finally {
    await db.execute(sql`alter table users drop constraint essai_echec`);
  }
  expect(await reste()).toEqual([1, true]);
  await remove(c).expect(204);
  expect(await reste()).toEqual([0, false]);
});
