import { mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import {
  automationRules,
  automationSends,
  emailDeliveries,
  emailSuppressions,
  leadEvents,
  leadRoutingRules,
  leads,
  leadStages,
  listingPrescreens,
  listingPromotions,
  listings,
  newsletterDrafts,
  newsletterSubscribers,
  notifications,
  organizations,
  payments,
  promotionOrders,
  projectForwards,
  projectQuotes,
  projectRequests,
  proProfiles,
  staffNotifications,
  supplyCartItems,
  supplyCarts,
  supplyOrders,
  supplyProducts,
  supplyQuotes,
  supplyReviews,
  supplyVariants,
  candidateProfiles,
  tagLinks,
  tags,
  staffGrants,
  users,
  cmsPages,
} from '../src/db/schema.js';
import { RULES, paramsSchema, defaultParams, AUTOMATION_TEMPLATE_KEYS } from '../src/modules/automations/automations.catalog.js';
import { runRule, RUNNERS, setPreferences } from '../src/modules/automations/automations.service.js';
import { normalize, sendNewsletterDraft } from '../src/modules/automations/automations.ops.js';
import { EMAIL_INDEX } from '../src/modules/emails/emails.catalog.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { runListingLifecycle } from '../src/modules/listings/listings.service.js';
import { devOutbox, setMailTransport } from '../src/shared/email/mailer.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

const H = 3600_000;
const D = 24 * H;
const ago = (ms: number) => new Date(Date.now() - ms);
let seq = 0;

// Tables Fournitures et paiements hors du nettoyage commun : vidées ici pour ne pas fausser les autres suites
const cleanSupply = () =>
  db.execute(sql`truncate table payment_events, payments, credit_pack_orders, supply_order_events, supply_order_items, supply_orders, supply_cart_items, supply_carts, supply_reviews, supply_quotes, supply_variants, supply_products, automation_rules, automation_sends, automation_settings, newsletter_drafts restart identity cascade`);
beforeEach(async () => {
  await resetDb();
  await cleanSupply();
  seq = 0;
});
afterAll(cleanSupply);

async function mkUser(over: Partial<typeof users.$inferInsert> = {}) {
  seq++;
  const [u] = await db
    .insert(users)
    .values({ email: `u${seq}-${randomUUID().slice(0, 6)}@exemple.ma`, passwordHash: 'x', firstName: `Prénom${seq}`, lastName: 'Test', phone: '0612345678', accountType: 'practitioner', status: 'active', emailVerifiedAt: new Date(), referralCode: `R${randomUUID().slice(0, 8)}`, ...over })
    .returning();
  return u!;
}
async function mkStaff(email?: string) {
  return mkUser({ kind: 'staff', accountType: 'candidate', ...(email ? { email } : {}) });
}
async function stageId(key: string) {
  const [s] = await db.select().from(leadStages).where(eq(leadStages.key, key));
  return s!.id;
}
async function mkLead(over: Partial<typeof leads.$inferInsert> = {}) {
  seq++;
  const [l] = await db
    .insert(leads)
    .values({ reference: `WSL-T-${seq}-${randomUUID().slice(0, 4)}`, rubric: 'equip', type: 'devis', guestEmail: 'client@exemple.ma', guestName: 'Client', stageId: await stageId('new'), slaDueAt: new Date(Date.now() + H), ...over })
    .returning();
  return l!;
}
async function mkListing(ownerId: string, over: Partial<typeof listings.$inferInsert> = {}) {
  seq++;
  const [l] = await db
    .insert(listings)
    .values({ rubric: 'immo', transaction: 'location', category: 'local', title: `Local ${seq}`, slug: `local-${seq}-${randomUUID().slice(0, 6)}`, description: 'Beau local lumineux de 80 m² adapté à un cabinet dentaire, proche du tram.', city: 'Casablanca', ownerId, ...over })
    .returning();
  return l!;
}
const sends = (rule: string) => db.select().from(automationSends).where(eq(automationSends.ruleKey, rule));
const bells = (userId: string) => db.select().from(notifications).where(eq(notifications.userId, userId));
const mailsTo = (to: string) => devOutbox.filter((m) => m.to === to);
const setRule = (key: string, v: Partial<typeof automationRules.$inferInsert>) =>
  db
    .insert(automationRules)
    .values({ key, enabled: true, channel: 'both', params: {}, ...v })
    .onConflictDoUpdate({ target: automationRules.key, set: { enabled: true, channel: 'both', params: {}, ...v } });
async function proMode(on: boolean) {
  const actor = await mkStaff();
  await setSetting(db, 'emails.quota', { proMode: on, dailyCap: 100, monthlyCap: 3000, engagementDeferPct: 80, marketingDeferPct: 50, alertPct: 80 }, actor.id);
}

async function supplyVariant(price = 10_000) {
  seq++;
  const [p] = await db.insert(supplyProducts).values({ slug: `gants-${seq}-${randomUUID().slice(0, 8)}`, name: 'Gants nitrile', status: 'active' }).returning();
  const [v] = await db.insert(supplyVariants).values({ productId: p!.id, sku: `SKU-${seq}-${randomUUID().slice(0, 8)}`, label: 'Boîte de 100', priceCents: price, stock: 100 }).returning();
  return { product: p!, variant: v! };
}
async function supplyOrder(userId: string, over: Partial<typeof supplyOrders.$inferInsert> = {}) {
  seq++;
  const [o] = await db
    .insert(supplyOrders)
    .values({ code: `CMD-T-${seq}`, userId, firstName: 'A', lastName: 'B', email: 'a@exemple.ma', phone: '0600000000', address: 'Rue 1', city: 'Rabat', subtotalCents: 1000, totalCents: 1000, paymentMethod: 'cod', sellerName: 'ALL MEDICAL SARL AU', ...over })
    .returning();
  return o!;
}

// ------------------------------------------------------------------ Catalogue

describe('catalogue des automatisations', () => {
  it('chaque règle planifiée a un exécutant, des réglages par défaut valides et ses modèles dans les e-mails modifiables', () => {
    for (const r of RULES) {
      if (['frequent', 'daily', 'weekly', 'monthly'].includes(r.cadence)) expect(RUNNERS[r.key], r.key).toBeDefined();
      expect(paramsSchema(r).safeParse(defaultParams(r)).success, r.key).toBe(true);
      expect(r.channels, r.key).toContain(r.defaultChannel);
    }
    for (const k of Object.keys(AUTOMATION_TEMPLATE_KEYS)) expect(EMAIL_INDEX.has(k)).toBe(true);
    // Comptes inactifs : activé depuis le 21/12/2026 (24 mois + 30 jours de préavis, durées validées par le client)
    const inactive = RULES.find((r) => r.key === 'inactive_accounts')!;
    expect(inactive.defaultEnabled).toBe(true);
    expect(defaultParams(inactive)).toMatchObject({ inactiveMonths: 24, graceDays: 30 });
  });
});

// ------------------------------------------------------------------ Leads

describe('lead_unhandled — lead non traité 24 h', () => {
  it('relance le commercial attribué une seule fois, pas les leads contactés ou récents, et mesure la conversion', async () => {
    const sales = await mkStaff('commercial@wisal.ma');
    const late = await mkLead({ assigneeId: sales.id, createdAt: ago(25 * H) });
    await mkLead({ assigneeId: sales.id, createdAt: ago(2 * H) });
    await mkLead({ assigneeId: sales.id, createdAt: ago(30 * H), firstContactAt: ago(20 * H) });
    const r = await runRule(db, 'lead_unhandled');
    expect(r).toMatchObject({ sent: 1 });
    expect(mailsTo('commercial@wisal.ma')).toHaveLength(1);
    expect(mailsTo('commercial@wisal.ma')[0]!.subject).toContain(late.reference);
    expect(await db.select().from(staffNotifications)).toHaveLength(1);
    // Idempotence (worker relancé) : aucune seconde relance
    expect((await runRule(db, 'lead_unhandled'))!.sent).toBe(0);
    expect(mailsTo('commercial@wisal.ma')).toHaveLength(1);
    await db.update(leads).set({ firstContactAt: new Date() }).where(eq(leads.id, late.id));
    expect((await runRule(db, 'lead_unhandled'))!.converted).toBe(1);
  });

  it('admin-11 : destinataire d’exemple (@exemple.wisal.ma) → aucune ligne « En file » éternelle dans le journal', async () => {
    const demo = await mkStaff('commercial@exemple.wisal.ma');
    await mkLead({ assigneeId: demo.id, createdAt: ago(25 * H) });
    await runRule(db, 'lead_unhandled');
    const rows = await db.execute(sql`select status from email_deliveries where 'commercial@exemple.wisal.ma' = any(recipients)`);
    expect(rows.rows).toHaveLength(0);
    expect(mailsTo('commercial@exemple.wisal.ma')).toHaveLength(0);
  });

  it('désactivée : rien ne part ; délai réglable', async () => {
    await mkLead({ createdAt: ago(5 * H) });
    await setRule('lead_unhandled', { enabled: false });
    expect((await runRule(db, 'lead_unhandled'))!.sent).toBe(0);
    await setRule('lead_unhandled', { params: { hours: 4 } });
    expect((await runRule(db, 'lead_unhandled'))!.sent).toBe(1);
  });

  it('deux exécutions simultanées (redémarrage du worker) : une seule relance', async () => {
    const sales = await mkStaff('c2@wisal.ma');
    await mkLead({ assigneeId: sales.id, createdAt: ago(25 * H) });
    await Promise.all([runRule(db, 'lead_unhandled'), runRule(db, 'lead_unhandled')]);
    expect(await sends('lead_unhandled')).toHaveLength(1);
    expect(mailsTo('c2@wisal.ma')).toHaveLength(1);
  });
});

describe('lead_routing — répartition automatique', () => {
  it('attribue en tour de rôle selon la règle rubrique/ville, ignore les leads sans règle', async () => {
    const a = await mkStaff();
    const b = await mkStaff();
    // Seuls des commerciaux reçoivent des demandes (A06-2)
    await db.insert(staffGrants).values([a, b].map((u) => ({ userId: u.id, relation: 'sales' })));
    await db.insert(leadRoutingRules).values({ rubric: 'equip', city: 'Rabat', assigneeIds: [a.id, b.id] });
    const l1 = await mkLead({ city: 'Rabat', createdAt: ago(H) });
    const l2 = await mkLead({ city: 'Rabat', createdAt: ago(H) });
    const l3 = await mkLead({ rubric: 'immo', city: 'Rabat', createdAt: ago(H) });
    const fresh = await mkLead({ city: 'Rabat' });
    expect((await runRule(db, 'lead_routing'))!.sent).toBe(2);
    const rows = await db.select().from(leads);
    const by = (id: string) => rows.find((r) => r.id === id)!.assigneeId;
    expect(new Set([by(l1.id), by(l2.id)])).toEqual(new Set([a.id, b.id]));
    expect(by(l3.id)).toBeNull();
    expect(by(fresh.id)).toBeNull(); // délai de grâce : l'équipe peut attribuer à la main
    const ev = await db.select().from(leadEvents).where(eq(leadEvents.leadId, l1.id));
    expect(ev[0]?.meta).toMatchObject({ auto: true });
  });
});

describe('quote_followup_crm — devis du CRM', () => {
  it('relance le commercial d’un lead resté à l’étape devis, converti au changement d’étape', async () => {
    const sales = await mkStaff('devis@wisal.ma');
    const l = await mkLead({ assigneeId: sales.id, stageId: await stageId('offer'), createdAt: ago(10 * D), firstContactAt: ago(9 * D) });
    await db.insert(leadEvents).values({ leadId: l.id, type: 'stage_changed', createdAt: ago(4 * D) });
    const recent = await mkLead({ stageId: await stageId('offer'), firstContactAt: ago(D) });
    await db.insert(leadEvents).values({ leadId: recent.id, type: 'stage_changed', createdAt: ago(D) });
    expect((await runRule(db, 'quote_followup_crm'))!.sent).toBe(1);
    expect(mailsTo('devis@wisal.ma')[0]!.subject).toContain(l.reference);
    await db.update(leads).set({ stageId: await stageId('won') }).where(eq(leads.id, l.id));
    expect((await runRule(db, 'quote_followup_crm'))!.converted).toBe(1);
  });
});

// ------------------------------------------------------------------ Devis, panier, paiement

describe('quote_followup_supply — relance devis J+3', () => {
  it('relance un devis sans commande ; pas si commande passée ; respecte les préférences', async () => {
    const u = await mkUser();
    const other = await mkUser();
    const mute = await mkUser();
    for (const who of [u, other, mute]) {
      await db.insert(supplyQuotes).values({ number: `DEV-${who.id.slice(0, 6)}`, userId: who.id, lines: [], subtotalCents: 1_248_000, validUntil: new Date(Date.now() + 10 * D), createdAt: ago(4 * D) });
    }
    await supplyOrder(other.id, { createdAt: ago(D) });
    await setPreferences(db, mute.id, { demandes: { email: false, inApp: false } });
    expect((await runRule(db, 'quote_followup_supply'))!.sent).toBe(1);
    expect(mailsTo(u.email)).toHaveLength(1);
    expect(mailsTo(u.email)[0]!.text).toContain('12 480');
    expect(await bells(u.id)).toHaveLength(1);
    expect(mailsTo(other.email)).toHaveLength(0);
    expect(mailsTo(mute.email)).toHaveLength(0);
    expect((await sends('quote_followup_supply')).find((s) => s.userId === mute.id)?.status).toBe('skipped_pref');
  });
});

describe('quote_followup_project — devis Aménagement et travaux', () => {
  it('invite le praticien à comparer les devis reçus, converti quand le projet avance', async () => {
    const dr = await mkUser();
    const pro = await mkUser({ accountType: 'supplier' });
    const [org] = await db.insert(organizations).values({ type: 'design_firm', name: 'Atelier A' }).returning();
    const [profile] = await db.insert(proProfiles).values({ organizationId: org!.id, slug: 'atelier-a', rubrics: ['design'], headline: 'Architecte', status: 'published' }).returning();
    const lead = await mkLead({ rubric: 'design', requesterId: dr.id, guestEmail: null });
    const [req] = await db.insert(projectRequests).values({ leadId: lead.id, rubric: 'design', city: 'Rabat', status: 'quoted' }).returning();
    const [fw] = await db.insert(projectForwards).values({ requestId: req!.id, profileId: profile!.id, forwardedById: pro.id, status: 'quoted' }).returning();
    await db.insert(projectQuotes).values({ forwardId: fw!.id, message: 'Devis', createdById: pro.id, createdAt: ago(4 * D) });
    expect((await runRule(db, 'quote_followup_project'))!.sent).toBe(1);
    expect(mailsTo(dr.email)[0]!.subject).toContain('1 devis');
    expect((await bells(dr.id))[0]!.link).toBe(`/espace/projets/demandes/${req!.id}`);
    await db.update(projectRequests).set({ status: 'in_progress' }).where(eq(projectRequests.id, req!.id));
    expect((await runRule(db, 'quote_followup_project'))!.converted).toBe(1);
  });
});

describe('cart_abandoned — panier abandonné J+1', () => {
  it('une relance pour un panier de plus de 24 h, pas pour un panier récent ni commandé, plafond hebdomadaire', async () => {
    const { variant } = await supplyVariant(5000);
    const u = await mkUser();
    const recent = await mkUser();
    for (const [who, age] of [[u, 30 * H], [recent, 2 * H]] as const) {
      const [c] = await db.insert(supplyCarts).values({ userId: who.id }).returning();
      await db.insert(supplyCartItems).values({ cartId: c!.id, variantId: variant.id, qty: 3, addedAt: ago(age) });
    }
    expect((await runRule(db, 'cart_abandoned'))!.sent).toBe(1);
    expect(mailsTo(u.email)[0]!.text).toContain('150 MAD');
    expect(mailsTo(recent.email)).toHaveLength(0);
    await supplyOrder(u.id);
    expect((await runRule(db, 'cart_abandoned'))!.converted).toBe(1);
  });

  it('plafond par utilisateur et par semaine', async () => {
    const { variant } = await supplyVariant();
    const u = await mkUser();
    const [c] = await db.insert(supplyCarts).values({ userId: u.id }).returning();
    await db.insert(supplyCartItems).values({ cartId: c!.id, variantId: variant.id, qty: 1, addedAt: ago(30 * H) });
    for (let i = 0; i < 3; i++) await db.insert(automationSends).values({ ruleKey: 'welcome_d3', subjectKey: `x${i}`, userId: u.id, status: 'sent', capped: true });
    expect((await runRule(db, 'cart_abandoned'))!.sent).toBe(0);
    expect((await sends('cart_abandoned'))[0]!.status).toBe('skipped_cap');
    expect(mailsTo(u.email)).toHaveLength(0);
  });
});

describe('payment_failed — paiement échoué', () => {
  it('relance avec le lien pour payer, une seule fois par objet, pas si payé ensuite', async () => {
    const u = await mkUser();
    const v = await mkUser();
    const base = { provider: 'cmi' as const, payableType: 'credit_pack' as const, amountCents: 125_000, expiresAt: new Date(), createdAt: ago(2 * H), updatedAt: ago(H) };
    await db.insert(payments).values({ ...base, reference: 'R1', payableId: 'pack-1', userId: u.id, payerEmail: u.email, status: 'failed' });
    await db.insert(payments).values({ ...base, reference: 'R1b', payableId: 'pack-1', userId: u.id, payerEmail: u.email, status: 'expired' });
    await db.insert(payments).values({ ...base, reference: 'R2', payableId: 'pack-2', userId: v.id, payerEmail: v.email, status: 'failed' });
    await db.insert(payments).values({ ...base, reference: 'R3', payableId: 'pack-2', userId: v.id, payerEmail: v.email, status: 'paid', paidAt: new Date() });
    expect((await runRule(db, 'payment_failed'))!.sent).toBe(1);
    expect(mailsTo(u.email)).toHaveLength(1);
    expect(mailsTo(u.email)[0]!.text).toContain('/espace/credits');
    expect(mailsTo(v.email)).toHaveLength(0);
    await db.insert(payments).values({ ...base, reference: 'R4', payableId: 'pack-1', userId: u.id, payerEmail: u.email, status: 'paid', paidAt: new Date(Date.now() + 1000) });
    expect((await runRule(db, 'payment_failed'))!.converted).toBe(1);
  });

  it('#57 : mise en avant d’une offre d’emploi échouée → écran des offres avec le choix de formule ; commande annulée → rien', async () => {
    const u = await mkUser();
    const job = await mkListing(u.id, { rubric: 'career', status: 'published' });
    const [o] = await db.insert(promotionOrders).values({ listingId: job.id, userId: u.id, offerKey: 'semaine', label: '7 jours', days: 7, priority: 5, priceCents: 25000 }).returning();
    const [gone] = await db.insert(promotionOrders).values({ listingId: job.id, userId: u.id, offerKey: 'semaine', label: '7 jours', days: 7, priority: 5, priceCents: 25000, status: 'cancelled' }).returning();
    const base = { provider: 'cmi' as const, payableType: 'promotion' as const, amountCents: 25000, expiresAt: new Date(), createdAt: ago(2 * H), updatedAt: ago(H), userId: u.id, payerEmail: u.email, status: 'failed' as const };
    await db.insert(payments).values({ ...base, reference: 'P1', payableId: o!.id });
    await db.insert(payments).values({ ...base, reference: 'P2', payableId: gone!.id });
    await db.insert(payments).values({ ...base, reference: 'P3', payableId: randomUUID() }); // commande effacée avec son annonce
    expect((await runRule(db, 'payment_failed'))!.sent).toBe(1);
    expect(mailsTo(u.email)[0]!.text).toContain(`/espace/career/offres?promouvoir=${job.id}`);
  });
});

// ------------------------------------------------------------------ Annonces, mises en avant, recrutement

describe('listing_expiring — annonce expirant J-3', () => {
  it('rappel avec renouvellement en un clic, cloche, délai réglable, renouvellement par le lien', async () => {
    const owner = await registeredAgent({ email: 'proprio@exemple.ma', accountType: 'owner', organizationName: undefined });
    const [me] = await db.select().from(users).where(eq(users.email, 'proprio@exemple.ma'));
    const l = await mkListing(me!.id, { status: 'published', publishedAt: ago(55 * D), expiresAt: new Date(Date.now() + 5 * D) });
    expect((await runListingLifecycle(db)).reminded).toBe(0); // J-5 : trop tôt avec J-3
    await setRule('listing_expiring', { params: { daysBefore: 7 } });
    devOutbox.length = 0;
    expect((await runListingLifecycle(db)).reminded).toBe(1);
    expect(devOutbox[0]!.text).toContain(`/espace/annonces?renouveler=${l.id}`);
    expect((await bells(me!.id))[0]!.link).toBe(`/espace/annonces?renouveler=${l.id}`);
    const info = await owner.get(`/api/account/listings/${l.id}`);
    expect(info.body).toMatchObject({ title: l.title, renewable: true });
    const intruder = await registeredAgent({ email: 'autre@exemple.ma' });
    expect((await intruder.post(`/api/account/listings/${l.id}/renew`)).status).toBe(403);
    expect((await owner.post(`/api/account/listings/${l.id}/renew`)).status).toBe(200);
    expect((await runRule(db, 'listing_expiring'))!.converted).toBe(1);
  });
});

describe('promotion_ending — mise en avant qui se termine', () => {
  it('prévient l’annonceur d’une mise en avant sponsorisée, pas d’une sélection éditoriale', async () => {
    const u = await mkUser();
    const l = await mkListing(u.id, { status: 'published', publishedAt: ago(D), expiresAt: new Date(Date.now() + 50 * D) });
    await db.insert(listingPromotions).values({ listingId: l.id, kind: 'sponsored', startsAt: ago(5 * D), endsAt: new Date(Date.now() + 2 * D) });
    await db.insert(listingPromotions).values({ listingId: l.id, kind: 'editorial', startsAt: ago(5 * D), endsAt: new Date(Date.now() + 2 * D) });
    expect((await runRule(db, 'promotion_ending'))!.sent).toBe(1);
    expect(mailsTo(u.email)[0]!.text).toContain(`/espace/annonces?promouvoir=${l.id}`);
  });

  it('#57 : une offre d’emploi mène à l’écran des offres du recruteur, une cession à « Mes cessions »', async () => {
    const u = await mkUser();
    const job = await mkListing(u.id, { rubric: 'career', status: 'published', publishedAt: ago(D), expiresAt: new Date(Date.now() + 50 * D) });
    const cession = await mkListing(u.id, { rubric: 'transfer', status: 'published', publishedAt: ago(D), expiresAt: new Date(Date.now() + 50 * D) });
    for (const l of [job, cession]) await db.insert(listingPromotions).values({ listingId: l.id, kind: 'sponsored', startsAt: ago(5 * D), endsAt: new Date(Date.now() + 2 * D) });
    expect((await runRule(db, 'promotion_ending'))!.sent).toBe(2);
    const texts = mailsTo(u.email).map((m) => m.text).join('\n');
    expect(texts).toContain(`/espace/career/offres?promouvoir=${job.id}`);
    expect(texts).toContain(`/espace/cessions?promouvoir=${cession.id}`);
    expect(texts).not.toContain('/espace/annonces?promouvoir=');
  });
});

describe('candidate_digest — candidats correspondants', () => {
  it('un résumé par recruteur avec les profils CVthèque partageant un tag, sans coordonnées', async () => {
    const recruiter = await mkUser({ accountType: 'practitioner' });
    const cand = await mkUser({ accountType: 'candidate' });
    const hidden = await mkUser({ accountType: 'candidate' });
    const [tag] = await db.insert(tags).values({ slug: 'implanto', facet: 'skill', labelFr: 'Implantologie', norm: 'implantologie' }).returning();
    const job = await mkListing(recruiter.id, { rubric: 'career', status: 'published', title: 'Assistant(e) dentaire — Agdal' });
    await db.insert(tagLinks).values({ tagId: tag!.id, target: 'listing', listingId: job.id });
    for (const [c, visibility] of [[cand, 'searchable'], [hidden, 'applications_only']] as const) {
      await db.insert(candidateProfiles).values({ userId: c.id, headline: 'Assistante', profession: 'dental_assistant', experienceLevel: 'confirmed', yearsExperience: 3, city: 'Rabat', visibility });
      await db.insert(tagLinks).values({ tagId: tag!.id, target: 'candidate', candidateId: c.id });
    }
    expect((await runRule(db, 'candidate_digest'))!.sent).toBe(1);
    const m = mailsTo(recruiter.email)[0]!;
    expect(m.subject).toContain('1 nouveau');
    // Libellé français du métier, jamais son code (A03-14)
    expect(m.html).toContain('Assistant(e) dentaire — Rabat, 3 an(s)');
    expect(m.html + m.text).not.toContain('dental_assistant');
    expect(m.html).not.toContain(cand.email);
    expect(m.html).not.toContain(cand.lastName);
  });
});

// ------------------------------------------------------------------ Engagement : cloche d'abord, e-mail en mode Pro

describe('draft_abandoned — brouillon abandonné (engagement)', () => {
  it('offre gratuite : cloche seulement ; mode Pro : e-mail en plus', async () => {
    const u = await mkUser();
    await mkListing(u.id, { status: 'draft', updatedAt: ago(30 * H) });
    expect((await runRule(db, 'draft_abandoned'))!.sent).toBe(1);
    expect(await bells(u.id)).toHaveLength(1);
    expect(mailsTo(u.email)).toHaveLength(0);
    const v = await mkUser();
    await mkListing(v.id, { status: 'draft', updatedAt: ago(30 * H) });
    await proMode(true);
    expect((await runRule(db, 'draft_abandoned'))!.sent).toBe(1);
    expect(mailsTo(v.email)).toHaveLength(1);
    const row = (await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'auto_draft_abandoned')))[0]!;
    expect(row.priority).toBe('engagement');
  });

  it('désinscription en un clic : l’e-mail d’engagement est bloqué par la liste de suppression, la cloche reste', async () => {
    await proMode(true);
    const u = await mkUser();
    await db.insert(emailSuppressions).values({ email: u.email.toLowerCase(), reason: 'unsubscribe' });
    await mkListing(u.id, { status: 'draft', updatedAt: ago(30 * H) });
    await runRule(db, 'draft_abandoned');
    expect(await bells(u.id)).toHaveLength(1);
    expect(mailsTo(u.email)).toHaveLength(0);
    expect((await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'auto_draft_abandoned')))[0]!.status).toBe('suppressed');
  });
});

describe('profile_incomplete — profil candidat incomplet', () => {
  it('liste ce qui manque, pas pour un profil complet', async () => {
    const c = await mkUser({ accountType: 'candidate', createdAt: ago(3 * D) });
    const full = await mkUser({ accountType: 'candidate', createdAt: ago(3 * D) });
    await db.insert(candidateProfiles).values({ userId: full.id, headline: 'H', profession: 'P', experienceLevel: 'x', city: 'Rabat', summary: 'Résumé', skills: ['a'], experiences: [{ title: 't', employer: 'e', from: '2020' }], cvDocumentId: randomUUID() });
    expect((await runRule(db, 'profile_incomplete'))!.sent).toBe(1);
    expect((await bells(c.id))[0]!.title).toContain('0 %');
    expect(await bells(full.id)).toHaveLength(0);
  });
});

describe('welcome_d3 / welcome_d7 — accueil par profil', () => {
  it('conseil adapté au profil, J+3 seulement pour les comptes de 3 jours', async () => {
    const c = await mkUser({ accountType: 'candidate', createdAt: ago(3 * D + H) });
    const young = await mkUser({ createdAt: ago(D) });
    expect((await runRule(db, 'welcome_d3'))!.sent).toBe(1);
    expect((await bells(c.id))[0]!.body).toContain('CV');
    expect((await bells(c.id))[0]!.link).toBe('/espace/career/profil');
    expect(await bells(young.id)).toHaveLength(0);
  });
});

describe('review_request — avis après commande', () => {
  it('demande un avis après livraison, pas si un avis a été laissé', async () => {
    const u = await mkUser();
    const o = await supplyOrder(u.id, { status: 'delivered', email: u.email, updatedAt: ago(6 * D), createdAt: ago(10 * D) });
    expect((await runRule(db, 'review_request'))!.sent).toBe(1);
    expect((await bells(u.id))[0]!.title).toContain(o.code);
    const { product } = await supplyVariant();
    await db.insert(supplyReviews).values({ productId: product.id, userId: u.id, rating: 5, createdAt: new Date(Date.now() + 1000) } as typeof supplyReviews.$inferInsert);
    expect((await runRule(db, 'review_request'))!.converted).toBe(1);
  });
});

describe('newsletter_monthly — brouillon validé par l’équipe', () => {
  it('envoi interrompu : le brouillon reste validé, la reprise n’écrit qu’aux abonnés restants (A09-11)', async () => {
    await db.insert(newsletterSubscribers).values(['a', 'b', 'c'].map((n) => ({ email: `${n}@exemple.ma`, status: 'confirmed' as const })));
    const [d] = await db.insert(newsletterDrafts).values({ period: '2026-11', subject: 'Novembre', body: '<p>Bonjour</p>', status: 'approved' }).returning();
    const recus = () => devOutbox.filter((m) => m.tag === 'newsletter_issue').map((m) => m.to).sort();
    await db.execute(sql.raw(`create or replace function test_refus() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`));
    await db.execute(sql.raw(`create trigger test_refus before insert on email_deliveries for each row when (new.recipients[1] = 'b@exemple.ma') execute function test_refus()`));
    try {
      await sendNewsletterDraft(db, d!.id);
    } finally {
      await db.execute(sql.raw('drop trigger test_refus on email_deliveries'));
    }
    const statut = async () => (await db.select().from(newsletterDrafts).where(eq(newsletterDrafts.id, d!.id)))[0]!;
    expect(recus()).toEqual(['a@exemple.ma', 'c@exemple.ma']);
    expect((await statut()).status).toBe('approved');
    await sendNewsletterDraft(db, d!.id);
    expect(recus()).toEqual(['a@exemple.ma', 'b@exemple.ma', 'c@exemple.ma']);
    expect(await statut()).toMatchObject({ status: 'sent', recipients: 3 });
    expect(await sendNewsletterDraft(db, d!.id)).toBe(0);
  });

  it('envoi commencé : texte figé, ni modification ni abandon, une seule version reçue (F2)', async () => {
    const admin = await staffAgent('notif@wisal.ma', 'notifications_manager');
    await proMode(true);
    await db.insert(newsletterSubscribers).values(['a', 'b', 'c'].map((n) => ({ email: `${n}@exemple.ma`, status: 'confirmed' as const })));
    const [d] = await db.insert(newsletterDrafts).values({ period: '2026-11', subject: 'Version 1', body: '<p>Texte 1</p>', status: 'approved' }).returning();
    const url = `/api/admin/automations/newsletter/${d!.id}`;
    const modifier = () => admin.a.put(url).set('X-CSRF-Token', admin.csrf).send({ subject: 'Version 2', body: '<p>Texte 2</p>' }).then((r) => r);
    const lire = async () => (await admin.get('/api/admin/automations/newsletter')).body.items.find((x: { id: string }) => x.id === d!.id);
    const lettres = () => devOutbox.filter((m) => m.tag === 'newsletter_issue');
    const pendant: number[] = [];
    setMailTransport(async (m) => {
      if (m.tag === 'newsletter_issue' && !pendant.length) {
        const res = await modifier();
        pendant.push(res.status, (await admin.post(`${url}/discard`)).status);
        expect(res.body.code).toBe('NEWSLETTER_SENDING');
        expect(await lire()).toMatchObject({ status: 'approved', subject: 'Version 1', sentAt: null, sending: true });
      }
      devOutbox.push(m);
      return { id: null };
    });
    await db.execute(sql.raw(`create or replace function test_refus() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`));
    await db.execute(sql.raw(`create trigger test_refus before insert on email_deliveries for each row when (new.recipients[1] = 'b@exemple.ma') execute function test_refus()`));
    try {
      await sendNewsletterDraft(db, d!.id);
    } finally {
      await db.execute(sql.raw('drop trigger test_refus on email_deliveries'));
      setMailTransport();
    }
    expect(pendant).toEqual([409, 409]);
    expect((await modifier()).status).toBe(409); // interrompu, mais deux personnes ont déjà la version 1
    await sendNewsletterDraft(db, d!.id);
    expect(lettres().map((m) => `${m.to} ${m.subject}`).sort()).toEqual(['a', 'b', 'c'].map((n) => `${n}@exemple.ma Version 1`));
    expect(await lire()).toMatchObject({ status: 'sent', subject: 'Version 1', recipients: 3, sending: false });
    expect((await modifier()).body.code).toBe('ALREADY_SENT');
  });

  it('une personne servie au premier passage, puis journal en panne au second : toujours figée (S3)', async () => {
    const admin = await staffAgent('notif@wisal.ma', 'notifications_manager');
    await db.insert(newsletterSubscribers).values(['a', 'b', 'c'].map((n) => ({ email: `${n}@exemple.ma`, status: 'confirmed' as const })));
    const [d] = await db.insert(newsletterDrafts).values({ period: '2026-11', subject: 'Version 1', body: '<p>Texte 1</p>', status: 'approved' }).returning();
    const panne = async (condition: string) => {
      await db.execute(sql.raw(`create or replace function test_refus() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`));
      await db.execute(sql.raw(`create trigger test_refus before insert on email_deliveries for each row when (${condition}) execute function test_refus()`));
      try {
        await sendNewsletterDraft(db, d!.id);
      } finally {
        await db.execute(sql.raw('drop trigger test_refus on email_deliveries'));
      }
    };
    await panne(`new.recipients[1] <> 'a@exemple.ma'`);
    // Deuxième passage : aucune ligne ne peut être écrite, et l'abonné déjà servi s'est désinscrit
    await db.update(newsletterSubscribers).set({ status: 'unsubscribed' }).where(eq(newsletterSubscribers.email, 'a@exemple.ma'));
    await panne('true');
    const res = await admin.a.put(`/api/admin/automations/newsletter/${d!.id}`).set('X-CSRF-Token', admin.csrf).send({ subject: 'Version 2', body: '<p>Texte 2</p>' });
    expect([res.status, res.body.code]).toEqual([409, 'NEWSLETTER_SENDING']);
    await sendNewsletterDraft(db, d!.id);
    expect(new Set(devOutbox.filter((m) => m.tag === 'newsletter_issue').map((m) => m.subject))).toEqual(new Set(['Version 1']));
  });

  it('modification arrivée juste avant l’envoi : rien ne part sans nouvelle validation (F2)', async () => {
    await db.insert(newsletterSubscribers).values({ email: 'a@exemple.ma', status: 'confirmed' });
    const [d] = await db.insert(newsletterDrafts).values({ period: '2026-11', subject: 'Version 1', body: '<p>Texte 1</p>', status: 'approved' }).returning();
    let envoi: Promise<number>;
    await db.transaction(async (tx) => {
      await tx.update(newsletterDrafts).set({ subject: 'Version 2', status: 'draft' }).where(eq(newsletterDrafts.id, d!.id));
      envoi = sendNewsletterDraft(db, d!.id);
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(await envoi!).toBe(0);
    expect(devOutbox.filter((m) => m.tag === 'newsletter_issue')).toHaveLength(0);
  });

  it('prépare le brouillon du mois ; envoi refusé hors mode Pro ; parti aux abonnés confirmés en mode Pro', async () => {
    await db.insert(cmsPages).values({ type: 'article', slug: 'fauteuil', title: 'Bien choisir son fauteuil', status: 'published', publishedAt: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 10)), blocks: [], seo: {} } as typeof cmsPages.$inferInsert);
    await db.insert(newsletterSubscribers).values([{ email: 'abonne@exemple.ma', status: 'confirmed' }, { email: 'attente@exemple.ma', status: 'pending' }]);
    await setRule('newsletter_monthly', { channel: 'email', params: { dayOfMonth: 1 } });
    await runRule(db, 'newsletter_monthly');
    const [d] = await db.select().from(newsletterDrafts);
    expect(d!.body).toContain('Bien choisir son fauteuil');
    expect(d!.status).toBe('draft');
    const admin = await staffAgent('notif@wisal.ma', 'notifications_manager');
    const refused = await admin.post(`/api/admin/automations/newsletter/${d!.id}/send`);
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code ?? refused.body.code).toBe('PRO_MODE_REQUIRED');
    expect(devOutbox.filter((m) => m.tag === 'newsletter_issue')).toHaveLength(0);
    await proMode(true);
    await runRule(db, 'newsletter_monthly'); // le brouillon validé part au passage en mode Pro
    expect(devOutbox.filter((m) => m.tag === 'newsletter_issue').map((m) => m.to)).toEqual(['abonne@exemple.ma']);
    expect((await db.select().from(newsletterDrafts))[0]!.status).toBe('sent');
  });
});

// ------------------------------------------------------------------ Qualité et modération

describe('listing_prescreen — pré-tri des annonces', () => {
  it('détecte coordonnées, mots interdits et doublons ; file de modération priorisée ; alerte de l’équipe', async () => {
    const u = await mkUser();
    const clean = await mkListing(u.id, { status: 'pending_review', title: 'Local propre', description: 'Plateau de 120 m² lumineux au rez-de-chaussée, accès handicapé, parking privé.' });
    const bad = await mkListing(u.id, { status: 'pending_review', title: 'Cabinet à céder', description: 'Appelez le 06 61 23 45 67 ou écrivez sur WhatsApp, paiement en crypto accepté pour aller vite.' });
    await mkListing(u.id, { status: 'published', title: 'Cabinet à céder', createdAt: ago(10 * D) });
    await runRule(db, 'listing_prescreen');
    const pre = await db.select().from(listingPrescreens);
    const badRow = pre.find((p) => p.listingId === bad.id)!;
    expect(badRow.flags.map((f) => f.code).sort()).toEqual(['banned_word', 'contact_in_text', 'contact_in_text', 'duplicate']);
    expect(pre.find((p) => p.listingId === clean.id)!.score).toBe(0);
    const staff = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'moderation_queue'));
    expect(staff).toHaveLength(1);
    const mod = await staffAgent('modo@wisal.ma', 'moderator');
    const q = await mod.get('/api/admin/moderation/listings');
    expect(q.body.items[0].id).toBe(bad.id);
    expect(q.body.items[0].prescreen.score).toBeGreaterThan(100);
    // Liste de mots modifiable
    await setRule('listing_prescreen', { channel: 'bell', params: { bannedWords: ['lumineux'] } });
    await db.update(listings).set({ updatedAt: new Date() }).where(eq(listings.id, clean.id));
    await runRule(db, 'listing_prescreen');
    expect((await db.select().from(listingPrescreens).where(eq(listingPrescreens.listingId, clean.id)))[0]!.flags[0]!.code).toBe('banned_word');
    expect(normalize('Réplique  À vendre!')).toBe('replique a vendre');
  });
});

describe('verification_reminder — vérifications en attente', () => {
  it('une notification par jour avec le détail, rien si la file est vide', async () => {
    expect((await runRule(db, 'verification_reminder'))!.sent).toBe(0);
    await db.insert(organizations).values({ type: 'lab', name: 'Labo', createdAt: ago(3 * D) });
    await mkUser({ professionalVerification: 'pending', updatedAt: ago(3 * D) });
    expect((await runRule(db, 'verification_reminder'))!.sent).toBe(1);
    expect((await runRule(db, 'verification_reminder'))!.sent).toBe(0);
    const [n] = await db.select().from(staffNotifications);
    expect(n!.summary).toContain('1 structure');
  });
});

describe('inactive_accounts — comptes inactifs (loi 09-08)', () => {
  it('coupé par l’équipe : rien ; actif (défaut) : avertit puis anonymise après le délai, sauf reconnexion', async () => {
    const sleeping = await mkUser({ lastLoginAt: ago(800 * D), createdAt: ago(900 * D) });
    const back = await mkUser({ lastLoginAt: ago(800 * D), createdAt: ago(900 * D) });
    await mkUser({ lastLoginAt: ago(10 * D) });
    await mkUser({ lastLoginAt: ago(800 * D), createdAt: ago(900 * D), isExample: true }); // compte de démonstration : jamais touché
    await setRule('inactive_accounts', { enabled: false, channel: 'email' });
    expect((await runRule(db, 'inactive_accounts'))!.sent).toBe(0);
    await db.delete(automationRules).where(eq(automationRules.key, 'inactive_accounts')); // réglage par défaut : actif, par e-mail
    expect((await runRule(db, 'inactive_accounts'))!.sent).toBe(2);
    expect(mailsTo(sleeping.email)[0]!.subject).toContain('anonymisé');
    // Délai écoulé ; l'un des deux s'est reconnecté
    await db.update(automationSends).set({ createdAt: ago(31 * D) }).where(eq(automationSends.ruleKey, 'inactive_accounts'));
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, back.id));
    const r = await runRule(db, 'inactive_accounts');
    expect(r!.converted).toBe(1);
    const [s] = await db.select().from(users).where(eq(users.id, sleeping.id));
    expect(s!.email).toBe(`supprime-${sleeping.id}@wisal.invalid`);
    expect(s!.status).toBe('disabled');
    const [b] = await db.select().from(users).where(eq(users.id, back.id));
    expect(b!.status).toBe('active');
  });
});

// ------------------------------------------------------------------ Exploitation

describe('weekly_report — rapport hebdomadaire', () => {
  it('chiffres de la semaine dans le centre de notifications et par e-mail aux destinataires réglés', async () => {
    const actor = await mkStaff();
    await setSetting(db, 'notifications.team', { new_lead: { enabled: true, recipients: [] }, overdue_callback: { enabled: true, recipients: [] }, chat_message: { enabled: true, recipients: [] }, daily_summary: { enabled: true, recipients: [] }, weekly_report: { enabled: true, recipients: ['direction@wisal.ma'] } }, actor.id);
    await mkUser({ createdAt: ago(2 * D) });
    await mkLead({ createdAt: ago(2 * D) });
    expect((await runRule(db, 'weekly_report'))!.sent).toBe(1);
    const m = mailsTo('direction@wisal.ma')[0]!;
    expect(m.html).toContain('Inscriptions');
    expect(m.audience).toBe('team');
    expect((await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'weekly_report')))).toHaveLength(1);
    expect((await runRule(db, 'weekly_report'))!.sent).toBe(0); // une fois par semaine
  });
});

describe('backup_check — contrôle des sauvegardes', () => {
  const file = path.resolve('storage-test/.derniere-reussite');
  afterEach(() => {
    (env as { BACKUP_STATUS_FILE?: string }).BACKUP_STATUS_FILE = undefined;
  });
  it('alerte si la dernière sauvegarde a plus de 26 h ou si le témoin manque ; rien si récente ou non configuré', async () => {
    expect((await runRule(db, 'backup_check'))!.sent).toBe(0); // non configuré
    await mkdir(path.dirname(file), { recursive: true });
    (env as { BACKUP_STATUS_FILE?: string }).BACKUP_STATUS_FILE = file;
    await writeFile(file, String(Math.floor(Date.now() / 1000) - 3600));
    expect((await runRule(db, 'backup_check'))!.sent).toBe(0);
    await writeFile(file, String(Math.floor(Date.now() / 1000) - 30 * 3600));
    expect((await runRule(db, 'backup_check'))!.sent).toBe(1);
    const [n] = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'backup_alert'));
    expect(n!.summary).toContain('il y a 30 h');
    await rm(file, { force: true });
  });
});

describe('orphan_files — fichiers orphelins', () => {
  // Racine de stockage dédiée : le test ne touche pas aux fichiers des autres suites
  const root = path.resolve('storage-test-orphelins');
  const before = env.STORAGE_LOCAL_ROOT;
  beforeEach(() => {
    (env as { STORAGE_LOCAL_ROOT: string }).STORAGE_LOCAL_ROOT = root;
  });
  afterAll(async () => {
    (env as { STORAGE_LOCAL_ROOT: string }).STORAGE_LOCAL_ROOT = before;
    await rm(root, { recursive: true, force: true });
  });
  it('quarantaine par défaut (stockage léger) ; mode rapport sans rien supprimer ; fichiers référencés ou récents jamais touchés', async () => {
    const u = await mkUser();
    const keep = randomUUID();
    const orphan = randomUUID();
    const recent = randomUUID();
    const l = await mkListing(u.id);
    const { listingPhotos } = await import('../src/db/schema.js');
    await db.insert(listingPhotos).values({ listingId: l.id, storageKey: `listings/${keep}`, width: 10, height: 10 } as typeof listingPhotos.$inferInsert);
    const dir = path.join(root, 'public', 'listings');
    await mkdir(dir, { recursive: true });
    const old = new Date(Date.now() - 20 * D);
    for (const id of [keep, orphan, recent]) await writeFile(path.join(dir, `${id}-lg.webp`), 'x');
    for (const id of [keep, orphan]) await utimes(path.join(dir, `${id}-lg.webp`), old, old);
    await setRule('orphan_files', { channel: 'bell', params: { mode: 'report' } });
    expect((await runRule(db, 'orphan_files'))!.candidates).toBe(1);
    expect(await readdir(dir)).toContain(`${orphan}-lg.webp`);
    const [n] = await db.select().from(staffNotifications);
    expect(n!.title).toContain('1');
    await db.delete(automationSends);
    await setRule('orphan_files', { channel: 'bell', params: { mode: 'quarantine' } });
    await runRule(db, 'orphan_files');
    const left = await readdir(dir);
    expect(left).not.toContain(`${orphan}-lg.webp`);
    expect(left).toEqual(expect.arrayContaining([`${keep}-lg.webp`, `${recent}-lg.webp`]));
    expect(JSON.stringify(await readdir(path.join(root, 'quarantaine'), { recursive: true }))).toContain(orphan);
  });
});

// ------------------------------------------------------------------ Écran admin

describe('API admin « Automatisations »', () => {
  it('liste avec statistiques ; réglages (activation, délai, canal) avec droits ; aperçu ; texte ; exécution manuelle', async () => {
    const sales = await staffAgent('vente@wisal.ma', 'sales');
    const notif = await staffAgent('responsable@wisal.ma', 'notifications_manager');
    const list = await sales.get('/api/admin/automations');
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: { key: string }) => i.key)).toEqual(RULES.map((r) => r.key));
    const cart = list.body.items.find((i: { key: string }) => i.key === 'cart_abandoned');
    expect(cart).toMatchObject({ config: { enabled: true, channel: 'both', params: { hours: 24 } }, stats: { sent: 0 } });
    // Engagement en offre gratuite : e-mail coupé, signalé à l'écran
    expect(list.body.items.find((i: { key: string }) => i.key === 'draft_abandoned').effective).toEqual({ email: false, bell: true });

    expect((await sales.a.patch('/api/admin/automations/cart_abandoned').set('X-CSRF-Token', sales.csrf).send({ enabled: false })).status).toBe(403);
    const off = await notif.a.patch('/api/admin/automations/cart_abandoned').set('X-CSRF-Token', notif.csrf).send({ enabled: false, params: { hours: 48 }, channel: 'bell' });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ enabled: false, channel: 'bell', params: { hours: 48, maxAgeDays: 7 } });
    expect((await notif.a.patch('/api/admin/automations/cart_abandoned').set('X-CSRF-Token', notif.csrf).send({ params: { hours: 0 } })).status).toBe(400);
    expect((await notif.a.patch('/api/admin/automations/lead_routing').set('X-CSRF-Token', notif.csrf).send({ channel: 'email' })).status).toBe(400);
    expect((await notif.a.patch('/api/admin/automations/inconnue').set('X-CSRF-Token', notif.csrf).send({ enabled: true })).status).toBe(400);

    const saved = await notif.a.put('/api/admin/automations/cart_abandoned/template').set('X-CSRF-Token', notif.csrf).send({ subject: 'Votre panier, {{firstName}}', body: '<p>Bonjour {{firstName}} <script>x</script></p><p><a href="{{link}}">Panier</a></p>' });
    expect(saved.status).toBe(204);
    const prev = await notif.post('/api/admin/automations/cart_abandoned/preview', {});
    expect(prev.body.email.subject).toBe('Votre panier, Salma');
    expect(prev.body.email.html).not.toContain('<script');
    expect(prev.body.bell.title).toBe('Votre panier vous attend');
    const draft = await notif.post('/api/admin/automations/cart_abandoned/preview', { subject: 'Essai {{count}}', bellTitle: 'Cloche {{count}}' });
    expect(draft.body.email.subject).toBe('Essai 3');
    expect(draft.body.bell.title).toBe('Cloche 3');

    const detail = await sales.get('/api/admin/automations/cart_abandoned');
    expect(detail.body.template).toMatchObject({ customized: true, subject: 'Votre panier, {{firstName}}' });
    expect((await notif.post('/api/admin/automations/application_received/run')).status).toBe(409);
    expect((await notif.post('/api/admin/automations/lead_unhandled/run')).body).toMatchObject({ enabled: true, sent: 0 });
    const reset = await notif.a.delete('/api/admin/automations/cart_abandoned').set('X-CSRF-Token', notif.csrf);
    expect(reset.body).toMatchObject({ enabled: true, params: { hours: 24 } });

    const g = await notif.a.put('/api/admin/automations/settings/guards').set('X-CSRF-Token', notif.csrf).send({ weeklyCapPerUser: 2, conversionWindowDays: 21 });
    expect(g.body.guards).toEqual({ weeklyCapPerUser: 2, conversionWindowDays: 21 });
    expect((await notif.a.put('/api/admin/automations/settings/guards').set('X-CSRF-Token', notif.csrf).send({ weeklyCapPerUser: 0, conversionWindowDays: 21 })).status).toBe(400);
  });

  it('refusé aux comptes hors équipe', async () => {
    const u = await registeredAgent();
    expect((await u.get('/api/admin/automations')).status).toBe(403);
    expect((await (await agent()).get('/api/admin/automations')).status).toBe(401);
  });
});

// ------------------------------------------------------------------ Préférences

describe('préférences de notification (espace utilisateur)', () => {
  it('par type et par canal ; newsletter ; reprise après désinscription en un clic', async () => {
    const u = await registeredAgent({ email: 'prefs@exemple.ma' });
    const initial = await u.get('/api/account/notification-preferences');
    expect(initial.body.categories.find((c: { key: string }) => c.key === 'commandes')).toMatchObject({ email: true, inApp: true });
    expect(initial.body.locked.length).toBeGreaterThan(0);
    const put = await u.a.put('/api/account/notification-preferences').set('X-CSRF-Token', u.csrf).send({ categories: { commandes: { email: false }, newsletter: { email: true } } });
    expect(put.status).toBe(200);
    expect(put.body.categories.find((c: { key: string }) => c.key === 'commandes')).toMatchObject({ email: false, inApp: true });
    expect(put.body.categories.find((c: { key: string }) => c.key === 'newsletter')).toMatchObject({ email: true });
    const [sub] = await db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'prefs@exemple.ma'));
    expect(sub!.status).toBe('confirmed');
    expect((await u.a.put('/api/account/notification-preferences').set('X-CSRF-Token', u.csrf).send({ categories: { inconnu: { email: false } } })).status).toBe(400);
    await db.insert(emailSuppressions).values({ email: 'prefs@exemple.ma', reason: 'unsubscribe' });
    expect((await u.get('/api/account/notification-preferences')).body.emailPaused).toBe(true);
    const resumed = await u.a.put('/api/account/notification-preferences').set('X-CSRF-Token', u.csrf).send({ resumeEmails: true });
    expect(resumed.body.emailPaused).toBe(false);
    expect(await db.select().from(emailSuppressions).where(and(eq(emailSuppressions.email, 'prefs@exemple.ma')))).toHaveLength(0);
    expect((await (await agent()).get('/api/account/notification-preferences')).status).toBe(401);
  });
});

describe('règles gérées par d’autres modules', () => {
  it('academy_reminder : coupée dans l’admin, aucun rappel ; application_received : envois comptés depuis le journal', async () => {
    const { runReminders } = await import('../src/modules/academy/academy.service.js');
    await setRule('academy_reminder', { enabled: false, channel: 'email' });
    expect(await runReminders(db)).toEqual({ d7: 0, d1: 0 });
    await db.insert(emailDeliveries).values({ template: 'career_application_new', recipients: ['r@exemple.ma'], subject: 'Nouvelle candidature', status: 'sent', audience: 'user' });
    const { listRules } = await import('../src/modules/automations/automations.service.js');
    const app = (await listRules(db)).items.find((i) => i.key === 'application_received')!;
    expect(app.stats.sent).toBe(1);
    expect(app.managedBy).toBe('Emploi');
  });
});

describe('reactivation — campagne de réactivation des comptes inactifs', () => {
  it('6 mois : cloche seule en offre gratuite, personnalisée ; rien avant 6 mois ; idempotente ; réactivé à la reconnexion', async () => {
    const [tag] = await db.insert(tags).values({ slug: 'endo', facet: 'skill', labelFr: 'Endodontie', norm: 'endodontie' }).returning();
    const cand = await mkUser({ accountType: 'candidate', lastLoginAt: ago(200 * D), createdAt: ago(400 * D) });
    await db.insert(candidateProfiles).values({ userId: cand.id, headline: 'H', profession: 'Assistant(e) dentaire', experienceLevel: 'x', city: 'Rabat' });
    await db.insert(tagLinks).values({ tagId: tag!.id, target: 'candidate', candidateId: cand.id });
    const recruiter = await mkUser({ lastLoginAt: new Date() });
    const job = await mkListing(recruiter.id, { rubric: 'career', status: 'published', publishedAt: ago(10 * D), expiresAt: new Date(Date.now() + 5 * D), city: 'Rabat' });
    await db.insert(tagLinks).values({ tagId: tag!.id, target: 'listing', listingId: job.id });
    const recent = await mkUser({ lastLoginAt: ago(60 * D) });
    const demo = await mkUser({ lastLoginAt: ago(200 * D), isExample: true });

    expect((await runRule(db, 'reactivation'))!.sent).toBe(1);
    const [b] = await bells(cand.id);
    expect(b!.body).toContain('1 offre d’emploi correspond à vos compétences');
    expect(b!.body).toContain('1 nouvelle offre à Rabat');
    expect(b!.link).toBe('/espace');
    expect(mailsTo(cand.email)).toHaveLength(0); // engagement : e-mail réservé au mode Pro
    expect(await bells(recent.id)).toHaveLength(0);
    expect(await bells(demo.id)).toHaveLength(0);
    expect((await runRule(db, 'reactivation'))!.sent).toBe(0); // idempotente

    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, cand.id));
    expect((await runRule(db, 'reactivation'))!.converted).toBe(1);
  });

  it('mode Pro : e-mail avec connexion par code en un clic ; 12 mois : seconde tentative ; nouvelle période après reconnexion', async () => {
    await proMode(true);
    const u = await mkUser({ lastLoginAt: ago(200 * D), createdAt: ago(500 * D) });
    await runRule(db, 'reactivation');
    const m = mailsTo(u.email)[0]!;
    expect(m.subject).toContain('du nouveau sur Wisal.ma');
    expect(m.text).toContain(`/connexion?methode=code&email=${encodeURIComponent(u.email)}`);
    expect(m.text).toContain('De nouvelles annonces'); // texte de repli réglable
    expect(m.priority).toBe('engagement');
    // 13 mois sans connexion : seconde tentative (modèle « relance »)
    await db.update(users).set({ lastLoginAt: ago(400 * D) }).where(eq(users.id, u.id));
    await runRule(db, 'reactivation');
    expect(mailsTo(u.email).at(-1)!.subject).toContain('vous attend');
    expect((await sends('reactivation')).map((s) => s.meta.step).sort()).toEqual([1, 2]);
    // Reconnexion puis nouvelle inactivité de 7 mois : un nouveau cycle commence
    await db.update(users).set({ lastLoginAt: ago(210 * D) }).where(eq(users.id, u.id));
    expect((await runRule(db, 'reactivation'))!.sent).toBe(1);
  });

  it('respecte les préférences et le plafond hebdomadaire', async () => {
    const off = await mkUser({ lastLoginAt: ago(200 * D) });
    await setPreferences(db, off.id, { conseils: { email: false, inApp: false } });
    const capped = await mkUser({ lastLoginAt: ago(200 * D) });
    for (let i = 0; i < 3; i++) await db.insert(automationSends).values({ ruleKey: 'welcome_d3', subjectKey: `c${i}`, userId: capped.id, status: 'sent', capped: true });
    await runRule(db, 'reactivation');
    const st = Object.fromEntries((await sends('reactivation')).map((s) => [s.userId, s.status]));
    expect(st[off.id]).toBe('skipped_pref');
    expect(st[capped.id]).toBe('skipped_cap');
  });
});

describe('inactive_accounts — cycle loi 09-08 après la campagne', () => {
  it('avertissement à 24 mois, dernier rappel à J-7, anonymisation à J+30 ; une reconnexion fait sortir du cycle', async () => {
    await setRule('inactive_accounts', { channel: 'email' });
    const a = await mkUser({ lastLoginAt: ago(24 * 31 * D) });
    const b = await mkUser({ lastLoginAt: ago(24 * 31 * D) });
    await mkUser({ lastLoginAt: ago(23 * 30 * D) });
    expect((await runRule(db, 'inactive_accounts'))!.sent).toBe(2);
    expect(mailsTo(a.email)[0]!.text).toContain('/connexion?methode=code');
    // 24 jours plus tard : dernier rappel (anonymisation dans 6 jours) ; b s'est reconnecté
    await db.update(automationSends).set({ createdAt: ago(24 * D) }).where(eq(automationSends.ruleKey, 'inactive_accounts'));
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, b.id));
    await runRule(db, 'inactive_accounts');
    expect(mailsTo(a.email).at(-1)!.subject).toMatch(/^Dernier rappel/);
    expect(mailsTo(b.email)).toHaveLength(1);
    await runRule(db, 'inactive_accounts'); // idempotent : un seul dernier rappel
    expect(mailsTo(a.email)).toHaveLength(2);
    // Délai écoulé : a anonymisé, b intact
    await db.update(automationSends).set({ createdAt: ago(31 * D) }).where(and(eq(automationSends.ruleKey, 'inactive_accounts'), sql`subject_key not like '%:rappel'`));
    await runRule(db, 'inactive_accounts');
    expect((await db.select().from(users).where(eq(users.id, a.id)))[0]!.status).toBe('disabled');
    expect((await db.select().from(users).where(eq(users.id, b.id)))[0]!.status).toBe('active');
  });
});

describe('API admin : e-mails supplémentaires d’une règle', () => {
  it('texte de la seconde tentative modifiable et prévisualisable', async () => {
    const notif = await staffAgent('resp2@wisal.ma', 'notifications_manager');
    const d = await notif.get('/api/admin/automations/reactivation');
    expect(d.body.extraTemplates.map((e: { key: string }) => e.key)).toEqual(['relance']);
    expect((await notif.a.put('/api/admin/automations/reactivation/template/relance').set('X-CSRF-Token', notif.csrf).send({ subject: 'On vous attend, {{firstName}}', body: '<p>{{nouveautesHtml}}</p>' })).status).toBe(204);
    expect((await notif.a.put('/api/admin/automations/reactivation/template/inconnu').set('X-CSRF-Token', notif.csrf).send({ subject: 'Essai', body: '<p>x</p>' })).status).toBe(404);
    const p = await notif.post('/api/admin/automations/reactivation/preview', { variant: 'relance' });
    expect(p.body.email.subject).toBe('On vous attend, Salma');
    expect(p.body.email.html).toContain('offres d’emploi correspondent');
    expect(p.body.bell.body).toContain('Immobilier à Rabat');
    expect(EMAIL_INDEX.has('auto_reactivation_relance')).toBe(true);
    expect(EMAIL_INDEX.has('auto_inactive_accounts_rappel')).toBe(true);
  });
});
