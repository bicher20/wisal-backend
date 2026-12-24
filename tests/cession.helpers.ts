import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { accessRequests, leads, leadStages, listings, memberships, users } from '../src/db/schema.js';
import { enqueueTuples, orgRef, userRef } from '../src/modules/authz/authz.service.js';
import { flushOutbox, registeredAgent, staffAgent } from './helpers.js';

export type Ag = Awaited<ReturnType<typeof registeredAgent>>;
export const D = 86_400_000;
export const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
export const send = (ag: Ag, method: 'patch' | 'delete', url: string, body?: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body ?? {});
export const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
export const sale = { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder', description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.', city: 'Rabat', price: 1_200_000, details: { chairs: 2 } };
export const URL = '/api/transfer/my-listings';

/** Karim administre le cabinet d'Amal ; `own` : il a aussi le sien. */
export async function equipe(own = false) {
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
export async function rattachee(own = false) {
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
