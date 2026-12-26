/**
 * Paiements par carte, lot « argent » : signature du CMI (elle ne couvre que les valeurs, pas les noms des champs), réponse de la base
 * coupée, suites d'un paiement interrompues, rappels et gestes simultanés. La base fait foi : une seule écriture financière.
 */
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { creditPackOrders, creditTransactions, leads, listingPromotions, listings, payments, promotionOrders, supplyOrders, supplyVariants, users } from '../src/db/schema.js';
import { computeHash, natCompare } from '../src/modules/payments/cmi.js';
import { expireAbandonedPayments } from '../src/modules/payments/payments.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, app, registeredAgent, resetDb, staffAgent } from './helpers.js';

const STORE_KEY = 'CLE_MAGASIN_TEST';
const POSTAUTH = 'ACTION=POSTAUTH';
const EMAIL = 'salma@example.ma';

beforeEach(async () => {
  await resetDb();
  await db.execute(
    sql`truncate table payment_events, payments, credit_pack_orders, promotion_orders, supply_promo_usages, supply_order_events, supply_order_items, supply_orders, supply_cart_items, supply_carts, supply_price_tiers, supply_variants, supply_products, supply_promo_codes, supply_shipping_cities restart identity cascade`,
  );
});
afterEach(() => vi.restoreAllMocks());

type Champs = Record<string, string>;
const signer = (f: Champs): Champs => ({ ...f, HASH: computeHash(f, STORE_KEY) });
const poster = (chemin: string, f: Champs) => request(app).post(`/api/payments/cmi/${chemin}`).type('form').send(f).then((r) => r);
const accepte = (reference: string, amount: string, over: Champs = {}) => signer({ oid: reference, amount, currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: `T${reference.slice(-6)}`, clientid: '600000000', ...over });
const refuse = (reference: string, amount: string) => accepte(reference, amount, { ProcReturnCode: '51', Response: 'Declined' });
const paiement = async (reference: string) => (await db.select().from(payments).where(eq(payments.reference, reference)))[0]!;
const commande = async (code: string) => (await db.select().from(supplyOrders).where(eq(supplyOrders.code, code)))[0]!;

async function boutique(stock = 100) {
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const p = await sales.post('/api/admin/supply/products', { name: 'Gants nitrile sans poudre', status: 'active', variants: [{ sku: 'GN-M', label: 'Taille M', priceCents: 8000, stock }] });
  expect(p.status).toBe(201);
  await sales.post('/api/admin/supply/shipping-cities', { city: 'Casablanca', feeCents: 3000 }).expect(201);
  return (await db.select().from(supplyVariants).where(eq(supplyVariants.productId, p.body.id)))[0]!.id;
}
async function commander(variantId: string, qty: number, over: Record<string, unknown> = {}) {
  const g = await agent();
  const c = await g.a.post('/api/supply/cart/items').set('X-CSRF-Token', g.csrf).send({ variantId, qty });
  const res = await g.a
    .post('/api/supply/checkout')
    .set('X-CSRF-Token', g.csrf)
    .set('X-Cart-Token', c.body.cartToken)
    .send({ firstName: 'Salma', lastName: 'Idrissi', email: EMAIL, phone: '06 61 23 45 67', address: '12 rue des Orangers', city: 'Casablanca', paymentMethod: 'cmi', acceptTerms: true, ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { code: res.body.order.code as string, reference: res.body.payment.reference as string, champs: res.body.payment.form.fields as Champs, amount: (res.body.order.totalCents / 100).toFixed(2) };
}

/** Renomme des champs signés sans changer l'ordre des valeurs : la signature reste celle d'origine. */
function renommer(origine: Champs, noms: Champs): Champs {
  const hash = origine.hash ?? origine.HASH!;
  const cles = Object.keys(origine).filter((k) => k.toLowerCase() !== 'hash' && k !== 'encoding').sort(natCompare);
  let prefixe = 'a';
  const suite: Champs = { amount: 'b', oid: 'oz', ProcReturnCode: 'q', Response: 's' };
  const faux: Champs = {};
  cles.forEach((k, i) => {
    const nom = noms[k];
    faux[nom ?? `${prefixe}${i}`] = origine[k]!;
    if (nom) prefixe = suite[nom]!;
  });
  return { ...faux, HASH: hash };
}

describe('Signature du CMI : les noms des champs ne sont pas signés', () => {
  it('une petite commande réellement payée ne peut pas en faire passer une grosse pour payée', async () => {
    const v = await boutique();
    const grosse = await commander(v, 50);
    expect(grosse.amount).toBe('4000.00');
    // Coordonnées choisies par le client (le montant n'est plus envoyé tel quel, il est remis ici) : le montant et la référence de l'autre commande
    const petite = await commander(v, 1, { address: grosse.reference });
    // Retour signé par la banque, visible dans le navigateur du client
    const { hash: _h, encoding: _e, ...envoyes } = petite.champs;
    const banque = signer({ ...envoyes, BillToName: '4000', ProcReturnCode: '00', Response: 'Approved', TransId: 'T1' });
    const faux = renommer(banque, { BillToName: 'amount', BillToStreet1: 'oid', ProcReturnCode: 'ProcReturnCode', Response: 'Response' });
    expect((await poster('callback', faux)).text).toBe('FAILURE');
    expect((await paiement(grosse.reference)).status).toBe('created');
    expect(await commande(grosse.code)).toMatchObject({ status: 'pending', paymentState: 'pending' });
    // Référence cachée en entités HTML : même refus
    const vraie = Object.keys(faux).find((k) => faux[k] === petite.reference)!;
    expect((await poster('callback', { ...faux, [vraie]: petite.reference.replace('W', '&#87;') })).text).toBe('FAILURE');
    expect((await paiement(grosse.reference)).status).toBe('created');
  });

  it('le formulaire signé par Wisal ne peut pas servir de rappel « payé », sans aucun paiement', async () => {
    await setSetting(db, 'supply.shipping', { freeThresholdCents: 10_000_000, defaultFeeCents: 3000 } as never, null as never);
    const v = await boutique();
    const cible = await commander(v, 2);
    const appat = await commander(v, 2, { city: cible.reference, address: 'Approved' });
    const { hash: _h, ...champs } = appat.champs;
    const faux = renommer(signer({ ...champs, BillToName: '00' }), { amount: 'amount', BillToCity: 'oid', BillToName: 'ProcReturnCode', BillToStreet1: 'Response' });
    expect((await poster('callback', faux)).text).toBe('FAILURE');
    expect((await paiement(cible.reference)).status).toBe('created');
  });
});

describe('Contre-expertise : même paiement, message détourné ou champs ajoutés par la banque', () => {
  it('rappel avec HASHPARAMSVAL (valeurs collées, sans séparateur) : la vraie référence y est reconnue', async () => {
    const o = await commander(await boutique(), 1);
    const collees = `600000000${o.reference}A1B2C300Approved`;
    const r = await poster('callback', accepte(o.reference, o.amount, { HASHPARAMS: 'clientid:oid:AuthCode:ProcReturnCode:Response:', HASHPARAMSVAL: collees }));
    expect({ banque: r.text, base: (await paiement(o.reference)).status }).toEqual({ banque: POSTAUTH, base: 'paid' });
  });

  it('formulaire renommé avant la banque : aucun autre champ ne peut lui servir de montant', async () => {
    const v = await boutique(500);
    const passes: string[] = [];
    // Le code du pays (504), puis des coordonnées qui se lisent comme un montant
    for (const over of [{}, { firstName: '10', lastName: '..' }, { address: '10 ...' }, { firstName: '1e', lastName: '1..' }]) {
      const o = await commander(v, 50, over);
      const { hash, encoding: _e, ...champs } = o.champs;
      const cles = Object.keys(champs).sort(natCompare);
      for (const cible of cles.slice(1, cles.indexOf('clientid')).filter((k) => Number.isFinite(Number(champs[k]!.replaceAll(' ', ''))))) {
        // Le client renomme : la banque lit un petit montant et ne trouve plus l'adresse du rappel
        const versBanque: Champs = {};
        cles.forEach((k, i) => (versBanque[k === cible ? 'amount' : i < cles.indexOf(cible) ? `a${i}` : k === 'callbackUrl' ? 'callbackX' : k] = champs[k]!));
        expect(computeHash(versBanque, STORE_KEY)).toBe(hash);
        const retour = signer({ ...versBanque, ProcReturnCode: '00', Response: 'Approved', TransId: 'T1' });
        // Retour signé, visible dans le navigateur : les vrais noms sont remis, puis il est posté comme un rappel
        const faux: Champs = { ...champs, ProcReturnCode: '00', Response: 'Approved', TransId: 'T1', HASH: retour.HASH! };
        const r = await poster('callback', faux);
        if (r.text === POSTAUTH) passes.push(`${cible} : ${o.amount} MAD dus, ${versBanque.amount} payés`);
        break;
      }
    }
    expect(passes).toEqual([]);
  });
});

describe('Coupures autour de la capture', () => {
  /** La base valide la transaction, puis la connexion tombe avant la réponse. */
  const couperApresValidation = () => {
    const vraie = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce((async (f: never, c: never) => {
      await vraie(f, c);
      throw new Error('Connection terminated unexpectedly');
    }) as never);
  };

  it('réponse de la base perdue après validation : la banque reçoit la même réponse que la base', async () => {
    const o = await commander(await boutique(), 1);
    couperApresValidation();
    const r = await poster('callback', accepte(o.reference, o.amount));
    expect({ banque: r.text, base: (await paiement(o.reference)).status }).toEqual({ banque: POSTAUTH, base: 'paid' });
  });

  it('API arrêtée juste après la capture : « Commande reçue » et demande au CRM partent au passage suivant, une seule fois', async () => {
    const o = await commander(await boutique(), 1);
    devOutbox.length = 0;
    // Ce que laisse un arrêt entre la validation et les suites : tout est payé en base, rien d'autre n'est parti
    await db.update(payments).set({ status: 'paid', paidAt: new Date(Date.now() - 20 * 60_000), providerTransId: 'T1' }).where(eq(payments.reference, o.reference));
    await db.update(supplyOrders).set({ status: 'confirmed', paymentState: 'paid' }).where(eq(supplyOrders.code, o.code));
    await expireAbandonedPayments(db);
    await expireAbandonedPayments(db);
    expect(await db.select().from(leads).where(eq(leads.type, 'commande_supply'))).toHaveLength(1);
    expect(devOutbox.filter((m) => m.tag === 'supply_order_received')).toHaveLength(1);
  });
});

describe('Rappels et gestes simultanés : une seule écriture', () => {
  const ligne = async () => (await db.select().from(creditTransactions)).filter((l) => l.reason !== 'welcome');

  it('pack de crédits : dix rappels, un refus, un retour et une expiration ensemble', async () => {
    const ag = await registeredAgent();
    const [u] = await db.select().from(users);
    await setSetting(db, 'credits.packs', [{ key: 'pack10', label: 'Pack 10', credits: 10, priceMad: 100 }], u!.id);
    for (let tour = 0; tour < 5; tour++) {
      await db.delete(creditTransactions);
      const r = (await ag.post('/api/payments/credit-packs', { packKey: 'pack10' })).body.reference as string;
      await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.reference, r));
      const ok = accepte(r, '100.00');
      const [refusee, , , ...rappels] = await Promise.all([poster('callback', refuse(r, '100.00')), poster('fail', refuse(r, '100.00')), expireAbandonedPayments(db), ...Array.from({ length: 10 }, () => poster('callback', ok))]);
      const p = await paiement(r);
      const paye = p.status === 'paid';
      expect(refusee.text).toBe('FAILURE');
      expect(rappels.map((x) => x.text)).toEqual(Array(10).fill(paye ? POSTAUTH : 'FAILURE'));
      expect(await ligne()).toHaveLength(paye ? 1 : 0);
      expect((await db.select().from(creditPackOrders)).filter((o) => o.id === p.payableId)[0]!.status).toBe(paye ? 'paid' : 'cancelled');
    }
    // En désordre : l'accord d'abord, puis un refus tardif
    await db.delete(creditTransactions);
    const r = (await ag.post('/api/payments/credit-packs', { packKey: 'pack10' })).body.reference as string;
    expect((await poster('callback', accepte(r, '100.00'))).text).toBe(POSTAUTH);
    expect((await poster('callback', refuse(r, '100.00'))).text).toBe('FAILURE');
    await poster('fail', refuse(r, '100.00'));
    expect((await paiement(r)).status).toBe('paid');
    expect(await ligne()).toHaveLength(1);
    // Remboursement en double clic
    const chef = await staffAgent('chef@wisal.ma', 'super_admin');
    const id = (await paiement(r)).id;
    const rs = await Promise.all([1, 2, 3].map(() => chef.post(`/api/admin/payments/${id}/refund`, { note: 'Remboursé au CMI' }).then((x) => x.status)));
    expect(rs.sort()).toEqual([200, 409, 409]);
    expect((await ligne()).map((l) => l.amount).sort()).toEqual([-10, 10]);
    expect((await poster('callback', accepte(r, '100.00'))).text).toBe('FAILURE');
  });

  it('« À la une » : dix rappels ensemble, une seule mise en avant', async () => {
    const ag = await registeredAgent();
    const [u] = await db.select().from(users);
    const [l] = await db
      .insert(listings)
      .values({ rubric: 'immo', ownerId: u!.id, transaction: 'rent', category: 'medical_floor', title: 'Plateau médical', slug: `plateau-${Date.now()}`, description: 'Plateau lumineux.', city: 'Casablanca', status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 60 * 86_400_000), details: {} } as never)
      .returning();
    await setSetting(db, 'promotions.offers', [{ key: 'semaine', label: '7 jours', days: 7, priceMad: 250, priority: 6 }], u!.id);
    const buy = await ag.post(`/api/promotions/listings/${l!.id}/buy`, { offerKey: 'semaine' });
    const ok = accepte(buy.body.reference, '250.00');
    const rs = await Promise.all(Array.from({ length: 10 }, () => poster('callback', ok)));
    expect(rs.map((x) => x.text)).toEqual(Array(10).fill(POSTAUTH));
    expect(await db.select().from(listingPromotions)).toHaveLength(1);
    expect((await db.select().from(promotionOrders)).map((o) => o.status)).toEqual(['paid']);
  });
});
