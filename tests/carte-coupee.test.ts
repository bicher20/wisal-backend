import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { academyCourses, academyRegistrations, academySessions, creditPackOrders, creditTransactions, listingPromotions, paymentEvents, payments, promotionOrders, supplyOrders, supplyVariants } from '../src/db/schema.js';
import { computeHash } from '../src/modules/payments/cmi.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import { app, resetDb, staffAgent } from './helpers.js';

/**
 * Paiement par carte coupé (CMI_ENABLED absent ou faux, le réglage de production) : refusé partout, même si chaque rubrique l'a activé dans ses
 * réglages et si les clés sont là. Création, reprise, rappel de la banque, retour du navigateur, affichage. Aucune banque n'est appelée.
 */
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table payment_events, payments, credit_pack_orders, promotion_orders, supply_order_events, supply_order_items, supply_orders, supply_cart_items, supply_carts, supply_variants, supply_products, supply_shipping_cities cascade`);
});
afterEach(() => void (env.CMI_ENABLED = true));

async function scene() {
  const boss = await staffAgent('sara@wisal.ma', 'super_admin');
  await setSetting(db, 'supply.checkout', { cod: true, cmi: true, quoteValidityDays: 15 }, boss.id);
  await setSetting(db, 'academy.payments', { online: true, waitlistPayHours: 24 }, boss.id);
  await setSetting(db, 'credits.packs', [{ key: 'starter', label: 'Découverte', credits: 10, priceMad: 200 }], boss.id);
  await setSetting(db, 'promotions.offers', [{ key: 'semaine', label: '7 jours', days: 7, priceMad: 250, priority: 5 }], boss.id);
  await boss.post('/api/admin/supply/products', { name: 'Gants nitrile', status: 'active', variants: [{ sku: 'GN-M', label: 'M', priceCents: 8000, stock: 20 }] }).expect(201);
  await boss.post('/api/admin/supply/shipping-cities', { city: 'Casablanca', feeCents: 3000 }).expect(201);
  const [variante] = await db.select().from(supplyVariants);
  const [cours] = await db.insert(academyCourses).values({ slug: 'cours-payant', title: 'Cours payant', summary: 'Résumé', description: 'Description', theme: 'implantologie', format: 'in_person', status: 'published', publishedAt: new Date(), createdById: boss.id } as never).returning();
  const [session] = await db.insert(academySessions).values({ courseId: cours!.id, startsAt: new Date(Date.now() + 10 * DAY), endsAt: new Date(Date.now() + 11 * DAY), city: 'Rabat', capacity: 5, price: 1500 } as never).returning();
  const [elearning] = await db.insert(academyCourses).values({ slug: 'cours-en-ligne', title: 'Cours en ligne', summary: 'Résumé', description: 'Description', theme: 'implantologie', format: 'elearning', elearningPrice: 900, elearningUrl: 'https://exemple.ma/cours', status: 'published', publishedAt: new Date(), createdById: boss.id } as never).returning();
  const dr = await account('dr.amal@example.ma');
  const annonce = await makeListing(dr.id);
  const panier = () => dr.post('/api/supply/cart/items', { variantId: variante!.id, qty: 2 }).expect(200);
  const actes = {
    commande: () => dr.post('/api/supply/checkout', { firstName: 'Amal', lastName: 'Bennani', email: 'dr.amal@example.ma', phone: '06 61 23 45 67', address: '12 rue des Orangers', city: 'Casablanca', paymentMethod: 'cmi', acceptTerms: true }),
    formation: () => dr.post(`/api/academy/sessions/${session!.id}/register`, {}),
    enLigne: () => dr.post(`/api/academy/courses/${elearning!.id}/enroll`, {}),
    credits: () => dr.post('/api/payments/credit-packs', { packKey: 'starter' }),
    une: () => dr.post(`/api/promotions/listings/${annonce.id}/buy`, { offerKey: 'semaine' }),
  };
  return { boss, dr, panier, actes };
}
const couper = () => void (env.CMI_ENABLED = false);
/** Formulaire de la banque : son adresse, ou un montant signé. */
const FORMULAIRE = /est3Dgate|"trantype"|"okUrl"/i;

it('aucun achat ne crée de paiement, aucune réponse ne porte le formulaire de la banque, aucun écran ne propose la carte', async () => {
  const s = await scene();
  couper();
  await s.panier();
  for (const nom of ['commande', 'credits', 'une'] as const) {
    const r = await s.actes[nom]();
    expect([nom, r.status, r.body.code]).toEqual([nom, 503, 'CARD_PAYMENT_UNAVAILABLE']);
  }
  // Formation : inscription reçue, à régler auprès de l'organisme, jamais « en attente de paiement »
  for (const nom of ['formation', 'enLigne'] as const) {
    const r = await s.actes[nom]();
    expect([nom, r.status, r.body.status, r.body.payment ?? null, FORMULAIRE.test(JSON.stringify(r.body))]).toEqual([nom, 201, 'confirmed', null, false]);
  }
  expect(await db.select().from(payments)).toEqual([]);
  expect(await db.select().from(supplyOrders)).toEqual([]);
  expect(await db.select().from(creditPackOrders)).toEqual([]);
  expect(await db.select().from(promotionOrders)).toEqual([]);
  expect((await db.select().from(supplyVariants))[0]!.stock).toBe(20);
  // Le panier attend toujours : la personne peut choisir le paiement à la livraison
  expect((await s.dr.get('/api/supply/cart')).body.items).toHaveLength(1);

  expect((await s.dr.get('/api/supply/meta')).body.paymentMethods).toEqual({ cod: true, cmi: false });
  expect((await s.dr.get('/api/credits')).body.cardPayment).toBe(false);
  expect((await s.dr.get('/api/promotions/offers')).body.cardPayment).toBe(false);
  for (const slug of ['cours-payant', 'cours-en-ligne']) expect((await s.dr.get(`/api/academy/courses/${slug}`)).body.cardPayment).toBe(false);
});

it('coupé avec des paiements en cours : reprise refusée, rappel approuvé refusé, retour « ok » sans effet, rien n’est livré', async () => {
  const s = await scene();
  await s.panier();
  const refs: string[] = [];
  const ids: Record<string, string> = {};
  for (const [nom, acte] of Object.entries(s.actes)) {
    const r = await acte();
    expect(r.status, `${nom} ${r.text}`).toBe(201);
    refs.push((r.body.reference ?? r.body.payment.reference) as string);
    ids[nom] = (r.body.order?.code ?? r.body.id) as string;
  }
  expect(await db.select().from(payments)).toHaveLength(5);
  const soldeAvant = (await db.select().from(creditTransactions)).length;
  const boutons = async () => [(await s.dr.get(`/api/supply/orders/${ids.commande}`)).body.canPay, ...(await s.dr.get('/api/academy/my-registrations')).body.items.map((i: { canPay: boolean }) => i.canPay)];
  expect(await boutons()).toEqual([true, true, true]);
  couper();
  expect(await boutons()).toEqual([false, false, false]);

  for (const chemin of [`/api/supply/orders/${ids.commande}/pay`, `/api/academy/registrations/${ids.formation}/pay`]) {
    const r = await s.dr.post(chemin, {});
    expect([chemin, r.status, r.body.code]).toEqual([chemin, 503, 'CARD_PAYMENT_UNAVAILABLE']);
  }
  for (const p of await db.select().from(payments)) {
    const champs = { oid: p.reference, amount: (p.amountCents / 100).toFixed(2), currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: 'T1', clientid: '600000000' };
    const corps = { ...champs, HASH: computeHash(champs, process.env.CMI_STORE_KEY!) };
    expect((await request(app).post('/api/payments/cmi/callback').type('form').send(corps)).text).toBe('FAILURE');
    expect((await request(app).post('/api/payments/cmi/ok').type('form').send(corps)).status).toBe(303);
    expect((await s.dr.get(`/api/payments/status/${p.reference}`)).body.status).toBe('created');
  }
  expect((await db.select().from(payments)).map((p) => [p.status, p.paidAt])).toEqual(refs.map(() => ['created', null]));
  expect((await db.select().from(paymentEvents)).filter((e) => e.source === 'callback').map((e) => e.outcome)).toEqual(refs.map(() => 'closed'));
  expect((await db.select().from(academyRegistrations)).map((r) => r.status)).toEqual(['pending_payment', 'pending_payment']);
  expect(await db.select().from(listingPromotions)).toEqual([]);
  expect(await db.select().from(creditTransactions)).toHaveLength(soldeAvant);
  expect((await db.select().from(supplyOrders))[0]!.paymentState).toBe('pending');
});

it('remboursement constaté deux fois en même temps : une seule reprise de crédits ; un rappel approuvé arrivé après ne recapture rien', async () => {
  const s = await scene();
  const r = await s.actes.credits();
  const [p] = await db.select().from(payments);
  const champs = { oid: r.body.reference as string, amount: '200.00', currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: 'T1', clientid: '600000000' };
  const rappel = async () => (await request(app).post('/api/payments/cmi/callback').type('form').send({ ...champs, HASH: computeHash(champs, process.env.CMI_STORE_KEY!) })).text;
  expect(await rappel()).toBe('ACTION=POSTAUTH');
  const solde = async () => (await s.dr.get('/api/credits')).body.balance as number;
  const avant = await solde();
  const rendre = () => s.boss.post(`/api/admin/payments/${p!.id}/refund`, { note: 'Remboursé dans l’espace marchand.' });
  expect((await Promise.all([rendre(), rendre(), rendre()])).map((x) => x.status).sort()).toEqual([200, 409, 409]);
  expect(await solde()).toBe(avant - 10);
  expect(await rappel()).toBe('FAILURE');
  expect([await solde(), (await db.select().from(payments))[0]!.status]).toEqual([avant - 10, 'refunded']);
});
