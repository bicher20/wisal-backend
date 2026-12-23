import { Writable } from 'node:stream';
import { importPKCS8, SignJWT } from 'jose';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, candidateProfiles, newsletterSubscribers, otpCodes, savedSearches, users } from '../src/db/schema.js';
import { check, enqueueTuples, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { createProfileSchema } from '../src/modules/designbuild/designbuild.schema.js';
import { labProfileSchema } from '../src/modules/lab/lab.schema.js';
import { OTP_MAX_FAILED_PER_DAY } from '../src/modules/auth/otp.service.js';
import { MFA_MAX_FAILURES } from '../src/modules/mfa/mfa.service.js';
import { REDACT_PATHS, safeLogUrl, safeRequestId } from '../src/shared/utils/logger.js';
import { agent, app, flushOutbox, lastOtpFor, registeredAgent, resetDb, staffAgent, totpCode, validUser } from './helpers.js';

/**
 * Non-régression de l'audit de sécurité du 18/12/2026 (docs/securite.md).
 * Chaque cas reproduit une attaque : il échouait avant le correctif et passe après.
 */
beforeEach(resetDb);

const EMAIL = 'dr.amal@example.ma';
const userId = async (email: string) => (await db.select({ id: users.id }).from(users).where(eq(users.email, email)))[0]!.id;

async function googleToken(claims: Record<string, unknown>) {
  const key = await importPKCS8(process.env.TEST_GOOGLE_PRIVATE_KEY!, 'RS256');
  return new SignJWT({ email_verified: true, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer('https://accounts.google.com')
    .setAudience('wisal-test.apps.googleusercontent.com')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);
}

describe('codes à usage unique (OTP) : force brute distribuée', () => {
  it('au-delà de 20 essais ratés en 24 h pour un compte, même le bon code est refusé (mot de passe oublié)', async () => {
    await registeredAgent();
    const id = await userId(EMAIL);
    const ag = await agent();
    await ag.post('/api/auth/forgot-password', { email: EMAIL }).expect(202);
    const good = lastOtpFor(EMAIL);
    // Codes précédents épuisés (5 essais chacun), comme après une attaque depuis plusieurs adresses IP
    const old = Array.from({ length: OTP_MAX_FAILED_PER_DAY / 5 }, () => ({ userId: id, purpose: 'reset_password' as const, codeHash: 'x', attempts: 5, expiresAt: new Date(Date.now() + 600_000), consumedAt: new Date() }));
    await db.insert(otpCodes).values(old);
    const res = await ag.post('/api/auth/reset-password', { email: EMAIL, code: good, password: 'NouveauMotDePasse2026' });
    // Bon code refusé, avec la même réponse que pour une adresse inconnue (A07-6)
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('OTP_INVALID');
  });

  it('des essais simultanés ne dépassent jamais 5 essais par code', async () => {
    await registeredAgent();
    const ag = await agent();
    await ag.post('/api/auth/forgot-password', { email: EMAIL }).expect(202);
    const good = lastOtpFor(EMAIL);
    const wrong = good === '000000' ? '111111' : '000000';
    const results = await Promise.all(Array.from({ length: 12 }, () => ag.post('/api/auth/reset-password', { email: EMAIL, code: wrong, password: 'NouveauMotDePasse2026' })));
    // Codes comparés ou essais refusés d'emblée : même réponse (A07-6). Le nombre de comparaisons est compté en base
    expect(new Set(results.map((r) => `${r.status} ${r.body.code}`))).toEqual(new Set(['400 OTP_INVALID']));
    const [otp] = await db.select().from(otpCodes).where(and(eq(otpCodes.userId, await userId(EMAIL)), eq(otpCodes.purpose, 'reset_password')));
    expect(otp!.attempts).toBe(5);
    // Code bloqué : le bon ne passe plus
    expect((await ag.post('/api/auth/reset-password', { email: EMAIL, code: good, password: 'NouveauMotDePasse2026' })).status).toBe(400);
  });

  it('un bon code envoyé deux fois en même temps ne sert qu’une fois', async () => {
    await registeredAgent();
    const ag = await agent();
    await ag.post('/api/auth/forgot-password', { email: EMAIL }).expect(202);
    const code = lastOtpFor(EMAIL);
    const results = await Promise.all([1, 2, 3].map((i) => ag.post('/api/auth/reset-password', { email: EMAIL, code, password: `NouveauMotDePasse202${i}` })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });
});

describe('double authentification (TOTP) de l’équipe', () => {
  it('verrouille le compte après 10 codes erronés en 15 minutes, quelle que soit l’adresse IP', async () => {
    const staff = await staffAgent('sara@wisal.ma', 'super_admin');
    const ag = await agent();
    expect((await ag.post('/api/auth/login', { email: 'sara@wisal.ma', password: validUser().password })).body.step).toBe('totp');
    const good = totpCode(staff.totpSecret, 1);
    const wrong = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < MFA_MAX_FAILURES; i++) expect((await ag.post('/api/auth/login/verify', { code: wrong })).body.code).toBe('MFA_INVALID');
    const res = await ag.post('/api/auth/login/verify', { code: good });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('MFA_LOCKED');
  });

  it('un même code TOTP envoyé en parallèle n’ouvre qu’une session (anti-rejeu atomique)', async () => {
    const staff = await staffAgent('sara@wisal.ma', 'super_admin');
    const a1 = await agent();
    const a2 = await agent();
    for (const a of [a1, a2]) expect((await a.post('/api/auth/login', { email: 'sara@wisal.ma', password: validUser().password })).body.step).toBe('totp');
    const code = totpCode(staff.totpSecret, 1);
    const results = await Promise.all([a1, a2].map((a) => a.post('/api/auth/login/verify', { code })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it('un code de secours envoyé en parallèle ne sert qu’une fois', async () => {
    const staff = await staffAgent('sara@wisal.ma', 'super_admin');
    const a1 = await agent();
    const a2 = await agent();
    for (const a of [a1, a2]) await a.post('/api/auth/login', { email: 'sara@wisal.ma', password: validUser().password });
    const code = staff.recoveryCodes[0]!;
    const results = await Promise.all([a1, a2].map((a) => a.post('/api/auth/login/verify', { code })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });
});

describe('pré-détournement de compte (adresse d’autrui inscrite avant son titulaire)', () => {
  it('Google : le mot de passe choisi par un tiers sur un compte jamais confirmé ne fonctionne plus', async () => {
    const attaquant = await agent();
    await attaquant.post('/api/auth/register', validUser({ password: 'MotDePasseAttaquant1' })).expect(202);
    // La titulaire de l'adresse se connecte avec Google : le compte est activé
    await (await agent()).post('/api/auth/google', { credential: await googleToken({ sub: 'g-amal', email: EMAIL }) }).expect(200);
    const res = await (await agent()).post('/api/auth/login', { email: EMAIL, password: 'MotDePasseAttaquant1' });
    expect(res.status).toBe(401);
  });

  it('inscription répétée : le mot de passe est celui de la dernière inscription (celle qui reçoit le code)', async () => {
    await (await agent()).post('/api/auth/register', validUser({ password: 'MotDePasseAttaquant1' })).expect(202);
    const titulaire = await agent();
    await db.update(otpCodes).set({ createdAt: new Date(Date.now() - 120_000) }); // délai entre deux codes écoulé
    await titulaire.post('/api/auth/register', validUser({ password: 'MotDePasseTitulaire1' })).expect(202);
    await titulaire.post('/api/auth/verify-email', { email: EMAIL, code: lastOtpFor(EMAIL) }).expect(200);
    expect((await (await agent()).post('/api/auth/login', { email: EMAIL, password: 'MotDePasseAttaquant1' })).status).toBe(401);
    expect((await (await agent()).post('/api/auth/login', { email: EMAIL, password: 'MotDePasseTitulaire1' })).status).toBe(202);
  });
});

describe('journaux', () => {
  it('masquent le jeton interne du site, l’email des liens de suivi et les liens signés', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _enc, cb) { out += String(chunk); cb(); } });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[masqué]' } }, sink);
    log.info({ req: { headers: { 'x-wisal-internal': 'JETON-INTERNE-SECRET', 'x-cart-token': 'PANIER1' }, query: { email: 'client@example.ma' }, url: safeLogUrl('/api/supply/orders/S-ABCDEFGHIJ?email=client%40example.ma&x=1') } });
    for (const v of ['JETON-INTERNE-SECRET', 'PANIER1', 'client@example.ma', 'client%40example.ma']) expect(out).not.toContain(v);
    expect(safeLogUrl('/api/files/eyJkIjoiYWJjIn0.c2lnbmF0dXJl')).toBe('/api/files/[masqué]');
    expect(safeLogUrl('/api/payments/status/WP1?email=a%40b.ma')).toBe('/api/payments/status/WP1?email=[masqué]');
  });

  it('masquent le jeton de désinscription (adresse email encodée) dans l’adresse et dans les paramètres', () => {
    // Jeton réel : base64url de l'adresse + signature (emails.unsubscribe.ts)
    const t = `${Buffer.from('client@example.ma').toString('base64url')}.c2lnbmF0dXJlLWZhY3RpY2U`;
    let out = '';
    const sink = new Writable({ write(chunk, _enc, cb) { out += String(chunk); cb(); } });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[masqué]' } }, sink);
    log.info({ req: { query: { t }, url: safeLogUrl(`/api/emails/unsubscribe?t=${t}`) } });
    expect(out).not.toContain(t);
    expect(out).not.toContain(t.split('.')[0]);
    expect(safeLogUrl(`/api/emails/unsubscribe?t=${t}`)).toBe('/api/emails/unsubscribe?t=[masqué]');
    // Paramètre dont le nom commence par « t » (tri, type…) : inchangé
    expect(safeLogUrl('/api/immo/listings?type=cabinet&tri=recent')).toBe('/api/immo/listings?type=cabinet&tri=recent');
  });

  it('refusent un X-Request-Id forgé (faux journal, longueur) : un identifiant neuf est utilisé', async () => {
    expect(safeRequestId('abc\u2028{"faux":"journal"}')).toBeUndefined();
    expect(safeRequestId('x'.repeat(300))).toBeUndefined();
    expect(safeRequestId('req-1234abcd')).toBe('req-1234abcd');
    expect((await request(app).get('/health/live').set('X-Request-Id', 'a b {"faux":1}')).status).toBe(200);
  });
});

describe('suppression de compte (loi 09-08)', () => {
  it('efface le profil candidat, les alertes, la newsletter et le lien Google', async () => {
    const c = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined });
    const id = await userId('salma@example.ma');
    await c.a.put('/api/career/profile').set('X-CSRF-Token', c.csrf).send({ headline: 'Assistante dentaire', profession: 'dental_assistant', experienceLevel: 'experienced', yearsExperience: 5, city: 'Casablanca', contractTypes: ['cdi'], skills: [], visibility: 'searchable' }).expect(200);
    await c.post('/api/alerts', { rubric: 'immo', name: 'Local Casablanca', filters: { city: 'Casablanca' } }).expect(201);
    await db.insert(newsletterSubscribers).values({ email: 'salma@example.ma', status: 'confirmed' });
    await db.update(users).set({ googleSub: 'g-salma' }).where(eq(users.id, id));
    const del = await c.a.delete('/api/account').set('X-CSRF-Token', c.csrf).send({ password: validUser().password, confirm: 'SUPPRIMER' });
    expect(del.status).toBe(204);
    expect(await db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, id))).toHaveLength(0);
    expect(await db.select().from(savedSearches).where(eq(savedSearches.userId, id))).toHaveLength(0);
    expect(await db.select().from(newsletterSubscribers)).toHaveLength(0);
    const [u] = await db.select().from(users).where(eq(users.id, id));
    expect(u!.googleSub).toBeNull();
  });
});

describe('liens saisis par les membres', () => {
  it('site web d’un laboratoire ou d’un professionnel : http(s) uniquement (pas de javascript: ni data:)', () => {
    for (const website of ['javascript:alert(document.cookie)', 'data:text/html,<script>alert(1)</script>']) {
      expect(labProfileSchema.shape.website.safeParse(website).success).toBe(false);
      expect(createProfileSchema.safeParse({ website }).error?.issues.some((i) => i.path[0] === 'website')).toBe(true);
    }
    expect(labProfileSchema.shape.website.safeParse('https://labo-atlas.ma').success).toBe(true);
  });
});

describe('moindre privilège de l’équipe (OpenFGA)', () => {
  it('un rédacteur n’édite pas l’annonce d’un membre ni ne lit les candidatures ; un modérateur modère', async () => {
    const editor = await staffAgent('redac@wisal.ma', 'editor');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const owner = await userId((await registeredAgent()).user.email as string);
    const listing = 'listing:00000000-0000-4000-8000-000000000001';
    await enqueueTuples(db, { writes: [{ user: PLATFORM, relation: 'platform', object: listing }, { user: userRef(owner), relation: 'owner', object: listing }] });
    await flushOutbox();
    expect(await check(editor.id, 'can_edit', listing)).toBe(false);
    expect(await check(editor.id, 'can_manage_applications', listing)).toBe(false);
    expect(await check(mod.id, 'can_edit', listing)).toBe(true);
    expect(await check(mod.id, 'can_manage_applications', listing)).toBe(false);
    expect(await check(owner, 'can_manage_applications', listing)).toBe(true);
    // Échecs du second facteur : journalisés par compte
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.mfa_failed'))).toHaveLength(0);
  });
});
