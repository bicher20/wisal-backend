import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leads } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, lastOtpFor, registeredAgent, resetDb, staffAgent, validUser } from './helpers.js';

beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

const jpeg = () => sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 200, g: 190, b: 170 } } }).jpeg().toBuffer();

/** Annonce Immo publiée par un propriétaire, validée par la modération. */
async function publishedListing() {
  const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'proprio@example.ma' });
  const mod = await staffAgent('nadia@wisal.ma', 'moderator');
  const created = await owner.post('/api/immo/my-listings', {
    transaction: 'rent',
    category: 'medical_floor',
    title: 'Plateau médical de 120 m² idéal cabinet dentaire',
    description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
    city: 'Casablanca',
    district: 'Maârif',
    lat: 33.58712,
    lng: -7.63241,
    locationConfirmed: true,
    price: 18000,
    priceUnit: 'month',
    surfaceM2: 120,
    details: { floor: 2 },
  });
  expect(created.status).toBe(201);
  await owner.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(), 'p.jpg').expect(201);
  await owner.post(`/api/immo/my-listings/${created.body.id}/submit`).expect(200);
  await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'approve' }).expect(200);
  return { id: created.body.id as string, owner };
}

const guest = (over: Record<string, unknown> = {}) => ({
  name: 'Yasmine Alaoui',
  email: 'Yasmine.Alaoui@Example.ma',
  phone: '06 61 22 33 44',
  message: 'Bonjour, je souhaite visiter ce plateau cette semaine.',
  partnerConsent: false,
  ...over,
});

describe('contact d’annonce sans compte (invité)', () => {
  it('invité : crée un lead avec ses coordonnées, accusé de réception et alerte équipe avec le contact', async () => {
    const l = await publishedListing();
    const visitor = await agent(); // jeton CSRF sans aucune session
    devOutbox.length = 0;
    const res = await visitor.post(`/api/immo/listings/${l.id}/contact`, guest());
    expect(res.status).toBe(201);
    expect(res.body.lead.reference).toMatch(/^WSL-\d{4}-[A-Z2-9]{6}$/);
    expect(res.body.reference).toBe(res.body.lead.reference);

    const [lead] = await db.select().from(leads);
    expect(lead?.requesterId).toBeNull();
    expect(lead?.guestEmail).toBe('yasmine.alaoui@example.ma');
    expect(lead?.guestPhone).toBe('+212661223344');
    expect(lead?.guestName).toBe('Yasmine Alaoui');

    const ack = devOutbox.find((m) => m.to === 'yasmine.alaoui@example.ma');
    expect(ack?.tag).toBe('guest_lead_ack');
    expect(ack?.text).toContain('/inscription');

    // Le CRM affiche le contact de l'invité
    const sales = await staffAgent('sara@wisal.ma', 'sales');
    const list = await sales.get('/api/admin/crm/leads?q=alaoui');
    expect(list.status).toBe(200);
    expect(list.body.items[0].guest.phone).toBe('+212661223344');
    expect(list.body.items[0].requester).toBeNull();
  });

  it('invité : sans coordonnées valides ni jeton CSRF, la demande est refusée', async () => {
    const l = await publishedListing();
    const visitor = await agent();
    const bad = await visitor.post(`/api/immo/listings/${l.id}/contact`, guest({ phone: '12', email: 'pas-un-email' }));
    expect(bad.status).toBe(400);
    const noCsrf = await visitor.a.post(`/api/immo/listings/${l.id}/contact`).send(guest());
    expect(noCsrf.status).toBe(403);
    expect(await db.select().from(leads)).toHaveLength(0);
  });

  it('invité : le champ piège rempli répond comme un succès sans rien créer', async () => {
    const l = await publishedListing();
    const visitor = await agent();
    const res = await visitor.post(`/api/immo/listings/${l.id}/contact`, guest({ website: 'http://spam.example' }));
    expect(res.status).toBe(202);
    expect(res.body.lead.reference).toMatch(/^WSL-/);
    expect(await db.select().from(leads)).toHaveLength(0);
  });

  it('invité : au-delà de 5 demandes par heure avec le même email, refus 429', async () => {
    const l = await publishedListing();
    const visitor = await agent();
    for (let i = 0; i < 5; i++) {
      expect((await visitor.post(`/api/immo/listings/${l.id}/contact`, guest({ email: 'spam@example.ma' }))).status).toBe(201);
    }
    const blocked = await visitor.post(`/api/immo/listings/${l.id}/contact`, guest({ email: 'spam@example.ma' }));
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('TOO_MANY_REQUESTS');
  });

  it('invité : un email déjà inscrit rattache la demande au compte, sans le révéler', async () => {
    const l = await publishedListing();
    const dr = await registeredAgent({ email: 'dr.karim@example.ma' });
    const visitor = await agent();
    const res = await visitor.post(`/api/immo/listings/${l.id}/contact`, guest({ email: 'dr.karim@example.ma' }));
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['callbackBy', 'lead', 'reference']);
    const [lead] = await db.select().from(leads);
    const me = await dr.get('/api/auth/me');
    expect(lead?.requesterId).toBe(me.body.id);
    const mine = await dr.get('/api/leads/mine');
    expect(mine.body.items).toHaveLength(1);
  });

  it('invité : le compte est retrouvé par l’index des adresses, même enregistré avec des majuscules (PERF)', async () => {
    const l = await publishedListing();
    await registeredAgent({ email: 'yasmine.alaoui@example.ma' });
    const { rows: [compte] } = await db.execute<{ id: string }>(sql`update users set email = 'Yasmine.Alaoui@example.ma' where email = 'yasmine.alaoui@example.ma' returning id`);
    const visitor = await agent();
    expect((await visitor.post(`/api/immo/listings/${l.id}/contact`, guest())).status).toBe(201);
    const [lead] = await db.select().from(leads);
    expect(lead?.requesterId).toBe(compte!.id);
  });

  it('invité : à l’inscription avec le même email, ses demandes rejoignent son espace', async () => {
    const l = await publishedListing();
    const visitor = await agent();
    await visitor.post(`/api/immo/listings/${l.id}/contact`, guest()).expect(201);

    const user = validUser({ email: 'yasmine.alaoui@example.ma' });
    await visitor.post('/api/auth/register', user).expect(202);
    await visitor.post('/api/auth/verify-email', { email: user.email, code: lastOtpFor(user.email as string) }).expect(200);

    const [lead] = await db.select().from(leads);
    const me = await visitor.get('/api/auth/me');
    expect(lead?.requesterId).toBe(me.body.id);
    await flushOutbox(); // relation « requester » écrite dans OpenFGA
    const mine = await visitor.get('/api/leads/mine');
    expect(mine.body.items).toHaveLength(1);
  });

  it('connecté : le parcours reste identique et renvoie la même forme', async () => {
    const l = await publishedListing();
    const dr = await registeredAgent({ email: 'dr.salma@example.ma' });
    const res = await dr.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, est-il possible de visiter samedi ?' });
    expect(res.status).toBe(201);
    expect(res.body.lead.id).toBeTruthy();
    const [lead] = await db.select().from(leads);
    expect(lead?.guestEmail).toBeNull();
    // Un connecté n'a pas besoin de nom ni de téléphone, et un champ inconnu est refusé
    expect((await dr.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour encore une question', name: 'x' })).status).toBe(400);
  });
});
