import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { creditTransactions, payments, supplyOrders, supplyVariants, users } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { computeHash, verifyHash } from '../src/modules/payments/cmi.js';
import { amountToCents, expireAbandonedPayments } from '../src/modules/payments/payments.service.js';
import { cityKey, promoDiscount, totals, unitPrice } from '../src/modules/supply/supply.pricing.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { agent, app, registeredAgent, resetDb, staffAgent } from './helpers.js';

const STORE_KEY = 'CLE_MAGASIN_TEST';

async function resetSupply() {
  await db.execute(
    sql`truncate table payment_events, payments, credit_pack_orders, supply_promo_usages, supply_order_events, supply_order_items, supply_orders, supply_cart_items, supply_carts, supply_reviews, supply_wishlist, supply_quotes, supply_flash_sale_products, supply_flash_sales, supply_price_tiers, supply_variants, supply_product_images, supply_products, supply_promo_codes, supply_shipping_cities restart identity cascade`,
  );
  // Catégories Fournitures : termes de la taxonomie (#50)
  await db.execute(sql`delete from taxonomy_terms where scheme = 'supply.category' and parent_id is not null`);
  await db.execute(sql`delete from taxonomy_terms where scheme = 'supply.category'`);
}

beforeEach(async () => {
  await resetDb();
  await resetSupply();
});

type Staff = Awaited<ReturnType<typeof staffAgent>>;

/** Catalogue minimal : 1 produit, 2 variantes (dont une avec palier), tarifs de livraison. */
async function seedShop(sales: Staff, opts: { stock?: number } = {}) {
  const cat = await sales.post('/api/admin/supply/categories', { name: 'Gants et protection' });
  expect(cat.status).toBe(201);
  const p = await sales.post('/api/admin/supply/products', {
    name: 'Gants nitrile sans poudre',
    brand: 'Protek',
    description: '<p>Boîte de 100 gants.</p><script>alert(1)</script>',
    categoryId: cat.body.id,
    status: 'active',
    variants: [
      { sku: 'GN-M', label: 'Taille M', priceCents: 8000, stock: opts.stock ?? 50, tiers: [{ minQty: 10, unitPriceCents: 7000 }] },
      { sku: 'GN-L', label: 'Taille L', priceCents: 8000, stock: 5 },
    ],
  });
  expect(p.status).toBe(201);
  await sales.post('/api/admin/supply/shipping-cities', { city: 'Casablanca', feeCents: 3000 });
  await sales.post('/api/admin/supply/shipping-cities', { city: 'Fès', feeCents: 5000 });
  const detail = await request(app).get(`/api/supply/products/${p.body.slug}`);
  return { slug: p.body.slug as string, productId: p.body.id as string, m: detail.body.variants[0].id as string, l: detail.body.variants[1].id as string };
}

const buyer = (over: Record<string, unknown> = {}) => ({
  firstName: 'Salma',
  lastName: 'Idrissi',
  email: 'salma@example.ma',
  phone: '06 61 23 45 67',
  address: '12 rue des Orangers, Maârif',
  city: 'Casablanca',
  paymentMethod: 'cod',
  acceptTerms: true,
  ...over,
});

/** Visiteur : ajoute au panier (jeton renvoyé par l'API) puis commande. */
async function guestCheckout(items: { variantId: string; qty: number }[], over: Record<string, unknown> = {}) {
  const g = await agent();
  let token = '';
  for (const it of items) {
    const r = await g.a.post('/api/supply/cart/items').set('X-CSRF-Token', g.csrf).set(token ? { 'X-Cart-Token': token } : {}).send(it);
    expect(r.status).toBe(200);
    token ||= r.body.cartToken;
  }
  const res = await g.a.post('/api/supply/checkout').set('X-CSRF-Token', g.csrf).set('X-Cart-Token', token).send(buyer(over));
  return { g, token, res };
}

/** Faux rappel du CMI, signé comme le fait la banque. */
function signedCallback(fields: Record<string, string>, key = STORE_KEY) {
  const p = { ...fields };
  p.HASH = computeHash(p, key);
  return p;
}
const cmiPost = (path: string, params: Record<string, string>) => request(app).post(`/api/payments/cmi/${path}`).type('form').send(params);

describe('CMI : signature', () => {
  it('le hash vérifie les champs signés et refuse toute modification ou une autre clé', () => {
    const p = { clientid: '600000000', amount: '120.00', oid: 'WPX1', ProcReturnCode: '00', Response: 'Approved', rnd: 'abc' };
    const signed = { ...p, HASH: computeHash(p, STORE_KEY) };
    expect(verifyHash(signed, STORE_KEY)).toBe(true);
    expect(verifyHash({ ...signed, amount: '1.00' }, STORE_KEY)).toBe(false);
    expect(verifyHash(signed, 'AUTRE_CLE')).toBe(false);
    expect(verifyHash(p as Record<string, string>, STORE_KEY)).toBe(false);
    // Le CMI renvoie parfois des valeurs encodées en entités HTML : elles sont décodées avant vérification
    const withEntity = { a: "l'adresse", b: '1' };
    expect(verifyHash({ a: 'l&#39;adresse', b: '1', hash: computeHash(withEntity, STORE_KEY) }, STORE_KEY)).toBe(true);
  });

  it('montants convertis en centimes sans arrondi flottant', () => {
    expect(amountToCents('123.40')).toBe(12340);
    expect(amountToCents('0.1')).toBe(10);
    expect(amountToCents('19')).toBe(1900);
    expect(amountToCents('1e3')).toBeNull();
    expect(amountToCents('-5')).toBeNull();
  });
});

describe('Supply : calculs de prix', () => {
  it('paliers, vente flash, remise et livraison gratuite', () => {
    expect(unitPrice(8000, 1, [{ minQty: 10, unitPriceCents: 7000 }], null)).toBe(8000);
    expect(unitPrice(8000, 10, [{ minQty: 10, unitPriceCents: 7000 }], null)).toBe(7000);
    expect(unitPrice(8000, 10, [{ minQty: 10, unitPriceCents: 7000 }], 20)).toBe(6400); // la vente flash l'emporte si plus avantageuse
    expect(promoDiscount(10000, { kind: 'percent', value: 10, minSubtotalCents: 0 })).toBe(1000);
    expect(promoDiscount(10000, { kind: 'fixed', value: 50000, minSubtotalCents: 0 })).toBe(10000); // jamais plus que le sous-total
    expect(promoDiscount(10000, { kind: 'fixed', value: 500, minSubtotalCents: 20000 })).toBe(0);
    expect(totals([{ unitPriceCents: 50000, qty: 2 }], null, 3000, 90000)).toEqual({ subtotalCents: 100000, discountCents: 0, shippingCents: 0, totalCents: 100000 });
    expect(totals([{ unitPriceCents: 8000, qty: 1 }], null, 3000, 90000).totalCents).toBe(11000);
    expect(cityKey('  FÈS ')).toBe(cityKey('fes'));
  });
});

describe('Supply : boutique', () => {
  it('commande sans compte, paiement à la livraison : prix recalculés, stock réservé, accès par code + email seulement', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const shop = await seedShop(sales);
    const meta = await request(app).get('/api/supply/meta');
    expect(meta.body.paymentMethods).toEqual({ cod: true, cmi: true });

    const cat = await request(app).get('/api/supply/products?q=nitrile');
    expect(cat.body.items[0]).toMatchObject({ name: 'Gants nitrile sans poudre', priceFromCents: 8000, inStock: true });
    const detail = await request(app).get(`/api/supply/products/${shop.slug}`);
    expect(detail.body.description).not.toContain('<script>');

    const { res } = await guestCheckout([{ variantId: shop.m, qty: 10 }], { city: 'casablanca' });
    expect(res.status).toBe(201);
    const o = res.body.order;
    // 10 × 70 MAD (palier) = 700 MAD, sous le seuil de livraison gratuite (900 MAD) → livraison Casablanca 30 MAD
    expect(o).toMatchObject({ status: 'pending', paymentMethod: 'cod', paymentState: 'unpaid', subtotalCents: 70000, shippingCents: 3000, totalCents: 73000 });
    expect(res.body.payment).toBeNull();
    const [v] = await db.select().from(supplyVariants).where(eq(supplyVariants.id, shop.m));
    expect(v!.stock).toBe(40);
    expect(devOutbox.some((m) => m.to === 'salma@example.ma' && m.subject.includes(o.code))).toBe(true);
    // admin-13 : un seul e-mail à l'acheteur (plus d'accusé « demande reçue » du lead CRM en plus de « Commande reçue »)
    expect(devOutbox.filter((m) => m.to === 'salma@example.ma')).toHaveLength(1);

    // Accès invité : bon email → OK ; autre email ou sans email → introuvable (pas d'énumération)
    expect((await request(app).get(`/api/supply/orders/${o.code}?email=SALMA@example.ma`)).status).toBe(200);
    expect((await request(app).get(`/api/supply/orders/${o.code}?email=autre@example.ma`)).status).toBe(404);
    expect((await request(app).get(`/api/supply/orders/${o.code}`)).status).toBe(404);
    // Un autre compte connecté ne voit pas la commande (IDOR)
    const other = await registeredAgent({ email: 'autre@example.ma' });
    expect((await other.get(`/api/supply/orders/${o.code}`)).status).toBe(404);
    const pdf = await request(app).get(`/api/supply/orders/${o.code}/recu.pdf?email=salma@example.ma`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    // Lead CRM pour l'appel de confirmation
    const crm = await sales.get('/api/admin/crm/leads?rubric=supply');
    expect(crm.body.items?.[0]?.reference ?? crm.body.items?.length).toBeTruthy();

    // Suivi : confirmée → expédiée → livrée (paiement à la livraison encaissé)
    const bad = await sales.post(`/api/admin/supply/orders/${o.code}/status`, { status: 'shipped' });
    expect(bad.body.code).toBe('INVALID_TRANSITION');
    // admin-07 : libellés du dictionnaire (« statut.commande »), jamais les codes d'état
    expect(bad.body.message).toBe('Passage de « En attente » à « Expédiée » impossible.');
    await sales.post(`/api/admin/supply/orders/${o.code}/status`, { status: 'confirmed' }).expect(200);
    await sales.post(`/api/admin/supply/orders/${o.code}/status`, { status: 'shipped', trackingNumber: 'AMANA-123' }).expect(200);
    const done = await sales.post(`/api/admin/supply/orders/${o.code}/status`, { status: 'delivered' });
    expect(done.body).toMatchObject({ status: 'delivered', paymentState: 'paid' });
  });

  it('le prix envoyé par le navigateur est ignoré et un article épuisé bloque la commande', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const shop = await seedShop(sales);
    const g = await agent();
    const add = await g.a.post('/api/supply/cart/items').set('X-CSRF-Token', g.csrf).send({ variantId: shop.l, qty: 1, priceCents: 1 });
    expect(add.status).toBe(400); // champ inconnu refusé (schéma strict)
    const r = await g.a.post('/api/supply/cart/items').set('X-CSRF-Token', g.csrf).send({ variantId: shop.l, qty: 50 });
    expect(r.body.items[0]).toMatchObject({ qty: 5, unitPriceCents: 8000 }); // plafonné au stock
    await db.update(supplyVariants).set({ stock: 0 }).where(eq(supplyVariants.id, shop.l));
    const res = await g.a.post('/api/supply/checkout').set('X-CSRF-Token', g.csrf).set('X-Cart-Token', r.body.cartToken).send(buyer());
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('OUT_OF_STOCK');
  });

  it('jamais de survente : commandes simultanées sur les dernières unités', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const shop = await seedShop(sales);
    await db.update(supplyVariants).set({ stock: 3 }).where(eq(supplyVariants.id, shop.l));
    const carts = [];
    for (let i = 0; i < 6; i++) {
      const g = await agent();
      const r = await g.a.post('/api/supply/cart/items').set('X-CSRF-Token', g.csrf).send({ variantId: shop.l, qty: 1 });
      carts.push({ g, token: r.body.cartToken as string, i });
    }
    const results = await Promise.all(carts.map(({ g, token, i }) => g.a.post('/api/supply/checkout').set('X-CSRF-Token', g.csrf).set('X-Cart-Token', token).send(buyer({ email: `client${i}@example.ma` }))));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'OUT_OF_STOCK')).toBe(true);
    const [v] = await db.select().from(supplyVariants).where(eq(supplyVariants.id, shop.l));
    expect(v!.stock).toBe(0);
  });

  it('codes promo : minimum d’achat, une fois par client, plafond d’utilisations ; livraison par ville', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const shop = await seedShop(sales);
    await sales.post('/api/admin/supply/promos', { code: 'bienvenue10', kind: 'percent', value: 10, minSubtotalCents: 15000, maxUses: 2 }).expect(201);
    const small = await guestCheckout([{ variantId: shop.m, qty: 1 }], { promoCode: 'BIENVENUE10' });
    expect(small.res.body.code).toBe('PROMO_MIN_SUBTOTAL');
    const ok = await guestCheckout([{ variantId: shop.m, qty: 2 }], { promoCode: 'bienvenue10', city: 'Fès' });
    expect(ok.res.status).toBe(201);
    expect(ok.res.body.order).toMatchObject({ subtotalCents: 16000, discountCents: 1600, shippingCents: 5000, totalCents: 19400, promoCode: 'BIENVENUE10' });
    const again = await guestCheckout([{ variantId: shop.m, qty: 2 }], { promoCode: 'BIENVENUE10' });
    expect(again.res.body.code).toBe('PROMO_ALREADY_USED');
    await guestCheckout([{ variantId: shop.m, qty: 2 }], { promoCode: 'BIENVENUE10', email: 'b@example.ma' });
    const third = await guestCheckout([{ variantId: shop.m, qty: 2 }], { promoCode: 'BIENVENUE10', email: 'c@example.ma' });
    expect(third.res.body.code).toBe('PROMO_EXHAUSTED');
    // Ville non listée : tarif par défaut ; livraison refusée si aucun tarif par défaut
    await setSetting(db, 'supply.shipping', { freeThresholdCents: 90000, defaultFeeCents: null }, sales.id);
    const far = await guestCheckout([{ variantId: shop.m, qty: 1 }], { city: 'Dakhla', email: 'd@example.ma' });
    expect(far.res.body.code).toBe('CITY_NOT_SERVED');
  });

  it('annulation par le client : stock et code promo rendus', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const shop = await seedShop(sales);
    const { res } = await guestCheckout([{ variantId: shop.l, qty: 2 }]);
    const cancel = await request(app).post(`/api/supply/orders/${res.body.order.code}/cancel`).send({ email: 'salma@example.ma' });
    expect(cancel.status).toBe(403); // CSRF obligatoire
    const g = await agent();
    const ok = await g.post(`/api/supply/orders/${res.body.order.code}/cancel`, { email: 'salma@example.ma' });
    expect(ok.body.status).toBe('cancelled');
    const [v] = await db.select().from(supplyVariants).where(eq(supplyVariants.id, shop.l));
    expect(v!.stock).toBe(5);
    expect((await g.post(`/api/supply/orders/${res.body.order.code}/cancel`, { email: 'salma@example.ma' })).body.code).toBe('CANNOT_CANCEL');
  });

  it('panier visiteur fusionné à la connexion, liste d’envies, avis réservé aux clients livrés, devis PDF', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const shop = await seedShop(sales);
    const g = await agent();
    const r = await g.a.post('/api/supply/cart/items').set('X-CSRF-Token', g.csrf).send({ variantId: shop.m, qty: 3 });
    const dr = await registeredAgent();
    await dr.post('/api/supply/cart/items', { variantId: shop.m, qty: 2 });
    const merged = await dr.post('/api/supply/cart/merge', { token: r.body.cartToken });
    expect(merged.body.items[0].qty).toBe(5);
    expect((await dr.post(`/api/supply/wishlist/${shop.productId}`)).body.wished).toBe(true);
    expect((await dr.get('/api/supply/wishlist')).body.items).toHaveLength(1);
    expect((await dr.post(`/api/supply/products/${shop.slug}/reviews`, { rating: 5 })).status).toBe(403);

    const quote = await dr.post('/api/supply/quotes');
    expect(quote.status).toBe(201);
    const pdf = await dr.get(`/api/supply/quotes/${quote.body.id}/pdf`);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((await registeredAgent({ email: 'x@example.ma' }).then((o) => o.get(`/api/supply/quotes/${quote.body.id}/pdf`))).status).toBe(404);

    const order = await dr.post('/api/supply/checkout', buyer({ email: 'dr.amal@example.ma' }));
    expect(order.status).toBe(201);
    for (const s of ['confirmed', 'shipped', 'delivered']) await sales.post(`/api/admin/supply/orders/${order.body.order.code}/status`, { status: s }).expect(200);
    expect((await dr.post(`/api/supply/products/${shop.slug}/reviews`, { rating: 4, comment: 'Bonne tenue.' })).status).toBe(201);
    expect((await dr.post(`/api/supply/products/${shop.slug}/reviews`, { rating: 5 })).body.code).toBe('ALREADY_REVIEWED');
    expect((await request(app).get(`/api/supply/products/${shop.slug}`)).body.rating).toEqual({ avg: 4, count: 1 });
    expect((await dr.get('/api/supply/orders')).body.items).toHaveLength(1);
  });

  it('administration réservée : client et modérateur refusés', async () => {
    const dr = await registeredAgent();
    expect((await dr.get('/api/admin/supply/orders')).status).toBe(403);
    expect((await dr.post('/api/admin/supply/categories', { name: 'Test' })).status).toBe(403);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/supply/orders')).status).toBe(403);
    expect((await mod.get('/api/admin/payments')).status).toBe(403);
  });
});

describe('Paiement par carte (CMI)', () => {
  async function cmiOrder(sales: Staff, qty = 2) {
    const shop = await seedShop(sales);
    const { res } = await guestCheckout([{ variantId: shop.l, qty }], { paymentMethod: 'cmi' });
    expect(res.status).toBe(201);
    return { shop, order: res.body.order, payment: res.body.payment as { reference: string; form: { action: string; fields: Record<string, string> } } };
  }
  const approved = (reference: string, amount: string, extra: Record<string, string> = {}) =>
    signedCallback({ oid: reference, amount, currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: 'T123', clientid: '600000000', ...extra });

  it('formulaire signé, rappel validé → commande confirmée ; rappel rejoué sans double effet', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { order, payment, shop } = await cmiOrder(sales);
    expect(order).toMatchObject({ paymentMethod: 'cmi', paymentState: 'pending', totalCents: 19000 });
    const f = payment.form.fields;
    expect(f).toMatchObject({ amount: '190.00', currency: '504', oid: payment.reference, trantype: 'PreAuth', callbackUrl: 'http://localhost:4000/api/payments/cmi/callback' });
    expect(verifyHash(f, STORE_KEY)).toBe(true);

    const first = await cmiPost('callback', approved(payment.reference, '190.00'));
    expect(first.text).toBe('ACTION=POSTAUTH');
    const second = await cmiPost('callback', approved(payment.reference, '190.00'));
    expect(second.text).toBe('ACTION=POSTAUTH');
    const o = await request(app).get(`/api/supply/orders/${order.code}?email=salma@example.ma`);
    expect(o.body).toMatchObject({ status: 'confirmed', paymentState: 'paid' });
    expect(o.body.history.filter((h: { note: string }) => h.note === 'Paiement par carte accepté')).toHaveLength(1);
    const st = await request(app).get(`/api/payments/status/${payment.reference}?email=salma@example.ma`);
    expect(st.body).toMatchObject({ status: 'paid', order: { code: order.code } });
    expect((await request(app).get(`/api/payments/status/${payment.reference}`)).status).toBe(404);
    // Stock réservé une seule fois (pas de second décrément au paiement)
    const [v] = await db.select().from(supplyVariants).where(eq(supplyVariants.id, shop.l));
    expect(v!.stock).toBe(3);

    // Retour navigateur : redirige vers la page du site qui relit le statut
    const back = await cmiPost('ok', approved(payment.reference, '190.00'));
    expect(back.status).toBe(303);
    expect(back.headers.location).toBe(`http://localhost:3000/paiement/ok?ref=${payment.reference}`);
  });

  it('rappel falsifié, montant modifié ou référence inconnue : refusés, rien n’est payé', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const fresh = await cmiOrder(sales);
    const forged = signedCallback({ oid: fresh.payment.reference, amount: '190.00', currency: '504', ProcReturnCode: '00', Response: 'Approved' }, 'CLE_DEVINEE');
    expect((await cmiPost('callback', forged)).text).toBe('FAILURE');
    const unsigned = { oid: fresh.payment.reference, amount: '190.00', ProcReturnCode: '00', Response: 'Approved' };
    expect((await cmiPost('callback', unsigned)).text).toBe('FAILURE');
    expect((await cmiPost('callback', approved('WPINCONNU123', '190.00'))).text).toBe('FAILURE');
    const [p] = await db.select().from(payments).where(eq(payments.reference, fresh.payment.reference));
    expect(p!.status).toBe('created');

    // Montant différent (signé mais incohérent) : refus, commande annulée, stock rendu
    const before = (await db.select().from(supplyVariants).where(eq(supplyVariants.id, fresh.shop.l)))[0]!.stock;
    expect((await cmiPost('callback', approved(fresh.payment.reference, '1.00'))).text).toBe('FAILURE');
    const [after] = await db.select().from(supplyVariants).where(eq(supplyVariants.id, fresh.shop.l));
    expect(after!.stock).toBe(before + 2);
    const [o] = await db.select().from(supplyOrders).where(eq(supplyOrders.code, fresh.order.code));
    expect(o).toMatchObject({ status: 'cancelled', paymentState: 'failed' });
  });

  it('refus de la carte puis nouveau paiement ; paiement abandonné → expiré, stock rendu, rappel tardif non capturé', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { order, payment, shop } = await cmiOrder(sales);
    const declined = signedCallback({ oid: payment.reference, amount: '190.00', currency: '504', ProcReturnCode: '51', Response: 'Declined', ErrMsg: 'Fonds insuffisants' });
    expect((await cmiPost('callback', declined)).text).toBe('FAILURE');
    let o = await request(app).get(`/api/supply/orders/${order.code}?email=salma@example.ma`);
    expect(o.body).toMatchObject({ status: 'pending', paymentState: 'failed', canPay: true });

    const g = await agent();
    const retry = await g.post(`/api/supply/orders/${order.code}/pay`, { email: 'salma@example.ma' });
    expect(retry.status).toBe(200);
    expect(retry.body.reference).not.toBe(payment.reference);

    // Abandon : expiration forcée
    await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.reference, retry.body.reference));
    expect(await expireAbandonedPayments(db)).toBe(1);
    o = await request(app).get(`/api/supply/orders/${order.code}?email=salma@example.ma`);
    expect(o.body).toMatchObject({ status: 'cancelled', paymentState: 'failed' });
    const [v] = await db.select().from(supplyVariants).where(eq(supplyVariants.id, shop.l));
    expect(v!.stock).toBe(5);
    expect((await cmiPost('callback', approved(retry.body.reference, '190.00'))).text).toBe('FAILURE');
  });

  it('pack de crédits payé par carte : crédité une seule fois ; remboursement réservé au super administrateur', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    await setSetting(db, 'credits.packs', [{ key: 'pro', label: 'Pro', credits: 20, priceMad: 300 }], sales.id);
    const buy = await dr.post('/api/payments/credit-packs', { packKey: 'pro' });
    expect(buy.status).toBe(201);
    expect(buy.body.form.fields.amount).toBe('300.00');
    expect((await cmiPost('callback', approved(buy.body.reference, '300.00'))).text).toBe('ACTION=POSTAUTH');
    await cmiPost('callback', approved(buy.body.reference, '300.00'));
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    const purchases = await db.select().from(creditTransactions).where(eq(creditTransactions.userId, u!.id));
    expect(purchases.filter((t) => t.reason === 'purchase')).toHaveLength(1);
    expect((await dr.get('/api/credits')).body.balance).toBe(25);

    const [p] = await db.select().from(payments).where(eq(payments.reference, buy.body.reference));
    expect((await sales.post(`/api/admin/payments/${p!.id}/refund`, { note: 'Remboursé dans l’espace CMI' })).status).toBe(403);
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    expect((await boss.post(`/api/admin/payments/${p!.id}/refund`, { note: 'Remboursé dans l’espace CMI' })).body.status).toBe('refunded');
  });
});
