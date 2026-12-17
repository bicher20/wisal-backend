import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { newsletterSubscribers, savedSearches } from '../src/db/schema.js';
import { runAlerts } from '../src/modules/alerts/alerts.service.js';
import { unsubscribeToken } from '../src/modules/newsletter/newsletter.routes.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';
import request from 'supertest';
import { app } from './helpers.js';

beforeEach(resetDb);
afterAll(() => rm('./storage-test', { recursive: true, force: true }));
const jpeg = () => sharp({ create: { width: 900, height: 700, channels: 3, background: { r: 200, g: 200, b: 200 } } }).jpeg().toBuffer();

describe('alertes de recherche', () => {
  it('email quand une nouvelle annonce correspond, une seule fois', async () => {
    const dr = await registeredAgent({ email: 'dr.karim@example.ma' });
    const created = await dr.post('/api/alerts', { rubric: 'immo', name: 'Local Casablanca < 20 000', filters: { city: 'Casablanca', maxPrice: 20000, transaction: 'rent' } });
    expect(created.status).toBe(201);
    expect((await dr.post('/api/alerts', { rubric: 'immo', name: 'Mauvais filtre', filters: { transaction: 'leasing-auto' } })).status).toBe(400);
    await db.update(savedSearches).set({ lastNotifiedAt: new Date(Date.now() - 48 * 3600_000) });

    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    for (const [price, city] of [[18000, 'Casablanca'], [30000, 'Casablanca'], [15000, 'Rabat']] as const) {
      const l = await owner.post('/api/immo/my-listings', { transaction: 'rent', category: 'medical_floor', title: `Plateau médical ${city} ${price}`, description: 'Plateau lumineux avec ascenseur, arrivées d’eau, idéal pour un cabinet dentaire de deux fauteuils.', city, price, priceUnit: 'month', surfaceM2: 100 });
      await owner.a.post(`/api/immo/my-listings/${l.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(), 'p.jpg');
      await owner.post(`/api/immo/my-listings/${l.body.id}/submit`);
      await mod.post(`/api/admin/moderation/listings/${l.body.id}/decision`, { decision: 'approve' });
    }
    devOutbox.length = 0;
    expect(await runAlerts(db)).toBe(1);
    const mail = devOutbox.find((m) => m.tag === 'search_alert')!;
    expect(mail.subject).toBe('1 nouvelle annonce pour « Local Casablanca < 20 000 »');
    expect(mail.text).toContain('Plateau médical Casablanca 18000');
    expect(await runAlerts(db)).toBe(0);
  });
});

describe('newsletter', () => {
  it('double opt-in, réponse identique, désinscription signée', async () => {
    const ag = await agent();
    await ag.post('/api/newsletter/subscribe', { email: 'lecteur@example.ma' }).expect(202);
    const [s] = await db.select().from(newsletterSubscribers);
    expect(s?.status).toBe('pending');
    const token = devOutbox.at(-1)!.text.match(/t=([\w-]+)/)![1]!;
    await ag.post('/api/newsletter/confirm', { token }).expect(200);
    expect((await ag.post('/api/newsletter/confirm', { token })).body.code).toBe('INVALID_TOKEN');
    await ag.post('/api/newsletter/subscribe', { email: 'lecteur@example.ma' }).expect(202);
    expect((await ag.post('/api/newsletter/unsubscribe', { email: 'lecteur@example.ma', token: 'x'.repeat(20) })).status).toBe(400);
    await ag.post('/api/newsletter/unsubscribe', { email: 'lecteur@example.ma', token: unsubscribeToken('lecteur@example.ma') }).expect(200);
    const [after] = await db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'lecteur@example.ma'));
    expect(after?.status).toBe('unsubscribed');
  });
});

describe('publicité', () => {
  it('campagne gérée par l’équipe, diffusée sur son emplacement, affichages et clics comptés', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const bad = await editor.post('/api/admin/ads', { advertiserName: 'Fournisseur X', placement: 'listing_sidebar', title: 'Promo autoclaves', href: 'javascript:alert(1)', startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 86400000).toISOString() });
    expect(bad.status).toBe(400);
    const c = await editor.post('/api/admin/ads', { advertiserName: 'Fournisseur X', placement: 'listing_sidebar', title: 'Promo autoclaves', href: 'https://exemple.ma/promo', startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 86400000).toISOString() });
    expect(c.status).toBe(201);
    const served = await request(app).get('/api/ads?placement=listing_sidebar');
    expect(served.body.ad).toMatchObject({ title: 'Promo autoclaves', label: 'Publicité' });
    expect(served.body.ad).not.toHaveProperty('href');
    const click = await request(app).get(served.body.ad.clickUrl);
    expect(click.status).toBe(302);
    expect(click.headers.location).toBe('https://exemple.ma/promo');
    const list = await editor.get('/api/admin/ads');
    expect(list.body.items[0]).toMatchObject({ impressions: 1, clicks: 1 });
    expect((await request(app).get('/api/ads?placement=home_banner')).body.ad).toBeNull();
    const dr = await registeredAgent();
    expect((await dr.post('/api/admin/ads', {})).status).toBe(403);
  });
});
