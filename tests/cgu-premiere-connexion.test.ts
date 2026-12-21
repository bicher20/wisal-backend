import { importPKCS8, SignJWT } from 'jose';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, users } from '../src/db/schema.js';
import { acceptedTermsVersion, termsRequired } from '../src/modules/auth/terms.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * #59 (19/12/2026) : acceptation des conditions à la première connexion d'un compte créé par l'équipe (mot de passe ou
 * Google), et nouvelle acceptation quand l'équipe change la version réglée (`legal.termsVersion`).
 */
beforeEach(resetDb);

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

describe('#59 conditions d’utilisation à accepter', () => {
  it('compte créé par l’équipe puis connexion Google : acceptation demandée une fois, date et version enregistrées, audit', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const created = await mod.post('/api/admin/accounts/users', { email: 'dr.salma@example.ma', firstName: 'Salma', lastName: 'Bennani', phone: '0612345678', accountType: 'candidate', sendInvite: false });
    expect(created.status).toBe(201);
    const [before] = await db.select().from(users).where(eq(users.email, 'dr.salma@example.ma'));
    expect(before?.termsAcceptedAt).toBeNull();

    const ag = await agent();
    expect((await ag.post('/api/auth/google', { credential: await googleToken({ sub: 'g-59', email: 'dr.salma@example.ma' }) })).status).toBe(200);
    expect((await ag.get('/api/auth/me')).body).toMatchObject({ termsRequired: true, termsAcceptedAt: null });

    // Sans jeton CSRF : refusé ; sans session : refusé
    expect((await ag.a.post('/api/auth/accept-terms')).status).toBe(403);
    expect((await (await agent()).post('/api/auth/accept-terms')).status).toBe(401);

    const ok = await ag.post('/api/auth/accept-terms');
    expect(ok.status).toBe(200);
    expect(ok.body.termsRequired).toBe(false);
    const [after] = await db.select().from(users).where(eq(users.email, 'dr.salma@example.ma'));
    expect(after?.termsAcceptedAt).toBeInstanceOf(Date);
    expect(after?.termsVersion).toMatch(/^cgu:v1;conditions:[^;]+;confidentialite:[^;]+$/);
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'auth.terms_accepted'), eq(auditLogs.targetId, after!.id)));
    expect(log?.meta).toMatchObject({ firstAcceptance: true, previous: null });
    expect((await ag.get('/api/auth/me')).body.termsRequired).toBe(false);
  });

  it('inscription : rien à accepter ; nouvelle version réglée par l’équipe → nouvelle acceptation ; l’équipe n’est jamais concernée', async () => {
    const dr = await registeredAgent({ email: 'dr.karim@example.ma' });
    expect((await dr.get('/api/auth/me')).body.termsRequired).toBe(false);
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    expect((await boss.get('/api/auth/me')).body.termsRequired).toBe(false);

    // Valeur refusée (caractères), puis nouvelle version
    expect((await boss.a.put('/api/admin/settings/legal.termsVersion').set('X-CSRF-Token', boss.csrf).send({ value: 'v 2 !' })).status).toBe(400);
    expect((await boss.a.put('/api/admin/settings/legal.termsVersion').set('X-CSRF-Token', boss.csrf).send({ value: '2026-12' })).status).toBe(200);
    expect((await dr.get('/api/auth/me')).body.termsRequired).toBe(true);
    expect((await boss.get('/api/auth/me')).body.termsRequired).toBe(false);

    const ok = await dr.post('/api/auth/accept-terms');
    expect(ok.body.termsRequired).toBe(false);
    const [u] = await db.select().from(users).where(eq(users.email, 'dr.karim@example.ma'));
    expect(u?.termsVersion).toMatch(/^cgu:2026-12;/);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.terms_accepted'));
    expect(log?.meta).toMatchObject({ firstAcceptance: false, previous: expect.stringMatching(/^cgu:v1;/) });
  });

  it('acceptation enregistrée avant le réglage (sans « cgu: ») = version 1', () => {
    const at = new Date();
    expect(acceptedTermsVersion({ termsAcceptedAt: at, termsVersion: 'conditions:v3;confidentialite:v2' })).toBe('1');
    expect(acceptedTermsVersion({ termsAcceptedAt: null, termsVersion: null })).toBeNull();
    expect(termsRequired({ kind: 'customer', termsAcceptedAt: at, termsVersion: 'conditions:v3;confidentialite:v2' }, '1')).toBe(false);
    expect(termsRequired({ kind: 'customer', termsAcceptedAt: at, termsVersion: 'cgu:v1;conditions:v3' }, '2')).toBe(true);
    expect(termsRequired({ kind: 'staff', termsAcceptedAt: null, termsVersion: null }, '1')).toBe(false);
  });
});
