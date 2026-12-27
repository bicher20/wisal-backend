/**
 * Lot B2 : commande Fournitures et paiement carte (ordre des verrous paiement → commande, un seul débit), stock, codes
 * promo, crédits. Les courses sont jouées sur de vraies connexions : `verrouTenu` tient une ligne dans une transaction
 * à part, attend que la requête testée soit réellement bloquée, puis continue. Tout est borné dans le temps.
 */
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, creditPackOrders, creditTransactions, payments, staffNotifications, supplyOrders, supplyPromoCodes, supplyVariants, users } from '../src/db/schema.js';
import { computeHash } from '../src/modules/payments/cmi.js';
import { expireAbandonedPayments, suitesDuPaiement } from '../src/modules/payments/payments.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { redis } from '../src/shared/jobs/redis.js';
import { agent, app, registeredAgent, resetDb, staffAgent, verrouTenu } from './helpers.js';

const STORE_KEY = 'CLE_MAGASIN_TEST';

beforeEach(async () => {
  await resetDb();
  await db.execute(
    sql`truncate table payment_events, payments, credit_pack_orders, supply_promo_usages, supply_order_events, supply_order_items, supply_orders, supply_cart_items, supply_carts, supply_price_tiers, supply_variants, supply_products, supply_promo_codes, supply_shipping_cities restart identity cascade`,
  );
});

afterEach(() => vi.restoreAllMocks());

type Staff = Awaited<ReturnType<typeof staffAgent>>;
const EMAIL = 'salma@example.ma';
const buyer = (over: Record<string, unknown> = {}) => ({ firstName: 'Salma', lastName: 'Idrissi', email: EMAIL, phone: '06 61 23 45 67', address: '12 rue des Orangers, Maârif', city: 'Casablanca', paymentMethod: 'cod', acceptTerms: true, ...over });

async function shop(sales: Staff) {
  const p = await sales.post('/api/admin/supply/products', {
    name: 'Gants nitrile sans poudre',
    status: 'active',
    variants: [
      { sku: 'GN-M', label: 'Taille M', priceCents: 8000, stock: 20 },
      { sku: 'GN-L', label: 'Taille L', priceCents: 8000, stock: 20 },
    ],
  });
  expect(p.status).toBe(201);
  await sales.post('/api/admin/supply/shipping-cities', { city: 'Casablanca', feeCents: 3000 }).expect(201);
  const vs = await db.select().from(supplyVariants).where(eq(supplyVariants.productId, p.body.id));
  // m < l par identifiant : l'ordre de verrouillage attendu
  const [m, l] = vs.map((v) => v.id).sort();
  return { m: m!, l: l! };
}
const stockOf = async (id: string) => (await db.select().from(supplyVariants).where(eq(supplyVariants.id, id)))[0]!.stock;

/** Panier d'un visiteur ; renvoie de quoi le valider (plusieurs fois au besoin). */
async function cart(items: { variantId: string; qty: number }[]) {
  const g = await agent();
  let token = '';
  for (const it of items) {
    const r = await g.a.post('/api/supply/cart/items').set('X-CSRF-Token', g.csrf).set(token ? { 'X-Cart-Token': token } : {}).send(it);
    expect(r.status).toBe(200);
    token ||= r.body.cartToken;
  }
  return (over: Record<string, unknown> = {}) => g.a.post('/api/supply/checkout').set('X-CSRF-Token', g.csrf).set('X-Cart-Token', token).send(buyer(over)).then((r) => r);
}
async function cardOrder(variantId: string, over: Record<string, unknown> = {}) {
  const res = await (await cart([{ variantId, qty: 2 }]))({ paymentMethod: 'cmi', ...over });
  expect(res.status).toBe(201);
  return { code: res.body.order.code as string, reference: res.body.payment.reference as string, amount: (res.body.order.totalCents / 100).toFixed(2) };
}
const refundAlerts = async (reference: string) => (await db.select().from(staffNotifications)).filter((n) => n.title.includes(reference));
const orderOf = async (code: string) => (await db.select().from(supplyOrders).where(eq(supplyOrders.code, code)))[0]!;
const paymentOf = async (reference: string) => (await db.select().from(payments).where(eq(payments.reference, reference)))[0]!;

const signed = (f: Record<string, string>) => ({ ...f, HASH: computeHash(f, STORE_KEY) });
const callback = (f: Record<string, string>) => request(app).post('/api/payments/cmi/callback').type('form').send(signed(f)).then((r) => r);
const approve = (reference: string, amount: string) => callback({ oid: reference, amount, currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: `T${reference.slice(-6)}`, clientid: '600000000' });
const decline = (reference: string, amount: string) => callback({ oid: reference, amount, currency: '504', ProcReturnCode: '51', Response: 'Declined' });
async function visitor() {
  const g = await agent();
  return { pay: (code: string) => g.post(`/api/supply/orders/${code}/pay`, { email: EMAIL }).then((r) => r), cancel: (code: string) => g.post(`/api/supply/orders/${code}/cancel`, { email: EMAIL }).then((r) => r) };
}
const POSTAUTH = 'ACTION=POSTAUTH';

describe('Commande carte : un seul débit (A02-1, A02-2, A02-3)', () => {
  it('commande annulée par le client ou par l’équipe : le rappel approuvé qui suit n’est pas capturé', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const s = await shop(sales);
    const v = await visitor();
    const a = await cardOrder(s.m);
    expect((await v.cancel(a.code)).status).toBe(200);
    const b = await cardOrder(s.m, { email: 'b@example.ma' });
    expect((await sales.post(`/api/admin/supply/orders/${b.code}/status`, { status: 'cancelled' })).status).toBe(200);
    for (const o of [a, b]) {
      expect((await approve(o.reference, o.amount)).text).toBe('FAILURE');
      expect((await paymentOf(o.reference)).status).toBe('cancelled');
      expect(await orderOf(o.code)).toMatchObject({ status: 'cancelled', paymentState: 'failed', stockReleased: true });
    }
    expect(await stockOf(s.m)).toBe(20);
  });

  it('« payer à nouveau » remplace le paiement ouvert : deux rappels approuvés, une seule capture', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const o = await cardOrder(s.m);
    const again = await (await visitor()).pay(o.code);
    expect(again.status).toBe(200);
    expect((await approve(o.reference, o.amount)).text).toBe('FAILURE');
    expect((await approve(again.body.reference, o.amount)).text).toBe(POSTAUTH);
    const all = await db.select().from(payments);
    expect(all.filter((p) => p.status === 'paid').map((p) => p.reference)).toEqual([again.body.reference]);
    expect(await orderOf(o.code)).toMatchObject({ status: 'confirmed', paymentState: 'paid' });
  });

  it('nouvel essai accepté après un refus de carte', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const o = await cardOrder(s.m);
    expect((await decline(o.reference, o.amount)).text).toBe('FAILURE');
    const again = await (await visitor()).pay(o.code);
    expect(again.status).toBe(200);
    // Le premier refus arrive une seconde fois (retour du navigateur) : la commande peut rester « refusée », le paiement en cours reste valable
    await db.update(supplyOrders).set({ paymentState: 'failed' }).where(eq(supplyOrders.code, o.code));
    expect((await approve(again.body.reference, o.amount)).text).toBe(POSTAUTH);
    expect(await orderOf(o.code)).toMatchObject({ status: 'confirmed', paymentState: 'paid' });
  });

  it('l’expiration d’un ancien paiement n’annule pas la commande tant qu’un autre est en cours', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const o = await cardOrder(s.m);
    const again = await (await visitor()).pay(o.code);
    // Deux paiements ouverts : situation d'avant A02-2, encore présente en base au déploiement
    await db.update(payments).set({ status: 'created', expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.reference, o.reference));
    expect(await expireAbandonedPayments(db)).toBe(1);
    expect(await orderOf(o.code)).toMatchObject({ status: 'pending', stockReleased: false });
    expect(await stockOf(s.m)).toBe(18);
    expect((await approve(again.body.reference, o.amount)).text).toBe(POSTAUTH);
  });

  it('rien n’est capturé pour une commande annulée ou déjà payée, même si un paiement est resté ouvert', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const o = await cardOrder(s.m);
    await db.update(supplyOrders).set({ status: 'cancelled', stockReleased: true }).where(eq(supplyOrders.code, o.code));
    expect((await approve(o.reference, o.amount)).text).toBe('FAILURE');
    expect(await paymentOf(o.reference)).toMatchObject({ status: 'failed', failureReason: 'not_capturable' });
    const b = await cardOrder(s.m);
    await db.update(supplyOrders).set({ status: 'confirmed', paymentState: 'paid' }).where(eq(supplyOrders.code, b.code));
    expect((await approve(b.reference, b.amount)).text).toBe('FAILURE');
  });

  it('commande débitée deux fois par le passé : rembourser le paiement en trop laisse la commande payée', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const o = await cardOrder(s.m);
    expect((await approve(o.reference, o.amount)).text).toBe(POSTAUTH);
    const { id: _id, reference: _r, ...first } = await paymentOf(o.reference);
    const [dup] = await db.insert(payments).values({ ...first, reference: 'WPDOUBLE1234' }).returning();
    expect((await boss.post(`/api/admin/payments/${dup!.id}/refund`, { note: 'Débité deux fois' })).body.status).toBe('refunded');
    expect(await orderOf(o.code)).toMatchObject({ status: 'confirmed', paymentState: 'paid' });
    const p = await paymentOf(o.reference);
    await boss.post(`/api/admin/payments/${p.id}/refund`, { note: 'Retour complet' }).expect(200);
    expect((await orderOf(o.code)).paymentState).toBe('refunded');
  });
});

describe('Commande carte : concurrence réelle', () => {
  it('annulation et nouvel essai attendent le paiement avant de verrouiller la commande (pas d’interblocage avec la banque)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const s = await shop(sales);
    const v = await visitor();
    const actions: ((code: string) => Promise<{ status: number }>)[] = [v.cancel, v.pay, (code) => sales.post(`/api/admin/supply/orders/${code}/status`, { status: 'cancelled' }).then((r) => r)];
    for (const act of actions) {
      const o = await cardOrder(s.m);
      const { id } = await orderOf(o.code);
      // Rappel de la banque joué à la main : il tient le paiement, puis verrouille la commande
      const res = await verrouTenu(
        (c) => c.query('select 1 from payments where reference = $1 for update', [o.reference]),
        () => act(o.code),
        (c) => c.query('select 1 from supply_orders where id = $1 for update', [id]),
      );
      expect(res.status).toBe(200);
    }
  });

  it('rappel bancaire contre annulation : capturée, elle est signalée à rembourser ; sinon elle n’est pas débitée', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const v = await visitor();
    for (let i = 0; i < 8; i++) {
      const o = await cardOrder(s.m);
      // Départ alterné : la banque d'abord, puis le client d'abord
      let cb, cancel;
      if (i % 2) [cb, cancel] = await Promise.all([approve(o.reference, o.amount), v.cancel(o.code)]);
      else [cancel, cb] = await Promise.all([v.cancel(o.code), approve(o.reference, o.amount)]);
      expect(cancel.status).toBe(200);
      const captured = cb.text === POSTAUTH;
      expect(await orderOf(o.code)).toMatchObject({ status: 'cancelled', paymentState: captured ? 'paid' : 'failed', stockReleased: true });
      expect((await paymentOf(o.reference)).status).toBe(captured ? 'paid' : 'cancelled');
      expect(await refundAlerts(o.reference)).toHaveLength(captured ? 1 : 0);
    }
  });

  it('nouvel essai contre expiration, puis deux nouveaux essais ensemble : jamais d’erreur ni de double capture', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const v = await visitor();
    for (let i = 0; i < 6; i++) {
      const o = await cardOrder(s.m);
      await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.reference, o.reference));
      const [pay] = await Promise.all([v.pay(o.code), expireAbandonedPayments(db)]);
      expect([200, 409]).toContain(pay.status);
      const order = await orderOf(o.code);
      if (pay.status === 409) {
        expect(order).toMatchObject({ status: 'cancelled', stockReleased: true });
        continue;
      }
      expect(order).toMatchObject({ status: 'pending', stockReleased: false });
      const [x, y] = await Promise.all([v.pay(o.code), v.pay(o.code)]);
      expect([x.status, y.status]).toEqual([200, 200]);
      const texts = [];
      for (const ref of [o.reference, pay.body.reference, x.body.reference, y.body.reference]) texts.push((await approve(ref, o.amount)).text);
      expect(texts.filter((t) => t === POSTAUTH)).toHaveLength(1);
    }
  });
});

describe('Commande : stock, panier, codes promo', () => {
  it('refus de carte sans nouvel essai : commande annulée après le délai, stock et code promo rendus (A02-4)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const s = await shop(sales);
    await sales.post('/api/admin/supply/promos', { code: 'UNIQUE', kind: 'fixed', value: 1000, maxUses: 1 }).expect(201);
    const o = await cardOrder(s.m, { promoCode: 'UNIQUE' });
    await decline(o.reference, o.amount);
    await expireAbandonedPayments(db);
    expect((await orderOf(o.code)).status).toBe('pending'); // le délai court encore
    await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.reference, o.reference));
    await expireAbandonedPayments(db);
    expect(await orderOf(o.code)).toMatchObject({ status: 'cancelled', paymentState: 'failed', stockReleased: true });
    expect(await stockOf(s.m)).toBe(20);
    expect((await db.select().from(supplyPromoCodes))[0]!.usedCount).toBe(0);
    await cardOrder(s.m, { promoCode: 'UNIQUE' }); // de nouveau utilisable par le même client
  });

  it('un panier validé deux fois en même temps donne une seule commande (A02-5)', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const checkout = await cart([{ variantId: s.m, qty: 2 }]);
    // La réservation du stock est retenue : les deux envois sont en cours en même temps
    const [a, b] = await verrouTenu(
      (c) => c.query('select 1 from supply_variants where id = $1 for update', [s.m]),
      () => Promise.all([checkout(), checkout()]),
      undefined,
      2,
    );
    expect([a.status, b.status].sort()).toEqual([201, 400]);
    expect([a, b].find((r) => r.status === 400)!.body.code).toBe('CART_EMPTY');
    expect(await db.select().from(supplyOrders)).toHaveLength(1);
    expect(await stockOf(s.m)).toBe(18);
  });

  it('code à usage unique envoyé deux fois en même temps : 409 lisible, pas d’erreur 500 (A02-15)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const s = await shop(sales);
    await sales.post('/api/admin/supply/promos', { code: 'BIENVENUE', kind: 'percent', value: 10 }).expect(201);
    const [c1, c2] = [await cart([{ variantId: s.m, qty: 1 }]), await cart([{ variantId: s.l, qty: 1 }])];
    const [a, b] = await verrouTenu(
      (c) => c.query('select 1 from supply_promo_codes for update'),
      () => Promise.all([c1({ promoCode: 'BIENVENUE' }), c2({ promoCode: 'BIENVENUE' })]),
      undefined,
      2,
    );
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)!.body).toMatchObject({ code: 'PROMO_ALREADY_USED', message: 'Vous avez déjà utilisé ce code promo.' });
  });

  it('référence (SKU) déjà prise à la modification d’une variante : 409 (A02-15)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const s = await shop(sales);
    const [m] = await db.select().from(supplyVariants).where(eq(supplyVariants.id, s.m));
    const r = await sales.a.patch(`/api/admin/supply/variants/${s.l}`).set('X-CSRF-Token', sales.csrf).send({ sku: m!.sku });
    expect([r.status, r.body.code]).toEqual([409, 'SKU_TAKEN']);
  });

  it('articles réservés toujours dans le même ordre : deux paniers croisés ne se bloquent pas (A02-16)', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const checkout = await cart([{ variantId: s.l, qty: 1 }, { variantId: s.m, qty: 1 }]);
    // L'autre commande tient « m » puis demande « l » : la nôtre ne doit pas déjà tenir « l »
    const res = await verrouTenu(
      (c) => c.query('select 1 from supply_variants where id = $1 for update', [s.m]),
      () => checkout(),
      (c) => c.query('select 1 from supply_variants where id = $1 for update', [s.l]),
    );
    expect(res.status).toBe(201);
  });

  it('commande remboursée : ne part plus, l’annulation rend le stock ; commande payée annulée : remboursement signalé à l’équipe (A02-9)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const s = await shop(sales);
    const o = await cardOrder(s.m);
    await approve(o.reference, o.amount);
    await boss.post(`/api/admin/payments/${(await paymentOf(o.reference)).id}/refund`, { note: 'Client remboursé' }).expect(200);
    const ship = await sales.post(`/api/admin/supply/orders/${o.code}/status`, { status: 'shipped' });
    expect([ship.status, ship.body.code]).toEqual([409, 'ORDER_REFUNDED']);
    await sales.post(`/api/admin/supply/orders/${o.code}/status`, { status: 'cancelled' }).expect(200);
    expect(await stockOf(s.m)).toBe(20);
    const about = async (reference: string) => (await db.select().from(staffNotifications)).filter((n) => n.title.includes(reference));
    expect(await about(o.reference)).toHaveLength(0); // déjà remboursée : rien à faire

    const paid = await cardOrder(s.m);
    await approve(paid.reference, paid.amount);
    await sales.post(`/api/admin/supply/orders/${paid.code}/status`, { status: 'cancelled' }).expect(200);
    const [alert] = await about(paid.reference);
    expect(alert).toMatchObject({ link: '/paiements' });
    expect(alert!.summary).toContain(paid.code);
  });
});

describe('Annulation et remboursement avant ou après expédition (A02-6)', () => {
  it('avant expédition : le client annule sa commande payée ; stock rendu, remboursement signalé dans la même transaction', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const g = await agent();
    const o = await cardOrder(s.m);
    await approve(o.reference, o.amount);
    expect((await g.get(`/api/supply/orders/${o.code}?email=${EMAIL}`)).body.canCancel).toBe(true);
    // Alerte impossible à écrire : rien n'est annulé
    await db.execute(sql`create or replace function test_refus() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`);
    await db.execute(sql`create trigger test_refus before insert on staff_notifications for each row execute function test_refus()`);
    try {
      expect((await g.post(`/api/supply/orders/${o.code}/cancel`, { email: EMAIL })).status).toBe(500);
    } finally {
      await db.execute(sql`drop trigger test_refus on staff_notifications`);
    }
    expect(await orderOf(o.code)).toMatchObject({ status: 'confirmed', stockReleased: false });
    const res = await g.post(`/api/supply/orders/${o.code}/cancel`, { email: EMAIL });
    expect(res.body).toMatchObject({ status: 'cancelled', paymentState: 'paid', canCancel: false });
    expect(await stockOf(s.m)).toBe(20);
    expect(await refundAlerts(o.reference)).toHaveLength(1);
    expect((await g.post(`/api/supply/orders/${o.code}/cancel`, { email: EMAIL })).body.code).toBe('CANNOT_CANCEL');
    expect(await stockOf(s.m)).toBe(20);
  });

  it('après expédition : le remboursement ne change ni le statut ni le stock ; l’équipe remet en stock une seule fois', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const editor = await staffAgent('lina@wisal.ma', 'editor');
    const s = await shop(sales);
    await sales.post('/api/admin/supply/promos', { code: 'UNIQUE', kind: 'fixed', value: 1000, maxUses: 1 }).expect(201);
    const o = await cardOrder(s.m, { promoCode: 'UNIQUE' });
    await approve(o.reference, o.amount);
    const restock = (who: Staff) => who.post(`/api/admin/supply/orders/${o.code}/restock`, { note: 'Retour contrôlé' }).then((r) => r);
    expect((await restock(sales)).body.code).toBe('NOT_SHIPPED');
    await sales.post(`/api/admin/supply/orders/${o.code}/status`, { status: 'shipped' }).expect(200);
    const v = await visitor();
    expect((await v.cancel(o.code)).body.code).toBe('CANNOT_CANCEL');
    await boss.post(`/api/admin/payments/${(await paymentOf(o.reference)).id}/refund`, { note: 'Retour accepté' }).expect(200);
    expect(await orderOf(o.code)).toMatchObject({ status: 'shipped', paymentState: 'refunded', stockReleased: false });
    expect(await stockOf(s.m)).toBe(18);
    await sales.post(`/api/admin/supply/orders/${o.code}/status`, { status: 'delivered' }).expect(200);
    expect((await sales.get(`/api/admin/supply/orders/${o.code}`)).body.canRestock).toBe(true);

    expect((await restock(editor)).status).toBe(403);
    const both = await Promise.all([restock(sales), restock(sales)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('ALREADY_RESTOCKED');
    expect(both.find((r) => r.status === 200)!.body).toMatchObject({ status: 'delivered', paymentState: 'refunded', canRestock: false });
    expect(await stockOf(s.m)).toBe(20);
    // Le code promo a bien servi : il n'est pas rendu
    expect((await db.select().from(supplyPromoCodes))[0]!.usedCount).toBe(1);
    expect((await db.select().from(auditLogs)).filter((a) => a.action === 'supply.order_restocked')).toHaveLength(1);
  });

  it('commande à la livraison déjà confirmée, annulée par le client : l’équipe est prévenue ; pas encore confirmée : non', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const s = await shop(sales);
    const v = await visitor();
    const commander = async () => (await (await cart([{ variantId: s.m, qty: 1 }]))()).body.order.code as string;
    const alertes = async (code: string) => (await db.select().from(staffNotifications)).filter((n) => n.title.includes(code) && n.title.includes('annulée'));
    const [neuve, prete] = [await commander(), await commander()];
    await sales.post(`/api/admin/supply/orders/${prete}/status`, { status: 'confirmed' }).expect(200);
    for (const code of [neuve, prete]) expect((await v.cancel(code)).status).toBe(200);
    expect(await alertes(neuve)).toHaveLength(0);
    expect(await alertes(prete)).toEqual([expect.objectContaining({ link: '/supply/commandes' })]);
  });

  it('commande annulée entre la capture et ses suites : pas de « Commande reçue » ni de demande au CRM', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const o = await cardOrder(s.m);
    await approve(o.reference, o.amount);
    expect((await (await visitor()).cancel(o.code)).status).toBe(200);
    devOutbox.length = 0;
    await suitesDuPaiement(db, await paymentOf(o.reference));
    expect(devOutbox.map((m) => m.subject)).toEqual([]);
  });

  it('colis refusé et remis en stock : la commande ne peut plus passer « livrée »', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const s = await shop(sales);
    const code = (await (await cart([{ variantId: s.m, qty: 1 }]))()).body.order.code as string;
    const statut = (status: string) => sales.post(`/api/admin/supply/orders/${code}/status`, { status }).then((r) => r);
    for (const st of ['confirmed', 'shipped']) expect((await statut(st)).status).toBe(200);
    await sales.post(`/api/admin/supply/orders/${code}/restock`, { note: 'Colis refusé' }).expect(200);
    const res = await statut('delivered');
    expect([res.status, res.body.code]).toEqual([409, 'ORDER_RESTOCKED']);
    expect(await orderOf(code)).toMatchObject({ status: 'shipped', paymentState: 'unpaid' });
  });

  it('commandes que la libération automatique doit épargner', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const cod = (await (await cart([{ variantId: s.m, qty: 1 }]))()).body.order.code as string;
    const [paid, refunded, open, dead] = [await cardOrder(s.m), await cardOrder(s.m), await cardOrder(s.m), await cardOrder(s.m)];
    for (const o of [paid, refunded]) expect((await approve(o.reference, o.amount)).text).toBe(POSTAUTH);
    await boss.post(`/api/admin/payments/${(await paymentOf(refunded.reference)).id}/refund`, { note: 'Geste commercial' }).expect(200);
    // Encore payables : un paiement ouvert, et un refus dont le délai court toujours
    const retry = await cardOrder(s.m);
    await decline(retry.reference, retry.amount);
    await decline(dead.reference, dead.amount);
    for (const o of [paid, refunded, dead]) await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.reference, o.reference));
    await expireAbandonedPayments(db);
    const states = await Promise.all([cod, paid.code, refunded.code, open.code, retry.code, dead.code].map(async (c) => (await orderOf(c)).status));
    expect(states).toEqual(['pending', 'confirmed', 'confirmed', 'pending', 'pending', 'cancelled']);
    expect(await stockOf(s.m)).toBe(20 - 1 - 4 * 2);
  });

  it('une erreur sur un paiement expiré n’arrête pas les suivants', async () => {
    const s = await shop(await staffAgent('karim@wisal.ma', 'sales'));
    const [bad, good] = [await cardOrder(s.m), await cardOrder(s.l)];
    await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) });
    const { id } = await orderOf(bad.code);
    await db.execute(sql.raw(`create or replace function test_refus() returns trigger language plpgsql as $$ begin if new.id = '${id}' then raise exception 'panne simulée'; end if; return new; end $$`));
    await db.execute(sql`create trigger test_refus before update on supply_orders for each row execute function test_refus()`);
    try {
      expect(await expireAbandonedPayments(db)).toBe(1);
    } finally {
      await db.execute(sql`drop trigger test_refus on supply_orders`);
    }
    expect((await orderOf(good.code)).status).toBe('cancelled');
    expect((await orderOf(bad.code)).status).toBe('pending');
    expect(await expireAbandonedPayments(db)).toBe(1); // repris au passage suivant
  });
});

describe('Crédits', () => {
  const userId = async () => (await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma')))[0]!.id;
  const balance = async (id: string) => (await db.select().from(creditTransactions).where(eq(creditTransactions.userId, id))).reduce((n, t) => n + t.amount, 0);

  it('pack remboursé : les crédits restants sont repris une seule fois, jamais sous zéro ; les crédits dépensés sont signalés (A02-8)', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const dr = await registeredAgent();
    const id = await userId();
    await setSetting(db, 'credits.packs', [{ key: 'pro', label: 'Pro', credits: 20, priceMad: 300 }], boss.id);
    const buy = async () => {
      const r = await dr.post('/api/payments/credit-packs', { packKey: 'pro' });
      expect((await approve(r.body.reference, '300.00')).text).toBe(POSTAUTH);
      return (await paymentOf(r.body.reference)).id;
    };
    const first = await buy();
    expect(await balance(id)).toBe(30);
    const r1 = await boss.post(`/api/admin/payments/${first}/refund`, { note: 'Demande sous 14 jours' });
    expect(r1.body).toMatchObject({ status: 'refunded', refundDetails: { creditsTaken: 20, creditsMissing: 0 } });
    expect(await balance(id)).toBe(10);
    expect((await db.select().from(creditTransactions)).find((t) => t.amount === -20)?.reason).toBe('refund');
    expect((await boss.post(`/api/admin/payments/${first}/refund`, { note: 'Deuxième clic' })).status).toBe(409);
    expect(await balance(id)).toBe(10);

    const second = await buy();
    await db.insert(creditTransactions).values({ userId: id, amount: -23, reason: 'spend', referenceId: 'cv:test' });
    const r2 = await boss.post(`/api/admin/payments/${second}/refund`, { note: 'Geste commercial' });
    expect(r2.body.refundDetails).toEqual({ creditsTaken: 7, creditsMissing: 13 });
    expect(await balance(id)).toBe(0);
    expect((await db.select().from(creditPackOrders)).map((o) => o.status)).toEqual(['refunded', 'refunded']);
  });

  it('pack remboursé : les crédits offerts sont réputés consommés en premier', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const dr = await registeredAgent();
    const id = await userId();
    await setSetting(db, 'credits.packs', [{ key: 'pro', label: 'Pro', credits: 20, priceMad: 300 }], boss.id);
    // 5 offerts + 20 achetés ; [dépensés, repris, solde final]
    for (const [spent, taken, left] of [[3, 20, 2], [8, 17, 0]] as const) {
      await db.delete(creditTransactions).where(eq(creditTransactions.userId, id));
      await db.insert(creditTransactions).values({ userId: id, amount: 5, reason: 'admin_adjustment', referenceId: `offerts:${spent}` });
      const r = await dr.post('/api/payments/credit-packs', { packKey: 'pro' });
      expect((await approve(r.body.reference, '300.00')).text).toBe(POSTAUTH);
      await db.insert(creditTransactions).values({ userId: id, amount: -spent, reason: 'spend', referenceId: `cv:${spent}` });
      const refund = await boss.post(`/api/admin/payments/${(await paymentOf(r.body.reference)).id}/refund`, { note: 'Rétractation' });
      expect(refund.body.refundDetails).toEqual({ creditsTaken: taken, creditsMissing: 20 - taken });
      expect(await balance(id)).toBe(left);
    }
  });

  it('Redis figé : la demande de crédits aboutit quand même, prise et libération du verrou bornées dans le temps', async () => {
    const dr = await registeredAgent();
    const fige = () => new Promise<never>(() => undefined);
    const [set, del] = [vi.spyOn(redis, 'set').mockImplementation(fige as never), vi.spyOn(redis, 'eval').mockImplementation(fige as never)];
    const post = () => Promise.race([dr.post('/api/credits/request', { message: 'Bonjour' }).then((r) => r), new Promise<null>((r) => setTimeout(() => r(null), 15_000))]);
    expect((await post())?.status).toBe(201);
    expect([set.mock.calls.length, del.mock.calls.length]).toEqual([1, 1]);
    expect((await post())?.body.code).toBe('REQUEST_PENDING'); // le contrôle en base reste actif
  });

  it('retrait par l’équipe pendant une dépense : le solde ne devient jamais négatif (A02-17)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await registeredAgent();
    const id = await userId();
    expect(await balance(id)).toBe(10);
    const res = await verrouTenu(
      (c) => c.query('select 1 from users where id = $1 for update', [id]),
      () => sales.post(`/api/admin/credits/${id}`, { amount: -10, channel: 'email', note: 'Erreur de saisie' }).then((r) => r),
      (c) => c.query(`insert into credit_transactions (user_id, amount, reason, reference_id) values ($1, -10, 'spend', 'cv:concurrent')`, [id]),
    );
    expect(res.body.code).toBe('NEGATIVE_BALANCE');
    expect(await balance(id)).toBe(0);
  });

  it('une seule demande de crédits ouverte, même envoyée plusieurs fois en même temps (A02-17)', async () => {
    const dr = await registeredAgent();
    const rs = await Promise.all(Array.from({ length: 4 }, () => dr.post('/api/credits/request', { message: 'Bonjour' }).then((r) => r)));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.body.code === 'REQUEST_PENDING')).toHaveLength(3);
  });
});
