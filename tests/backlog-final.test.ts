/**
 * Backlog final : paiement CMI des inscriptions Academy et de l'« À la une », TVA Supply (reçus, devis, admin),
 * listes de l'équipe (bons Lab, Career, sessions Academy, paiements) avec leurs droits OpenFGA.
 */
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyRegistrations, academySessions, cvUnlocks, labOrders, listingPromotions, listings, organizationRecruiters, organizations, payments, promotionOrders, users } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { computeHash } from '../src/modules/payments/cmi.js';
import { expireAbandonedPayments } from '../src/modules/payments/payments.service.js';
import { expireUnpaidRegistrations } from '../src/modules/academy/academy.payments.js';
import { htFromTtc, vatBreakdown } from '../src/modules/supply/supply.pricing.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { agent, app, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

const STORE_KEY = 'CLE_MAGASIN_TEST';
const day = 24 * 3600_000;
const inDays = (n: number) => new Date(Date.now() + n * day).toISOString();

beforeEach(async () => {
  await resetDb();
  await db.execute(
    sql`truncate table payment_events, payments, credit_pack_orders, promotion_orders, supply_promo_usages, supply_order_events, supply_order_items, supply_orders, supply_cart_items, supply_carts, supply_quotes, supply_price_tiers, supply_variants, supply_product_images, supply_products, supply_promo_codes, supply_shipping_cities restart identity cascade`,
  );
  // Catégories Fournitures : termes de la taxonomie (#50)
  await db.execute(sql`delete from taxonomy_terms where scheme = 'supply.category' and parent_id is not null`);
  await db.execute(sql`delete from taxonomy_terms where scheme = 'supply.category'`);
});

type Form = { action: string; fields: Record<string, string> };
const signed = (fields: Record<string, string>) => ({ ...fields, HASH: computeHash(fields, STORE_KEY) });
const approved = (reference: string, amount: string) => signed({ oid: reference, amount, currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: `T${reference.slice(-6)}`, clientid: '600000000' });
const callback = (params: Record<string, string>) => request(app).post('/api/payments/cmi/callback').type('form').send(params);

// ------------------------------------------------------------------ Academy

let n = 0;
async function organizer() {
  const ag = await registeredAgent({ email: `contact${++n}@implanto-academy.ma`, accountType: 'training_org', organizationName: 'Implanto Academy' });
  await flushOutbox();
  const orgs = await ag.get('/api/academy/manage/organizations');
  return { ...ag, orgId: orgs.body.items[0].id as string };
}
async function attendee() {
  const ag = await registeredAgent({ email: `dr.participant${++n}@example.ma`, accountType: 'practitioner', organizationName: `Cabinet ${n}` });
  await flushOutbox();
  return ag;
}
const courseBody = (over: Record<string, unknown> = {}) => ({
  title: 'Chirurgie guidée en implantologie',
  summary: 'Planifier et poser des implants avec un guide chirurgical, du scanner à la pose.',
  description: 'Une journée pratique pour maîtriser la chirurgie guidée : planification numérique, conception du guide, protocole opératoire et cas cliniques.',
  objectives: ['Planifier un cas simple'],
  theme: 'implantologie',
  audiences: ['dentist'],
  format: 'in_person',
  durationHours: 7,
  ...over,
});
async function paidCourse(opts: { capacity?: number; price?: number; publish?: boolean } = {}) {
  const org = await organizer();
  const c = await org.post('/api/academy/manage/courses', { ...courseBody(), organizationId: org.orgId });
  expect(c.status).toBe(201);
  const s = await org.post(`/api/academy/manage/courses/${c.body.id}/sessions`, {
    startsAt: inDays(10),
    endsAt: new Date(Date.now() + 10 * day + 7 * 3600_000).toISOString(),
    city: 'Casablanca',
    venue: 'Hôtel Hyatt',
    capacity: opts.capacity ?? 1,
    price: opts.price ?? 1500,
    onlineUrl: null,
  });
  expect(s.status).toBe(201);
  const mod = await staffAgent(`moderation${++n}@wisal.ma`, 'moderator');
  if (opts.publish !== false) {
    await org.post(`/api/academy/manage/courses/${c.body.id}/submit`).expect(200);
    expect((await mod.post(`/api/admin/academy/courses/${c.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
  }
  return { org, mod, course: c.body as { id: string; slug: string }, session: s.body as { id: string } };
}

describe('Academy : inscription payée par carte (CMI)', () => {
  it('place réservée en attente de paiement, confirmée par le rappel signé ; rappel rejoué sans double effet', async () => {
    const { org, session, course } = await paidCourse({ capacity: 2 });
    const dr = await attendee();
    const fiche = await request(app).get(`/api/academy/courses/${course.slug}`);
    expect(fiche.body.cardPayment).toBe(true);

    devOutbox.length = 0;
    const reg = await dr.post(`/api/academy/sessions/${session.id}/register`, { message: 'Je viens avec mon assistante.' });
    expect(reg.status).toBe(201);
    expect(reg.body).toMatchObject({ status: 'pending_payment', payment: { reference: expect.any(String) } });
    const form = reg.body.payment.form as Form;
    expect(form.fields).toMatchObject({ amount: '1500.00', currency: '504', oid: reg.body.payment.reference, trantype: 'PreAuth' });
    // Ni email de confirmation, ni lead tant que le paiement n'est pas validé ; la place est réservée
    expect(devOutbox.filter((m) => m.subject.startsWith('Inscription confirmée'))).toHaveLength(0);
    const [s1] = await db.select().from(academySessions).where(eq(academySessions.id, session.id));
    expect(s1!.seatsTaken).toBe(1);
    const mine = (await dr.get('/api/academy/my-registrations')).body.items[0];
    expect(mine).toMatchObject({ status: 'pending_payment', canPay: true, priceMad: 1500 });

    expect((await callback(approved(reg.body.payment.reference, '1500.00'))).text).toBe('ACTION=POSTAUTH');
    expect((await callback(approved(reg.body.payment.reference, '1500.00'))).text).toBe('ACTION=POSTAUTH');
    const [r] = await db.select().from(academyRegistrations).where(eq(academyRegistrations.id, reg.body.id));
    expect(r).toMatchObject({ status: 'confirmed', paidOnline: true, paymentDueAt: null });
    const [s2] = await db.select().from(academySessions).where(eq(academySessions.id, session.id));
    expect(s2!.seatsTaken).toBe(1);
    const confirmations = devOutbox.filter((m) => m.to === dr.user.email && m.subject.startsWith('Inscription confirmée'));
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]!.text).toContain('paiement par carte a bien été reçu');
    const st = await dr.get(`/api/payments/status/${reg.body.payment.reference}`);
    expect(st.body).toMatchObject({ status: 'paid', payableType: 'academy_registration', registration: { status: 'confirmed', courseSlug: course.slug } });
    // L'organisateur voit « payé sur Wisal » ; un nouveau paiement est refusé
    const list = await org.get(`/api/academy/manage/sessions/${session.id}/registrations`);
    expect(list.body.items[0]).toMatchObject({ status: 'confirmed', paidOnline: true });
    expect((await dr.post(`/api/academy/registrations/${reg.body.id}/pay`)).body.code).toBe('CANNOT_PAY');
  });

  it('inscription annulée avant le rappel : la banque ne capture pas ; autre compte : pas d’accès (IDOR)', async () => {
    const { session } = await paidCourse({ capacity: 3 });
    const dr = await attendee();
    const other = await attendee();
    const reg = await dr.post(`/api/academy/sessions/${session.id}/register`);
    expect((await other.post(`/api/academy/registrations/${reg.body.id}/pay`)).status).toBe(404);
    expect((await other.get(`/api/payments/status/${reg.body.payment.reference}`)).status).toBe(404);
    await dr.post(`/api/academy/registrations/${reg.body.id}/cancel`).expect(200);
    const [p] = await db.select().from(payments).where(eq(payments.reference, reg.body.payment.reference));
    expect(p!.status).toBe('cancelled');
    expect((await callback(approved(reg.body.payment.reference, '1500.00'))).text).toBe('FAILURE');
    const [s] = await db.select().from(academySessions).where(eq(academySessions.id, session.id));
    expect(s!.seatsTaken).toBe(0);
  });

  it('paiement abandonné : inscription annulée, place rendue, liste d’attente promue avec délai de paiement, puis payée', async () => {
    const { session } = await paidCourse({ capacity: 1 });
    const first = await attendee();
    const second = await attendee();
    const r1 = await first.post(`/api/academy/sessions/${session.id}/register`);
    const r2 = await second.post(`/api/academy/sessions/${session.id}/register`);
    expect(r2.body).toMatchObject({ status: 'waitlisted', payment: null });

    // Refus de la carte : la place reste réservée, nouveau paiement possible
    const declined = signed({ oid: r1.body.payment.reference, amount: '1500.00', currency: '504', ProcReturnCode: '51', Response: 'Declined' });
    expect((await callback(declined)).text).toBe('FAILURE');
    const retry = await first.post(`/api/academy/registrations/${r1.body.id}/pay`);
    expect(retry.status).toBe(201);
    expect(retry.body.reference).not.toBe(r1.body.payment.reference);

    // Abandon : paiement expiré puis délai dépassé → annulation, promotion de la liste d'attente
    await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.reference, retry.body.reference));
    await db.update(academyRegistrations).set({ paymentDueAt: new Date(Date.now() - 1000) }).where(eq(academyRegistrations.id, r1.body.id));
    expect(await expireAbandonedPayments(db)).toBe(1);
    devOutbox.length = 0;
    expect(await expireUnpaidRegistrations(db)).toBe(1);
    const [a] = await db.select().from(academyRegistrations).where(eq(academyRegistrations.id, r1.body.id));
    const [b] = await db.select().from(academyRegistrations).where(eq(academyRegistrations.id, r2.body.id));
    expect(a!.status).toBe('cancelled');
    expect(b!.status).toBe('pending_payment');
    expect(b!.paymentDueAt!.getTime()).toBeGreaterThan(Date.now() + 47 * 3600_000);
    const promotedMail = devOutbox.find((m) => m.to === second.user.email);
    expect(promotedMail?.text).toContain('réservée jusqu’au');
    // Rappel tardif du paiement abandonné : non capturé
    expect((await callback(approved(retry.body.reference, '1500.00'))).text).toBe('FAILURE');

    const pay = await second.post(`/api/academy/registrations/${r2.body.id}/pay`);
    expect(pay.status).toBe(201);
    expect((await callback(approved(pay.body.reference, '1500.00'))).text).toBe('ACTION=POSTAUTH');
    const [b2] = await db.select().from(academyRegistrations).where(eq(academyRegistrations.id, r2.body.id));
    expect(b2).toMatchObject({ status: 'confirmed', paidOnline: true });
    const [s] = await db.select().from(academySessions).where(eq(academySessions.id, session.id));
    expect(s!.seatsTaken).toBe(1);
  });

  it('réglé hors ligne : l’organisateur confirme, le paiement en cours est annulé ; session gratuite sans paiement ; paiement en ligne désactivable', async () => {
    const { org, session } = await paidCourse({ capacity: 3 });
    const dr = await attendee();
    const reg = await dr.post(`/api/academy/sessions/${session.id}/register`);
    expect((await org.post(`/api/academy/manage/registrations/${reg.body.id}/status`, { status: 'confirmed' })).body.status).toBe('confirmed');
    const [p] = await db.select().from(payments).where(eq(payments.reference, reg.body.payment.reference));
    expect(p!.status).toBe('cancelled');

    const free = await paidCourse({ price: 0 });
    const reg2 = await (await attendee()).post(`/api/academy/sessions/${free.session.id}/register`);
    expect(reg2.body).toMatchObject({ status: 'confirmed', payment: null });

    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await setSetting(db, 'academy.payments', { online: false, waitlistPayHours: 48 }, boss.id);
    const offline = await paidCourse();
    const reg3 = await (await attendee()).post(`/api/academy/sessions/${offline.session.id}/register`);
    expect(reg3.body).toMatchObject({ status: 'confirmed', payment: null });
  });

  it('e-learning payant : inscription en attente puis confirmée ; lien d’accès seulement après paiement', async () => {
    const org = await organizer();
    const c = await org.post('/api/academy/manage/courses', { ...courseBody({ format: 'elearning', elearningPrice: 900, elearningUrl: 'https://cours.example.com/acces' }), organizationId: org.orgId });
    expect(c.status).toBe(201);
    await org.post(`/api/academy/manage/courses/${c.body.id}/submit`).expect(200);
    const mod = await staffAgent('moderation.el@wisal.ma', 'moderator');
    await mod.post(`/api/admin/academy/courses/${c.body.id}/decision`, { decision: 'approve' }).expect(200);
    const dr = await attendee();
    const reg = await dr.post(`/api/academy/courses/${c.body.id}/enroll`);
    expect(reg.body).toMatchObject({ status: 'pending_payment' });
    expect(reg.body.payment.form.fields.amount).toBe('900.00');
    expect((await dr.get('/api/academy/my-registrations')).body.items[0].elearningUrl).toBeNull();
    await callback(approved(reg.body.payment.reference, '900.00'));
    expect((await dr.get('/api/academy/my-registrations')).body.items[0]).toMatchObject({ status: 'confirmed', elearningUrl: 'https://cours.example.com/acces' });
  });
});

describe('Academy : liste admin des sessions', () => {
  it('toutes les formations (même non publiées), compteurs et montants ; réservée à la modération', async () => {
    const pub = await paidCourse({ capacity: 2 });
    const draft = await paidCourse({ publish: false });
    const dr = await attendee();
    const reg = await dr.post(`/api/academy/sessions/${pub.session.id}/register`);
    await callback(approved(reg.body.payment.reference, '1500.00'));
    await (await attendee()).post(`/api/academy/sessions/${pub.session.id}/register`);

    const res = await pub.mod.get('/api/admin/academy/sessions?when=all&limit=10');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    const p = res.body.items.find((s: { id: string }) => s.id === pub.session.id);
    expect(p).toMatchObject({ course: { status: 'published' }, counts: { confirmed: 1, pendingPayment: 1, paidOnline: 1 }, seatsTaken: 2, organizationName: 'Implanto Academy' });
    expect(res.body.items.find((s: { id: string }) => s.id === draft.session.id).course.status).toBe('draft');
    expect((await pub.mod.get(`/api/admin/academy/sessions?courseId=${draft.course.id}`)).body.total).toBe(1);
    expect((await pub.mod.get('/api/admin/academy/sessions?when=past')).body.total).toBe(0);
    expect((await pub.mod.get('/api/admin/academy/sessions?limit=1&offset=1')).body.items).toHaveLength(1);

    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await sales.get('/api/admin/academy/sessions')).status).toBe(403);
    expect((await dr.get('/api/admin/academy/sessions')).status).toBe(403);
  });
});

// ------------------------------------------------------------------ À la une payé

async function owner() {
  const ag = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: `p${++n}@example.ma` });
  const [u] = await db.select().from(users).where(eq(users.email, ag.user.email as string));
  return { ...ag, id: u!.id };
}
async function makeListing(ownerId: string, expiresInDays = 60) {
  const [l] = await db
    .insert(listings)
    .values({
      rubric: 'immo',
      transaction: 'rent',
      category: 'medical_floor',
      status: 'published',
      title: `Plateau médical ${++n}`,
      slug: `plateau-${n}-${Date.now()}`,
      description: 'Plateau médical pour cabinet dentaire, test.',
      city: 'Rabat',
      price: 9000,
      priceUnit: 'month',
      ownerId,
      publishedAt: new Date(),
      expiresAt: new Date(Date.now() + expiresInDays * day),
    })
    .returning();
  return l!;
}

describe('À la une acheté en ligne', () => {
  it('formules à prix 0 non vendues en ligne ; achat réservé à qui peut modifier l’annonce', async () => {
    const o = await owner();
    const l = await makeListing(o.id);
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    // Prix 0 = non vendue en ligne (les défauts portent des prix provisoires).
    await setSetting(db, 'promotions.offers', [{ key: 'semaine', label: '7 jours', days: 7, priceMad: 0, priority: 5 }], boss.id);
    expect((await o.get('/api/promotions/offers')).body).toMatchObject({ cardPayment: false, offers: [] });
    expect((await o.post(`/api/promotions/listings/${l.id}/buy`, { offerKey: 'semaine' })).body.code).toBe('OFFER_NOT_FOR_SALE');
    await setSetting(db, 'promotions.offers', [{ key: 'semaine', label: '7 jours', days: 7, priceMad: 250, priority: 6 }], boss.id);
    expect((await o.get('/api/promotions/offers')).body).toMatchObject({ cardPayment: true, offers: [{ key: 'semaine', priceMad: 250 }] });
    const stranger = await owner();
    expect((await stranger.post(`/api/promotions/listings/${l.id}/buy`, { offerKey: 'semaine' })).status).toBe(403);
    expect((await o.post(`/api/promotions/listings/${l.id}/buy`, { offerKey: 'inconnue' })).body.code).toBe('INVALID_OFFER');
    expect((await o.post(`/api/promotions/listings/${l.id}/buy`, { offerKey: 'semaine', priceMad: 1 })).status).toBe(400);
    const { a: anon } = await agent();
    expect((await anon.get('/api/promotions/offers')).status).toBe(401);
  });

  it('paiement validé → mise en avant « Sponsorisée » en ligne ; achats successifs enchaînés ; remboursement → fin', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await setSetting(db, 'promotions.offers', [{ key: 'semaine', label: '7 jours', days: 7, priceMad: 250, priority: 6 }], boss.id);
    const o = await owner();
    const l = await makeListing(o.id);
    const buy = await o.post(`/api/promotions/listings/${l.id}/buy`, { offerKey: 'semaine' });
    expect(buy.status).toBe(201);
    expect(buy.body.form.fields.amount).toBe('250.00');
    expect(await db.select().from(listingPromotions)).toHaveLength(0);
    expect((await callback(approved(buy.body.reference, '250.00'))).text).toBe('ACTION=POSTAUTH');
    expect((await callback(approved(buy.body.reference, '250.00'))).text).toBe('ACTION=POSTAUTH');
    const promos = await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, l.id));
    expect(promos).toHaveLength(1);
    expect(promos[0]).toMatchObject({ kind: 'sponsored', priority: 6, status: 'active' });
    expect(promos[0]!.endsAt.getTime() - promos[0]!.startsAt.getTime()).toBe(7 * day);
    const mine = await o.get('/api/promotions/mine');
    expect(mine.body.items[0]).toMatchObject({ status: 'paid', live: true, label: '7 jours', listing: { title: l.title } });
    expect((await o.get(`/api/payments/status/${buy.body.reference}`)).body).toMatchObject({ status: 'paid', promotion: { label: '7 jours' } });
    // L'encart « À la une » de la recherche affiche l'annonce
    expect((await request(app).get('/api/immo/listings')).body.featured.map((f: { id: string }) => f.id)).toContain(l.id);

    // Second achat : commence à la fin du premier
    const again = await o.post(`/api/promotions/listings/${l.id}/buy`, { offerKey: 'semaine' });
    await callback(approved(again.body.reference, '250.00'));
    const all = (await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, l.id))).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    expect(all).toHaveLength(2);
    expect(all[1]!.startsAt.getTime()).toBe(all[0]!.endsAt.getTime());

    const [p] = await db.select().from(payments).where(eq(payments.reference, again.body.reference));
    // Revalidation du site configurée : le remboursement retire l'annonce de l'encart sans attendre le cache (#41)
    const { env } = await import('../src/config/env.js');
    const { revalidationRequests } = await import('../src/shared/revalidate.js');
    const savedEnv = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
    (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
    (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
    revalidationRequests.length = 0;
    try {
      await boss.post(`/api/admin/payments/${p!.id}/refund`, { note: 'Remboursé dans l’espace CMI' }).expect(200);
      expect(revalidationRequests.flat()).toEqual(expect.arrayContaining(['immo-listings', `immo-listing-${l.slug}`]));
    } finally {
      (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = savedEnv.u;
      (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = savedEnv.t;
    }
    const [ended] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, all[1]!.id));
    expect(ended).toMatchObject({ status: 'ended', endedReason: 'rembourse' });
  });

  it('annonce qui expire avant la fin, annonce hors ligne, paiement abandonné : rien n’est mis en avant', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await setSetting(db, 'promotions.offers', [{ key: 'mois', label: '30 jours', days: 30, priceMad: 800, priority: 5 }], boss.id);
    const o = await owner();
    const short = await makeListing(o.id, 10);
    expect((await o.post(`/api/promotions/listings/${short.id}/buy`, { offerKey: 'mois' })).body.code).toBe('LISTING_EXPIRES_SOON');
    const archived = await makeListing(o.id);
    await db.update(listings).set({ status: 'archived' }).where(eq(listings.id, archived.id));
    expect((await o.post(`/api/promotions/listings/${archived.id}/buy`, { offerKey: 'mois' })).body.code).toBe('NOT_ELIGIBLE');
    const ok = await makeListing(o.id);
    const buy = await o.post(`/api/promotions/listings/${ok.id}/buy`, { offerKey: 'mois' });
    await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.reference, buy.body.reference));
    await expireAbandonedPayments(db);
    const [order] = await db.select().from(promotionOrders);
    expect(order!.status).toBe('cancelled');
    expect((await callback(approved(buy.body.reference, '800.00'))).text).toBe('FAILURE');
    expect(await db.select().from(listingPromotions)).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ Crédits (site)

describe('Crédits : achat par carte annoncé au site', () => {
  it('GET /api/credits indique si le paiement par carte est disponible', async () => {
    const dr = await registeredAgent();
    const r = await dr.get('/api/credits');
    expect(r.body).toMatchObject({ cardPayment: true, packs: expect.any(Array) });
  });
});

// ------------------------------------------------------------------ TVA Supply

describe('Supply : TVA par produit (prix TTC)', () => {
  it('ventilation HT / TVA exacte : remise répartie au prorata, livraison au taux réglé', () => {
    expect(htFromTtc(12000, 2000)).toBe(10000);
    expect(htFromTtc(1070, 700)).toBe(1000);
    const v = vatBreakdown(
      [
        { lineTotalCents: 12000, vatRateBp: 2000 },
        { lineTotalCents: 11000, vatRateBp: 1000 },
        { lineTotalCents: 999 },
      ],
      2300,
      3000,
      2000,
    );
    expect(v.totalTtcCents).toBe(12000 + 11000 + 999 - 2300 + 3000);
    expect(v.totalHtCents + v.totalVatCents).toBe(v.totalTtcCents);
    expect(v.rates.map((r) => r.rateBp)).toEqual([2000, 1000]);
    for (const r of v.rates) expect(r.htCents + r.vatCents).toBe(r.ttcCents);
    expect(vatBreakdown([{ lineTotalCents: 5000, vatRateBp: 0 }]).totalVatCents).toBe(0);
  });

  it('taux par produit (défaut 20 %), figé sur la commande ; reçu et devis avec TVA ; devis visibles par l’équipe commerciale seulement', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const cat = await sales.post('/api/admin/supply/categories', { name: 'Consommables' });
    const p20 = await sales.post('/api/admin/supply/products', { name: 'Gants nitrile', categoryId: cat.body.id, status: 'active', variants: [{ sku: 'G-M', label: 'M', priceCents: 12000, stock: 20 }] });
    const p10 = await sales.post('/api/admin/supply/products', { name: 'Fraises diamantées', categoryId: cat.body.id, status: 'active', vatRateBp: 1000, variants: [{ sku: 'F-1', label: 'Lot de 5', priceCents: 11000, stock: 20 }] });
    expect(p20.body.vatRateBp).toBe(2000);
    expect(p10.body.vatRateBp).toBe(1000);
    expect((await sales.post('/api/admin/supply/products', { name: 'Produit à TVA farfelue', vatRateBp: 1234, variants: [{ sku: 'X-1', label: 'X', priceCents: 100, stock: 1 }] })).status).toBe(400);
    await sales.post('/api/admin/supply/shipping-cities', { city: 'Casablanca', feeCents: 3000 });
    const v20 = (await request(app).get(`/api/supply/products/${p20.body.slug}`)).body.variants[0].id;
    const v10 = (await request(app).get(`/api/supply/products/${p10.body.slug}`)).body.variants[0].id;

    const dr = await registeredAgent();
    await dr.post('/api/supply/cart/items', { variantId: v20, qty: 1 }).expect(200);
    await dr.post('/api/supply/cart/items', { variantId: v10, qty: 1 }).expect(200);
    const totals = await dr.post('/api/supply/checkout/totals', { city: 'Casablanca' });
    expect(totals.body.vat.rates.map((r: { rateBp: number }) => r.rateBp)).toEqual([2000, 1000]);
    // Devis : lignes avec leur taux, ventilation côté équipe
    const quote = await dr.post('/api/supply/quotes');
    expect(quote.status).toBe(201);
    const pdf = await dr.a.get(`/api/supply/quotes/${quote.body.id}/pdf`).buffer(true);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    const checkout = await dr.post('/api/supply/checkout', { firstName: 'Amal', lastName: 'Bennani', email: 'dr.amal@example.ma', phone: '06 12 34 56 78', address: '1 rue X', city: 'Casablanca', paymentMethod: 'cod', acceptTerms: true });
    expect(checkout.status).toBe(201);
    const o = checkout.body.order;
    expect(o.items.map((i: { vatRateBp: number }) => i.vatRateBp).sort()).toEqual([1000, 2000]);
    expect(o.vat.totalTtcCents).toBe(o.totalCents);
    expect(o.vat.rates.find((r: { rateBp: number }) => r.rateBp === 1000)).toMatchObject({ htCents: 10000, vatCents: 1000 });
    // Changer le taux du produit ensuite ne modifie pas la commande passée
    await sales.a.patch(`/api/admin/supply/products/${p10.body.id}`).set('X-CSRF-Token', sales.csrf).send({ vatRateBp: 2000 }).expect(200);
    const again = await dr.get(`/api/supply/orders/${o.code}`);
    expect(again.body.vat.rates.map((r: { rateBp: number }) => r.rateBp)).toEqual([2000, 1000]);
    const receipt = await dr.a.get(`/api/supply/orders/${o.code}/recu.pdf`).buffer(true);
    expect(receipt.status).toBe(200);
    expect(receipt.body.subarray(0, 5).toString()).toBe('%PDF-');

    const list = await sales.get('/api/admin/supply/quotes?pageSize=10');
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    expect(list.body.items[0]).toMatchObject({ number: quote.body.number, customer: { email: 'dr.amal@example.ma' }, totalTtcCents: 23000, totalHtCents: 20000, totalVatCents: 3000, expired: false });
    expect((await sales.get('/api/admin/supply/quotes?q=amal')).body.total).toBe(1);
    expect((await sales.get('/api/admin/supply/quotes?status=expired')).body.total).toBe(0);
    const detail = await sales.get(`/api/admin/supply/quotes/${quote.body.id}`);
    expect(detail.body.vat.totalVatCents).toBe(3000);
    expect((await sales.a.get(`/api/admin/supply/quotes/${quote.body.id}/pdf`)).status).toBe(200);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/supply/quotes')).status).toBe(403);
    expect((await dr.get('/api/admin/supply/quotes')).status).toBe(403);
    // Vendeur par défaut
    expect((await request(app).get('/api/supply/meta')).body.seller).toMatchObject({ name: 'ALL MEDICAL SARL AU' });
  });
});

// ------------------------------------------------------------------ Lab, organisations, Career, paiements (listes équipe)

describe('Listes de l’équipe Wisal', () => {
  it('bons de travail Lab : liste minimisée (sans référence patient), filtres et pagination ; modération seulement', async () => {
    await registeredAgent({ email: 'labo@atlas.ma', accountType: 'lab', organizationName: 'Laboratoire Atlas', city: 'Casablanca' });
    await registeredAgent({ email: 'labo@rif.ma', accountType: 'lab', organizationName: 'Labo du Rif', city: 'Tanger' });
    const dr = await registeredAgent();
    const [o1] = await db.select().from(organizations).where(eq(organizations.name, 'Laboratoire Atlas'));
    const [o2] = await db.select().from(organizations).where(eq(organizations.name, 'Labo du Rif'));
    const [u] = await db.select().from(users).where(eq(users.email, dr.user.email as string));
    for (let i = 0; i < 25; i++) {
      await db.insert(labOrders).values({ reference: `BT-${1000 + i}`, labOrganizationId: i < 22 ? o1!.id : o2!.id, dentistId: u!.id, patientRef: `AB-${i}`, workType: 'couronne', status: i % 5 === 0 ? 'delivered' : 'sent' });
    }
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const page1 = await mod.get('/api/admin/lab/orders?pageSize=20');
    expect(page1.status).toBe(200);
    expect(page1.body).toMatchObject({ total: 25, page: 1 });
    expect(page1.body.items).toHaveLength(20);
    expect(page1.body.items[0]).not.toHaveProperty('patientRef');
    expect(page1.body.items[0]).not.toHaveProperty('notes');
    expect(page1.body.items[0]).toMatchObject({ workTypeLabel: expect.any(String), lab: { name: expect.any(String) }, dentistName: 'Dr Amal Bennani' });
    expect((await mod.get('/api/admin/lab/orders?page=2&pageSize=20')).body.items).toHaveLength(5);
    expect((await mod.get('/api/admin/lab/orders?status=delivered')).body.total).toBe(5);
    expect((await mod.get('/api/admin/lab/orders?status=open')).body.total).toBe(20);
    expect((await mod.get(`/api/admin/lab/orders?labOrganizationId=${o2!.id}`)).body.total).toBe(3);
    expect((await mod.get('/api/admin/lab/orders?q=BT-1003')).body.total).toBe(1);
    expect((await mod.get('/api/admin/lab/orders?status=perdu')).status).toBe(400);
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await sales.get('/api/admin/lab/orders')).status).toBe(403);
    expect((await dr.get('/api/admin/lab/orders')).status).toBe(403);

    // File de vérification filtrée par type de structure, avec total
    const labs = await mod.get('/api/admin/organizations?status=pending&type=lab');
    expect(labs.body.total).toBe(2);
    expect(labs.body.items.every((x: { type: string }) => x.type === 'lab')).toBe(true);
    expect((await mod.get('/api/admin/organizations?status=pending')).body.total).toBeGreaterThan(2);
    expect((await mod.get('/api/admin/organizations?type=inconnu')).status).toBe(400);
  });

  it('Career : déverrouillages de CV et recruteurs lus dans les tables (plus dans l’audit) ; candidat minimisé', async () => {
    const dr = await registeredAgent();
    const rh = await registeredAgent({ email: 'rh@example.ma', accountType: 'candidate', organizationName: undefined });
    const cand = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName: 'Idrissi' });
    const [udr] = await db.select().from(users).where(eq(users.email, dr.user.email as string));
    const [urh] = await db.select().from(users).where(eq(users.email, rh.user.email as string));
    const [uc] = await db.select().from(users).where(eq(users.email, cand.user.email as string));
    const [org] = await db.select().from(organizations).where(eq(organizations.name, 'Cabinet Dentaire Amal'));
    await db.insert(cvUnlocks).values({ recruiterId: udr!.id, organizationId: org!.id, candidateId: uc!.id, creditsSpent: 1 });
    await db.insert(organizationRecruiters).values({ organizationId: org!.id, userId: urh!.id, grantedById: udr!.id });

    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const unlocks = await sales.get('/api/admin/career/cv-unlocks');
    expect(unlocks.status).toBe(200);
    expect(unlocks.body).toMatchObject({ total: 1, items: [{ creditsSpent: 1, recruiter: { email: 'dr.amal@example.ma' }, organization: { name: 'Cabinet Dentaire Amal' }, candidate: { name: 'Salma I.' } }] });
    expect(JSON.stringify(unlocks.body)).not.toContain('salma@example.ma');
    expect((await sales.get('/api/admin/career/cv-unlocks?q=zzzz')).body.total).toBe(0);
    const recruiters = await sales.get(`/api/admin/career/recruiters?organizationId=${org!.id}`);
    expect(recruiters.body).toMatchObject({ total: 1, items: [{ user: { email: 'rh@example.ma' }, organization: { name: 'Cabinet Dentaire Amal' }, grantedBy: 'Amal Bennani' }] });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/career/recruiters')).status).toBe(200);
    const notif = await staffAgent('leila@wisal.ma', 'notifications_manager');
    expect((await notif.get('/api/admin/career/cv-unlocks')).status).toBe(403);
    expect((await dr.get('/api/admin/career/recruiters')).status).toBe(403);
  });

  it('paiements : total, somme des montants et pagination complète', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    await setSetting(db, 'credits.packs', [{ key: 'pro', label: 'Pro', credits: 20, priceMad: 300 }], sales.id);
    for (let i = 0; i < 12; i++) await dr.post('/api/payments/credit-packs', { packKey: 'pro' }).expect(201);
    const first = await sales.get('/api/admin/payments?pageSize=10');
    expect(first.body).toMatchObject({ total: 12, amountCents: 12 * 30000, page: 1, pageSize: 10 });
    expect(first.body.items).toHaveLength(10);
    expect((await sales.get('/api/admin/payments?pageSize=10&page=2')).body.items).toHaveLength(2);
    expect((await sales.get('/api/admin/payments?status=paid')).body).toMatchObject({ total: 0, amountCents: 0 });
    expect((await sales.get('/api/admin/payments?payableType=credit_pack&q=dr.amal')).body.total).toBe(12);
    expect((await dr.get('/api/admin/payments')).status).toBe(403);
  });
});
