import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, leads, listingPromotions, listings, payments, promotionOrders, users } from '../src/db/schema.js';
import { computeHash } from '../src/modules/payments/cmi.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { registeredAgent, resetDb } from './helpers.js';
import { lancerApi, mandataireRedis, visiteur, type Mandataire } from './tools/processus.js';

/**
 * Redis arrêté ou bloqué (A09-3, A06-4, A15-4) : la vraie API répond, rien n'est perdu en silence.
 * Redis passe par un mandataire propre à ce test ; le Redis du banc ou de la CI n'est jamais arrêté.
 */
const BORNE_MS = 5000;
let redis: Mandataire;
let api: Awaited<ReturnType<typeof lancerApi>>;

beforeAll(async () => {
  redis = await mandataireRedis();
  api = await lancerApi({ REDIS_URL: redis.url, SITE_REVALIDATE_URL: 'http://127.0.0.1:9/api/revalidate', REVALIDATE_TOKEN: 'r'.repeat(40) });
}, 120_000);
afterAll(async () => {
  await api?.arreter();
  await redis?.fermer();
});
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table payment_events, payments, promotion_orders restart identity cascade`);
});
afterEach(() => redis.retablir());

const demande = (n: number) => ({ rubric: 'transfer', type: 'cession_cabinet', name: 'Yasmine Alaoui', email: `yasmine${n}@example.ma`, phone: '06 61 22 33 44', city: 'Rabat', message: 'Je souhaite céder mon cabinet.', data: {}, partnerConsent: false, source: {} });
const equipe = async () => {
  const dest = { enabled: true, recipients: ['a@wisal.ma', 'b@wisal.ma', 'c@wisal.ma'] };
  await setSetting(db, 'notifications.team', { new_lead: dest, overdue_callback: dest, chat_message: dest, daily_summary: dest }, null as never);
};

const PANNES = [
  ['arrêté', () => redis.couper()],
  ['bloqué (aucune réponse)', async () => redis.figer()],
] as const;

describe.each(PANNES)('Redis %s', (_nom, panne) => {
  it('une demande est enregistrée une fois, la réponse arrive vite, les e-mails restent à envoyer', async () => {
    await equipe();
    const post = await visiteur(api.base);
    await panne();
    const debut = Date.now();
    const res = await post('/api/leads', demande(1));
    const duree = Date.now() - debut;
    expect(res.status, await res.clone().text()).toBe(201);
    expect(duree).toBeLessThan(BORNE_MS);
    expect(await db.select().from(leads)).toHaveLength(1);
    // Accusé du visiteur et alerte de l'équipe : suites indépendantes, toutes au journal, « En file »
    const lignes = await db.select().from(emailDeliveries);
    expect(lignes.map((l) => `${l.template}:${l.status}`).sort()).toEqual(['guest_lead_ack:queued', 'lead_alert:queued', 'lead_alert:queued', 'lead_alert:queued']);
    expect(lignes.every((l) => l.payload !== null)).toBe(true);
  });

  it('le rappel bancaire d’un « À la une » enregistre le paiement et répond (A15-4)', async () => {
    const dr = await registeredAgent();
    const [u] = await db.select().from(users).where(eq(users.email, dr.user.email as string));
    const [l] = await db
      .insert(listings)
      .values({ rubric: 'immo', ownerId: u!.id, transaction: 'rent', category: 'medical_floor', title: 'Plateau médical de 120 m²', slug: `plateau-${Date.now()}`, description: 'Plateau lumineux au 2e étage avec ascenseur.', city: 'Casablanca', status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 60 * 86_400_000), details: {} } as never)
      .returning();
    await setSetting(db, 'promotions.offers', [{ key: 'semaine', label: '7 jours', days: 7, priceMad: 250, priority: 6 }], u!.id);
    const buy = await dr.post(`/api/promotions/listings/${l!.id}/buy`, { offerKey: 'semaine' });
    expect(buy.status, JSON.stringify(buy.body)).toBe(201);
    const champs: Record<string, string> = { oid: buy.body.reference, amount: '250.00', currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: 'T123456', clientid: '600000000' };
    const corps = new URLSearchParams({ ...champs, HASH: computeHash(champs, process.env.CMI_STORE_KEY!) });
    await panne();
    const debut = Date.now();
    const res = await fetch(`${api.base}/api/payments/cmi/callback`, { method: 'POST', body: corps, signal: AbortSignal.timeout(15_000) });
    const duree = Date.now() - debut;
    expect(await res.text()).toBe('ACTION=POSTAUTH');
    expect(duree).toBeLessThan(BORNE_MS);
    expect((await db.select().from(payments))[0]).toMatchObject({ status: 'paid' });
    expect((await db.select().from(promotionOrders))[0]).toMatchObject({ status: 'paid' });
    expect(await db.select().from(listingPromotions)).toHaveLength(1);
  });
});
