import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { listingPromotions, listings, payments, promotionOrders, staffNotifications, users } from '../src/db/schema.js';
import { computeHash } from '../src/modules/payments/cmi.js';
import { expireAbandonedPayments } from '../src/modules/payments/payments.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { setListingStatus, trashListing } from '../src/modules/admin-content/admin-content.service.js';
import { app, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** « À la une » : la banque ne débite que si l'annonce peut encore être mise en avant (C-2, controles/B2.md E3). */
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table payment_events, payments, promotion_orders restart identity cascade`);
});

async function achat() {
  const o = await registeredAgent();
  const [u] = await db.select().from(users).where(eq(users.email, o.user.email as string));
  const [l] = await db
    .insert(listings)
    .values({ rubric: 'immo', ownerId: u!.id, transaction: 'rent', category: 'medical_floor', title: 'Plateau médical de 120 m²', slug: `plateau-${Date.now()}`, description: 'Plateau lumineux au 2e étage avec ascenseur.', city: 'Casablanca', status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 60 * 86_400_000), details: {} } as never)
    .returning();
  await setSetting(db, 'promotions.offers', [{ key: 'semaine', label: '7 jours', days: 7, priceMad: 250, priority: 6 }], u!.id);
  const buy = await o.post(`/api/promotions/listings/${l!.id}/buy`, { offerKey: 'semaine' });
  expect(buy.status, JSON.stringify(buy.body)).toBe(201);
  const champs: Record<string, string> = { oid: buy.body.reference, amount: '250.00', currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: 'T1', clientid: '600000000' };
  const rappel = () => request(app).post('/api/payments/cmi/callback').type('form').send({ ...champs, HASH: computeHash(champs, process.env.CMI_STORE_KEY!) });
  return { id: l!.id, rappel };
}
const etat = async () => ({ paiement: (await db.select().from(payments))[0]?.status, commande: (await db.select().from(promotionOrders))[0]?.status, promos: (await db.select().from(listingPromotions)).length });

describe('capture d’une « À la une »', () => {
  it.each(['archived', 'rejected', 'draft', 'expired'] as const)('annonce passée à « %s » pendant le paiement : aucun débit, commande close', async (status) => {
    const a = await achat();
    await db.update(listings).set({ status }).where(eq(listings.id, a.id));
    expect((await a.rappel()).text).not.toBe('ACTION=POSTAUTH');
    expect(await etat()).toEqual({ paiement: 'failed', commande: 'cancelled', promos: 0 });
  });

  it('annonce encore « en ligne » mais échue : aucun débit', async () => {
    const a = await achat();
    await db.update(listings).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(listings.id, a.id));
    expect((await a.rappel()).text).not.toBe('ACTION=POSTAUTH');
    expect(await etat()).toEqual({ paiement: 'failed', commande: 'cancelled', promos: 0 });
  });

  it('annonce supprimée pour de bon : aucun débit', async () => {
    const a = await achat();
    await db.delete(listings).where(eq(listings.id, a.id));
    expect((await a.rappel()).text).not.toBe('ACTION=POSTAUTH');
    expect((await etat()).promos).toBe(0);
  });

  it('annonce modifiée, de nouveau en vérification : payable', async () => {
    const a = await achat();
    await db.update(listings).set({ status: 'pending_review' }).where(eq(listings.id, a.id));
    expect((await a.rappel()).text).toBe('ACTION=POSTAUTH');
    expect(await etat()).toEqual({ paiement: 'paid', commande: 'paid', promos: 1 });
  });

  it('payée pendant une vérification, puis annonce refusée : remboursement à examiner, une seule fois (E9)', async () => {
    const a = await achat();
    await db.update(listings).set({ status: 'pending_review' }).where(eq(listings.id, a.id));
    expect((await a.rappel()).text).toBe('ACTION=POSTAUTH');
    const alertes = async () => (await db.select().from(staffNotifications)).filter((n) => n.link === '/paiements');
    await expireAbandonedPayments(db);
    expect(await alertes()).toHaveLength(0); // la vérification peut encore aboutir
    await db.update(listings).set({ status: 'rejected', rejectionReason: 'Photos non conformes' }).where(eq(listings.id, a.id));
    await expireAbandonedPayments(db);
    await expireAbandonedPayments(db);
    const [p] = await db.select().from(payments);
    expect(await alertes()).toEqual([expect.objectContaining({ title: expect.stringContaining(p!.reference), summary: expect.stringContaining('Plateau médical') })]);
    expect(p!.status).toBe('paid'); // jamais de remboursement automatique
  });

  it('refusée, remise en ligne, puis refusée de nouveau : une alerte par refus (F6)', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const a = await achat();
    expect((await a.rappel()).text).toBe('ACTION=POSTAUTH');
    const alertes = async () => (await db.select().from(staffNotifications)).filter((n) => n.link === '/paiements').length;
    const balayer = async () => {
      for (let i = 0; i < 2; i++) await expireAbandonedPayments(db);
      return alertes();
    };
    await setListingStatus(db, a.id, 'request_changes', 'Photos floues', boss.id);
    expect(await balayer()).toBe(1);
    // Le temps passe entre deux décisions de l'équipe
    await db.update(staffNotifications).set({ createdAt: sql`created_at - interval '1 hour'` });
    await db.update(listings).set({ status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 60 * 86_400_000) }).where(eq(listings.id, a.id));
    expect(await balayer()).toBe(1);
    await setListingStatus(db, a.id, 'request_changes', 'Prix absent', boss.id);
    expect(await balayer()).toBe(2);
  });

  it.each(['corbeille', 'unpublish', 'archive'] as const)('payée, puis annonce retirée par l’équipe (%s) : remboursement à examiner (F6)', async (retrait) => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const a = await achat();
    expect((await a.rappel()).text).toBe('ACTION=POSTAUTH');
    if (retrait === 'corbeille') await trashListing(db, a.id, 'Contenu trompeur', boss.id);
    else await setListingStatus(db, a.id, retrait, undefined, boss.id);
    for (let i = 0; i < 2; i++) await expireAbandonedPayments(db);
    expect((await db.select().from(staffNotifications)).filter((n) => n.link === '/paiements')).toHaveLength(1);
  });

  it('refusée, puis mise à la corbeille sans remise en ligne : une seule alerte (S7)', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const a = await achat();
    expect((await a.rappel()).text).toBe('ACTION=POSTAUTH');
    await setListingStatus(db, a.id, 'request_changes', 'Photos floues', boss.id);
    await expireAbandonedPayments(db);
    await db.update(staffNotifications).set({ createdAt: sql`created_at - interval '2 hours'` });
    await db.update(listings).set({ publishedAt: new Date(Date.now() - 5 * 3600_000) }).where(eq(listings.id, a.id));
    await trashListing(db, a.id, 'Contenu trompeur', boss.id);
    await expireAbandonedPayments(db);
    expect((await db.select().from(staffNotifications)).filter((n) => n.link === '/paiements')).toHaveLength(1);
  });

  it('retirée par l’annonceur lui-même : pas d’alerte (F6)', async () => {
    const a = await achat();
    expect((await a.rappel()).text).toBe('ACTION=POSTAUTH');
    await db.update(listings).set({ status: 'archived' }).where(eq(listings.id, a.id));
    await expireAbandonedPayments(db);
    expect((await db.select().from(staffNotifications)).filter((n) => n.link === '/paiements')).toHaveLength(0);
  });

  it('retrait simultané : le rappel attend la fin du retrait, puis refuse', async () => {
    const a = await achat();
    let reponse: Promise<request.Response>;
    await db.transaction(async (tx) => {
      await tx.update(listings).set({ status: 'archived' }).where(eq(listings.id, a.id));
      reponse = a.rappel().then((r) => r);
      await new Promise((r) => setTimeout(r, 500));
    });
    expect((await reponse!).text).not.toBe('ACTION=POSTAUTH');
    expect((await etat()).paiement).toBe('failed');
  });
});
