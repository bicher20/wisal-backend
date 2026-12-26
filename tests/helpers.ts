import request from 'supertest';
import { sql } from 'drizzle-orm';
import { createApp } from '../src/app.js';
import type { PoolClient } from 'pg';
import { db, pool } from '../src/db/client.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { processOutboxBatch } from '../src/modules/outbox/outbox.processor.js';
import { eq } from 'drizzle-orm';
import { leads, memberships, partners, proProfiles, projectForwards, projectRequests, rubric, taxonomyTerms, users } from '../src/db/schema.js';
import { consentText, grantConsents, keepText, ensurePartner } from '../src/modules/consents/consents.service.js';
import { enqueueTuples, orgRef, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { resetLoginCodeLimitsForTests } from '../src/shared/middlewares/rateLimit.js';
import { hotp, base32Decode, currentCounter } from '../src/shared/utils/totp.js';

export const app = createApp();

/** Agent avec cookies + jeton CSRF déjà récupéré. */
export async function agent() {
  const a = request.agent(app);
  const res = await a.get('/api/auth/csrf');
  const csrf = res.body.csrfToken as string;
  return {
    a,
    csrf,
    post: (url: string, body?: object) => a.post(url).set('X-CSRF-Token', csrf).send(body ?? {}),
    get: (url: string) => a.get(url),
  };
}

/**
 * Catégories des catalogues (Équipement, Fournitures, Actualités) reprises par la migration : depuis #50 elles vivent dans
 * `taxonomy_terms`, vidée par le « truncate users cascade » (colonne created_by_id). Gardées en mémoire au premier appel
 * puis remises après chaque remise à zéro, comme les anciennes tables dédiées qui survivaient à la remise à zéro.
 */
let catalogTerms: (typeof taxonomyTerms.$inferSelect)[] | undefined;

export async function resetDb() {
  catalogTerms ??= await db.select().from(taxonomyTerms).where(sql`${taxonomyTerms.scheme} in ('equip.category', 'media.category') and ${taxonomyTerms.slug} not like 'test-%'`);
  await db.execute(sql`truncate table supply_promo_codes, supply_flash_sales, email_usage, consent_texts, email_suppressions, geo_usage, neighborhoods, lab_order_messages, lab_order_events, lab_orders, lab_profile_photos, lab_profiles, campus_events, promotion_exposures, listing_promotions, email_deliveries, staff_notification_reads, staff_notifications, ad_campaigns, newsletter_subscribers, saved_searches, messages, conversations, staff_role_members, staff_roles, staff_grants, cms_page_versions, cms_pages, cms_menus, email_templates, trusted_devices, recovery_codes, product_photos, products, document_access_logs, documents, access_requests, reports, favorites, listing_photos, listings, notifications, lead_events, leads, lead_routing_rules, audit_logs, credit_transactions, memberships, organizations, otp_codes, sessions, settings, outbox, users restart identity cascade`);
  await db.execute(sql`delete from lead_stages where is_system = false`);
  await db.execute(sql`delete from lead_lost_reasons where is_system = false`);
  // Catégories Équipement et Actualités : termes de la taxonomie depuis #50 (voir catalogTerms)
  await db.execute(sql`delete from taxonomy_terms where scheme in ('equip.category', 'media.category') and parent_id is not null`);
  await db.execute(sql`delete from taxonomy_terms where scheme in ('equip.category', 'media.category')`);
  const rows = [...catalogTerms].sort((x, y) => Number(Boolean(x.parentId)) - Number(Boolean(y.parentId)));
  for (const r of rows) await db.insert(taxonomyTerms).values({ ...r, createdById: null, mergedIntoId: null, extra: {} }).onConflictDoNothing();
  devOutbox.length = 0;
  await resetLoginCodeLimitsForTests();
}

/** Dernier code OTP envoyé à une adresse (lu dans la boîte d'envoi de test). */
export function lastOtpFor(email: string): string {
  const mail = [...devOutbox].reverse().find((m) => m.to === email);
  const code = mail?.text.match(/\b(\d{6})\b/)?.[1];
  if (!code) throw new Error(`Aucun code envoyé à ${email}`);
  return code;
}

export async function flushOutbox() {
  while ((await processOutboxBatch(db)) > 0) {
    /* jusqu'à vider */
  }
}

export const validUser = (over: Record<string, unknown> = {}) => ({
  email: 'dr.amal@example.ma',
  password: 'MotDePasse2026',
  firstName: 'Amal',
  lastName: 'Bennani',
  phone: '06 12 34 56 78',
  accountType: 'practitioner',
  organizationName: 'Cabinet Dentaire Amal',
  city: 'Casablanca',
  acceptTerms: true,
  ...over,
});

/** Inscrit et confirme un compte, renvoie l'agent connecté. */
export async function registeredAgent(over: Record<string, unknown> = {}) {
  const ag = await agent();
  const user = validUser(over);
  await ag.post('/api/auth/register', user).expect(202);
  await ag.post('/api/auth/verify-email', { email: user.email, code: lastOtpFor(user.email as string) }).expect(200);
  return { ...ag, user };
}

/** Code TOTP valide pour un secret (base32). */
export const totpCode = (secret: string, offset = 0) => hotp(base32Decode(secret), currentCounter() + offset);

/**
 * Connexion complète avec un agent : gère l'étape « code email » (appareil inconnu).
 * Retourne la réponse finale (200) ou l'étape demandée si ce n'est pas un code email.
 */
export async function login(ag: Awaited<ReturnType<typeof agent>>, email: string, password: string) {
  const first = await ag.post('/api/auth/login', { email, password });
  if (first.status !== 202 || first.body.step !== 'email_otp') return first;
  return ag.post('/api/auth/login/verify', { code: lastOtpFor(email.toLowerCase()) });
}

/**
 * Crée un membre de l'équipe Wisal connecté, avec double authentification activée
 * et une relation sur la plateforme (sales, moderator, super_admin…).
 */
export async function staffAgent(email: string, relation: string) {
  const ag = await registeredAgent({ email, accountType: 'candidate', organizationName: undefined });
  const [u] = await db.select().from(users).where(eq(users.email, email));
  await db.update(users).set({ kind: 'staff' }).where(eq(users.id, u!.id));
  const setup = await ag.post('/api/auth/mfa/setup');
  const enabled = await ag.post('/api/auth/mfa/enable', { code: totpCode(setup.body.secret) });
  if (enabled.status !== 200) throw new Error(`Activation 2FA impossible : ${JSON.stringify(enabled.body)}`);
  const { staffGrants } = await import('../src/db/schema.js');
  await db.insert(staffGrants).values({ userId: u!.id, relation }).onConflictDoNothing();
  await enqueueTuples(db, { writes: [{ user: userRef(u!.id), relation, object: PLATFORM }] });
  await flushOutbox();
  return { ...ag, id: u!.id, totpSecret: setup.body.secret as string, recoveryCodes: enabled.body.recoveryCodes as string[] };
}

/**
 * Course déterministe sur une vraie base : `tenir` pose un verrou dans une transaction à part, `action` part, on attend
 * que `bloquees` connexions attendent réellement un verrou, puis `suite` continue la première transaction et la valide.
 * Un mauvais ordre de verrouillage se voit tout de suite (erreur 40P01 de l'une des deux). Délai borné.
 */
export async function verrouTenu<T>(tenir: (c: PoolClient) => Promise<unknown>, action: () => Promise<T>, suite?: (c: PoolClient) => Promise<unknown>, bloquees = 1): Promise<T> {
  const c = await pool.connect();
  let lancee: Promise<T> | undefined;
  try {
    await c.query('begin');
    await c.query(`set local lock_timeout = '20s'`);
    await tenir(c);
    lancee = action();
    lancee.catch(() => undefined);
    const fin = Date.now() + 15_000;
    for (;;) {
      const r = await pool.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      if (r.rows[0]!.n >= bloquees) break;
      if (Date.now() > fin) throw new Error('La requête testée n’a jamais attendu le verrou');
      await new Promise((ok) => setTimeout(ok, 25));
    }
    await suite?.(c);
    await c.query('commit');
  } catch (err) {
    await c.query('rollback');
    await lancee?.catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  return lancee;
}

/** Champs d'un formulaire où le partenaire « Partenaire Test » est coché (créé au besoin, toutes rubriques). */
export async function partnerShare() {
  await db.insert(partners).values({ name: 'Partenaire Test', rubrics: [...rubric.enumValues] }).onConflictDoNothing();
  const [p] = await db.select({ id: partners.id }).from(partners).where(eq(partners.name, 'Partenaire Test'));
  return { partnerConsents: [{ partnerId: p!.id, consentVersion: (await consentText(db, 'partner_share', 'Partenaire Test')).version }] };
}

/** Le praticien accepte tous les professionnels déjà sollicités pour ce projet. */
export async function acceptPros(requestId: string) {
  const rows = await db
    .select({ lead: leads, organizationId: proProfiles.organizationId })
    .from(projectForwards)
    .innerJoin(projectRequests, eq(projectRequests.id, projectForwards.requestId))
    .innerJoin(leads, eq(leads.id, projectRequests.leadId))
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .where(eq(projectForwards.requestId, requestId));
  for (const r of rows) {
    const p = await ensurePartner(db, r.organizationId);
    const version = await keepText(db, 'partner_share', p.name, (await consentText(db, 'partner_share', p.name)).version);
    await grantConsents(db, r.lead, { partners: [{ ...p, version }] }, { origin: 'form', userId: null });
  }
}

/** Compte existant ajouté à une structure, comme après une invitation acceptée. */
export async function joinOrg(organizationId: string, email: string, role: 'admin' | 'member') {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  await db.insert(memberships).values({ userId: u!.id, organizationId, role });
  await enqueueTuples(db, { writes: [{ user: userRef(u!.id), relation: role, object: orgRef(organizationId) }] });
}
