import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, documentAccessLogs, documents, labProfiles, listings, memberships, organizations, projectForwards, proProfiles, users } from '../src/db/schema.js';
import { signedLink, storeDocument } from '../src/modules/documents/documents.service.js';
import { acceptPros, flushOutbox, joinOrg, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * Pièces privées autres que les CV : une adresse signée déjà reçue ne vaut plus rien dès que l'accès est retiré (CONF-07, décision du
 * 26/12/2026). `flushOutbox` n'est volontairement pas appelé après le retrait : la file des droits peut être en retard.
 */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const consultations = async () => (await db.select().from(documentAccessLogs)).length;
const send = (ag: Ag, method: 'delete' | 'put', url: string, body?: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body ?? {});
/** Demande un lien, l'ouvre une fois (preuve qu'il marche) et le rend. */
async function lien(ag: Ag, url: string): Promise<string> {
  const r = await ag.get(url);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect((await ag.get(r.body.url)).status).toBe(200);
  return r.body.url as string;
}

describe('adresse signée : le droit est relu à l’ouverture', () => {
  it('dossier de cession : accès fermé par le cédant, puis annonce retirée ; le cédant garde sa pièce', async () => {
    const cedant = await registeredAgent({ email: 'cedant@example.ma' });
    const [paul, lea] = [await registeredAgent({ email: 'paul@example.ma', accountType: 'buyer', organizationName: undefined }), await registeredAgent({ email: 'lea@example.ma', accountType: 'buyer', organizationName: undefined })];
    const l = (await cedant.post('/api/transfer/my-listings', { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.', city: 'Rabat', price: 1_200_000, details: { chairs: 2, premises: 'lease', reason: 'retirement', priceVisible: false } })).body as { id: string };
    await db.update(listings).set({ status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }).where(eq(listings.id, l.id));
    await db.insert(accessRequests).values(await Promise.all(['paul@example.ma', 'lea@example.ma'].map(async (e) => ({ listingId: l.id, buyerId: await userId(e), message: 'Projet d’installation à Rabat.', ndaVersion: 'essai', ndaAcceptedAt: new Date(), status: 'approved' }) as typeof accessRequests.$inferInsert)));
    const doc = await storeDocument(db, { contextType: 'data_room', contextId: l.id, buffer: pdf, originalName: 'bilan.pdf', uploadedById: await userId('cedant@example.ma') });
    const url = `/api/transfer/documents/${doc.id}/link`;
    const [p, e, c] = [await lien(paul, url), await lien(lea, url), await lien(cedant, url)];

    await db.update(accessRequests).set({ status: 'declined', revokedAt: new Date() }).where(eq(accessRequests.buyerId, await userId('paul@example.ma')));
    const avant = await consultations();
    expect((await paul.get(p)).status).toBe(403);
    expect(await consultations(), 'un refus n’est pas une consultation').toBe(avant);
    expect((await lea.get(e)).status).toBe(200);

    await cedant.post(`/api/transfer/my-listings/${l.id}/archive`).expect(200);
    expect((await lea.get(e)).status).toBe(403);
    expect((await cedant.get(c)).status).toBe(200);
  });

  it('financement : commercial à qui la demande est retirée ; le demandeur garde sa pièce', async () => {
    const dr = await registeredAgent();
    const { FINANCE_OBJECTS, SITUATIONS } = await import('../src/modules/finance/finance.schema.js');
    const dem = await dr.post('/api/finance/requests', { object: Object.keys(FINANCE_OBJECTS)[0], amount: 300_000, situation: Object.keys(SITUATIONS)[0], city: 'Casablanca' });
    expect(dem.status, JSON.stringify(dem.body)).toBe(201);
    const id = dem.body.id as string;
    const doc = await storeDocument(db, { contextType: 'lead', contextId: id, buffer: pdf, originalName: 'bilan.pdf', uploadedById: await userId('dr.amal@example.ma') });
    const url = `/api/finance/documents/${doc.id}/link`;
    const moi = await lien(dr, url);
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const lui = await lien(sales as unknown as Ag, url);
    const chef = await staffAgent('sara@wisal.ma', 'super_admin');
    await send(chef as unknown as Ag, 'put', `/api/admin/staff/${sales.id}/access`, { relations: ['editor'], roleIds: [] }).then((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300));
    await flushOutbox(); // droit d'équipe : tenu par OpenFGA seul
    expect((await sales.get(lui)).status).toBeGreaterThanOrEqual(401);
    // Session peut-être fermée par le changement de droits : même refus avec une adresse signée au nom d'un compte sans droit
    const autre = await registeredAgent({ email: 'autre@example.ma', organizationName: 'Autre cabinet' });
    expect((await autre.get(signedLink(doc.id, await userId('autre@example.ma')).url)).status).toBe(403);
    expect((await dr.get(moi)).status).toBe(200);
  });

  it('projet : accord retiré par le praticien, puis fiche suspendue ; le praticien garde sa pièce', async () => {
    const pro = await registeredAgent({ email: 'archi@example.ma' });
    const fiche = (await pro.post('/api/pros/me/profiles', { organizationName: 'Atelier Concept', rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] })).body as { id: string };
    await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, fiche.id));
    await flushOutbox();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    const projet = (await dr.post('/api/projects', { rubric: 'design', city: 'Casablanca', message: 'Deux fauteuils à aménager.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] } })).body.id as string;
    const piece = await dr.a.post(`/api/projects/mine/${projet}/documents`).set('X-CSRF-Token', dr.csrf).attach('file', pdf, 'plan.pdf');
    await sales.post(`/api/admin/designbuild/projects/${projet}/forward`, { profileIds: [fiche.id] }).expect(201);
    await acceptPros(projet);
    const url = `/api/projects/documents/${piece.body.id}/link`;
    const [moi, lui] = [await lien(dr, url), await lien(pro, url)];
    const [f] = await db.select().from(projectForwards);
    await send(dr, 'delete', `/api/projects/mine/${projet}/professionals/${f!.id}/consent`).expect(204);
    expect((await pro.get(lui)).status).toBe(404);
    await acceptPros(projet);
    expect((await pro.get(lui)).status).toBe(200);
    await db.update(proProfiles).set({ status: 'suspended' }).where(eq(proProfiles.id, fiche.id));
    expect((await pro.get(lui)).status).toBe(404);
    expect((await dr.get(moi)).status).toBe(200);
  });

  it('laboratoire : membre retiré de la structure ; le praticien garde la pièce', async () => {
    const labo = await registeredAgent({ email: 'labo@atlas.ma', accountType: 'lab', organizationName: 'Laboratoire Atlas' });
    const orgId = (await labo.get('/api/auth/me')).body.organizations[0].id as string;
    await db.update(organizations).set({ verificationStatus: 'approved' }).where(eq(organizations.id, orgId));
    await db.insert(labProfiles).values({ organizationId: orgId, slug: 'labo-atlas', description: 'Prothèse dentaire.', workTypes: ['couronne'], materials: ['zircone'], published: true });
    const karim = await registeredAgent({ email: 'karim@example.ma', organizationName: 'Cabinet Karim' });
    await joinOrg(orgId, 'karim@example.ma', 'member');
    await flushOutbox();
    const dr = await registeredAgent();
    const bon = (await dr.post('/api/lab/orders', { labOrganizationId: orgId, patientRef: 'AB-0142', workType: 'couronne', teeth: [16], material: 'zircone', shadeSystem: 'vita_classical', shade: 'A2', dueDate: null, notes: '' })).body.id as string;
    await flushOutbox();
    const piece = await dr.a.post(`/api/lab/orders/${bon}/files`).set('X-CSRF-Token', dr.csrf).attach('file', pdf, 'photo.pdf');
    const url = `/api/lab/files/${piece.body.id}/link`;
    const [moi, lui, chef] = [await lien(dr, url), await lien(karim, url), await lien(labo, url)];
    const kid = await userId('karim@example.ma');
    await send(labo, 'delete', `/api/account/organizations/${orgId}/members/${kid}`).expect(204);
    expect(await db.select().from(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, kid)))).toEqual([]);
    expect((await karim.get(lui)).status).toBe(403);
    expect((await labo.get(chef)).status).toBe(200);
    expect((await dr.get(moi)).status).toBe(200);
  });

  it('type de pièce inconnu : refusé, même à qui l’a déposée', async () => {
    const dr = await registeredAgent();
    const id = await userId('dr.amal@example.ma');
    const doc = await storeDocument(db, { contextType: 'dossier_nouveau', contextId: randomUUID(), buffer: pdf, originalName: 'x.pdf', uploadedById: id });
    expect((await dr.get(signedLink(doc.id, id).url)).status).toBe(404);
    expect(await db.select().from(documents)).toHaveLength(1);
  });
});
