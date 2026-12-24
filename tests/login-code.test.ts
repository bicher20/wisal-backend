import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, otpCodes, users } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { resetLoginCodeLimitsForTests } from '../src/shared/middlewares/rateLimit.js';
import { agent, lastOtpFor, registeredAgent, resetDb, staffAgent, totpCode, validUser } from './helpers.js';

// Connexion sans mot de passe (« Recevoir un code par e-mail »), décision de Marouane du 18/12/2026.
beforeEach(async () => {
  await resetDb();
  await resetLoginCodeLimitsForTests();
});

const EMAIL = 'dr.amal@example.ma';
const mailsTo = (email: string) => devOutbox.filter((m) => m.to === email).length;
const userId = async (email: string) => (await db.select({ id: users.id }).from(users).where(eq(users.email, email)))[0]!.id;
const actions = async (id: string) => (await db.select({ action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.actorId, id))).map((r) => r.action);

describe('inscription : acceptation des CGU enregistrée', () => {
  it('sans case à cocher, le compte garde la date et la version des textes acceptés', async () => {
    const ag = await agent();
    const { acceptTerms: _omis, ...sansCase } = validUser();
    await ag.post('/api/auth/register', sansCase).expect(202);
    const [u] = await db.select().from(users).where(eq(users.email, EMAIL));
    expect(u?.termsAcceptedAt).toBeInstanceOf(Date);
    expect(Math.abs(u!.termsAcceptedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(u?.termsVersion).toBe('cgu:v1;conditions:absent;confidentialite:absent');
  });

  it('enregistre la version publiée des CGU et de la politique de confidentialité', async () => {
    const { cmsPages } = await import('../src/db/schema.js');
    await db.insert(cmsPages).values([
      { type: 'legal', slug: 'conditions', locale: 'fr', title: 'CGU', status: 'published', version: 3, blocks: [] },
      { type: 'legal', slug: 'confidentialite', locale: 'fr', title: 'Confidentialité', status: 'draft', version: 2, blocks: [] },
    ] as never);
    const ag = await agent();
    await ag.post('/api/auth/register', validUser()).expect(202);
    const [u] = await db.select().from(users).where(eq(users.email, EMAIL));
    expect(u?.termsVersion).toBe('cgu:v1;conditions:v3;confidentialite:brouillon-v2');
  });

  it('refuse encore un refus explicite (acceptTerms: false)', async () => {
    const ag = await agent();
    const res = await ag.post('/api/auth/register', validUser({ acceptTerms: false }));
    expect(res.status).toBe(400);
  });
});

describe('connexion par code e-mail', () => {
  it('succès : code envoyé, session ouverte avec les mêmes cookies, appareil de confiance, journal', async () => {
    await registeredAgent();
    const ag = await agent();
    const before = mailsTo(EMAIL);
    const req = await ag.post('/api/auth/login/code', { email: 'Dr.Amal@Example.ma ' });
    expect(req.status).toBe(202);
    expect(req.body.message).toMatch(/Si l’adresse est valide/);
    expect(mailsTo(EMAIL)).toBe(before + 1);
    const code = lastOtpFor(EMAIL);
    // Haché en base, jamais en clair
    const [otp] = await db.select().from(otpCodes).where(and(eq(otpCodes.userId, await userId(EMAIL)), eq(otpCodes.purpose, 'login_code')));
    expect(otp?.codeHash).not.toContain(code);

    const res = await ag.post('/api/auth/login/code/verify', { email: EMAIL, code });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(EMAIL);
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    for (const name of ['wisal_at', 'wisal_rt', 'wisal_dev']) {
      const c = cookies.find((x) => x.startsWith(`${name}=`));
      expect(c, name).toMatch(/HttpOnly/);
      expect(c, name).toMatch(/SameSite=Lax/);
    }
    expect((await ag.get('/api/auth/me')).status).toBe(200);
    // Renouvellement de session identique à la connexion classique
    expect((await ag.post('/api/auth/refresh')).status).toBe(200);
    const acts = await actions(await userId(EMAIL));
    expect(acts).toContain('auth.login_code_requested');
    expect(acts).toContain('auth.login');
  });

  it('exige le jeton CSRF', async () => {
    const request = (await import('supertest')).default;
    const { app } = await import('./helpers.js');
    const res = await request(app).post('/api/auth/login/code').send({ email: EMAIL });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });

  it('mauvais code refusé, puis blocage après 5 essais même avec le bon code', async () => {
    await registeredAgent();
    const ag = await agent();
    await ag.post('/api/auth/login/code', { email: EMAIL }).expect(202);
    const good = lastOtpFor(EMAIL);
    const bad = good === '000000' ? '111111' : '000000';
    const r1 = await ag.post('/api/auth/login/code/verify', { email: EMAIL, code: bad });
    expect(r1.status).toBe(400);
    expect(r1.body.code).toBe('OTP_INVALID');
    expect((await ag.get('/api/auth/me')).status).toBe(401);
    for (let i = 0; i < 4; i++) await ag.post('/api/auth/login/code/verify', { email: EMAIL, code: bad });
    const locked = await ag.post('/api/auth/login/code/verify', { email: EMAIL, code: good });
    expect(locked.status).toBe(400);
    expect(locked.body.code).toBe('OTP_INVALID'); // réponse publique ; le blocage n'est écrit que dans le journal d'audit
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.login_code_failed'))).map((l) => (l.meta as { reason?: string }).reason)).toContain('OTP_LOCKED');
    expect(await actions(await userId(EMAIL))).toContain('auth.login_code_failed');
  });

  it('code expiré refusé', async () => {
    await registeredAgent();
    const ag = await agent();
    await ag.post('/api/auth/login/code', { email: EMAIL }).expect(202);
    const code = lastOtpFor(EMAIL);
    await db.update(otpCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(otpCodes.purpose, 'login_code'));
    const res = await ag.post('/api/auth/login/code/verify', { email: EMAIL, code });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('OTP_INVALID');
  });

  it('rejeu : un code ne sert qu’une fois', async () => {
    await registeredAgent();
    const ag = await agent();
    await ag.post('/api/auth/login/code', { email: EMAIL }).expect(202);
    const code = lastOtpFor(EMAIL);
    await ag.post('/api/auth/login/code/verify', { email: EMAIL, code }).expect(200);
    const other = await agent();
    const replay = await other.post('/api/auth/login/code/verify', { email: EMAIL, code });
    expect(replay.status).toBe(400);
    expect(replay.body.code).toBe('OTP_INVALID');
  });

  it('un code de connexion « nouvel appareil » (après mot de passe) ne sert pas sans mot de passe', async () => {
    await registeredAgent();
    const ag = await agent();
    await ag.post('/api/auth/login', { email: EMAIL, password: 'MotDePasse2026' }).expect(202);
    const deviceCode = lastOtpFor(EMAIL);
    const other = await agent();
    expect((await other.post('/api/auth/login/code/verify', { email: EMAIL, code: deviceCode })).body.code).toBe('OTP_INVALID');
  });

  it('compte inexistant ou désactivé : même réponse, aucun email ; vérification neutre', async () => {
    await registeredAgent();
    const ag = await agent();
    const known = await ag.post('/api/auth/login/code', { email: EMAIL });
    const total = devOutbox.length;
    const unknown = await ag.post('/api/auth/login/code', { email: 'inconnu@example.ma' });
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    await db.update(users).set({ status: 'disabled' }).where(eq(users.email, EMAIL));
    const disabled = await ag.post('/api/auth/login/code', { email: EMAIL });
    expect(disabled.body).toEqual(known.body);
    expect(devOutbox.length).toBe(total);
    const v = await ag.post('/api/auth/login/code/verify', { email: 'inconnu@example.ma', code: '123456' });
    expect(v.status).toBe(400);
    expect(v.body.code).toBe('OTP_INVALID');
  });

  it('demande répétée : même réponse pendant le délai anti-spam, aucun second email', async () => {
    await registeredAgent();
    const ag = await agent();
    await ag.post('/api/auth/login/code', { email: EMAIL }).expect(202);
    const n = mailsTo(EMAIL);
    const again = await ag.post('/api/auth/login/code', { email: EMAIL });
    expect(again.status).toBe(202);
    expect(mailsTo(EMAIL)).toBe(n);
  });

  it('compte jamais confirmé : le code reçu confirme l’adresse et ouvre la session', async () => {
    const ag = await agent();
    await ag.post('/api/auth/register', validUser({ email: 'attente@example.ma' })).expect(202);
    const other = await agent();
    await db.update(otpCodes).set({ createdAt: new Date(Date.now() - 120_000) });
    await other.post('/api/auth/login/code', { email: 'attente@example.ma' }).expect(202);
    await other.post('/api/auth/login/code/verify', { email: 'attente@example.ma', code: lastOtpFor('attente@example.ma') }).expect(200);
    const [u] = await db.select().from(users).where(eq(users.email, 'attente@example.ma'));
    expect(u?.status).toBe('active');
  });

  it('équipe Wisal : le code e-mail ne suffit pas, le TOTP reste exigé', async () => {
    const staff = await staffAgent('sara@wisal.ma', 'moderator');
    const ag = await agent();
    await ag.post('/api/auth/login/code', { email: 'sara@wisal.ma' }).expect(202);
    const res = await ag.post('/api/auth/login/code/verify', { email: 'sara@wisal.ma', code: lastOtpFor('sara@wisal.ma') });
    expect(res.status).toBe(202);
    expect(res.body.step).toBe('totp');
    expect((await ag.get('/api/auth/me')).status).toBe(401);
    expect((await ag.post('/api/auth/login/verify', { code: '000000' })).body.code).toBe('MFA_INVALID');
    await ag.post('/api/auth/login/verify', { code: totpCode(staff.totpSecret, 1) }).expect(200);
    expect((await ag.get('/api/admin/organizations')).status).toBe(200);
  });

  it('équipe Wisal sans TOTP activé : refus, passage par le mot de passe', async () => {
    await registeredAgent({ email: 'nadia@wisal.ma', accountType: 'candidate', organizationName: undefined });
    await db.update(users).set({ kind: 'staff' }).where(eq(users.email, 'nadia@wisal.ma'));
    const ag = await agent();
    await ag.post('/api/auth/login/code', { email: 'nadia@wisal.ma' }).expect(202);
    const res = await ag.post('/api/auth/login/code/verify', { email: 'nadia@wisal.ma', code: lastOtpFor('nadia@wisal.ma') });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_SETUP_REQUIRED');
    expect((await ag.get('/api/auth/me')).status).toBe(401);
  });

  it('limite par email : 5 demandes par heure', async () => {
    await registeredAgent({ email: 'limite@example.ma' });
    const ag = await agent();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await ag.post('/api/auth/login/code', { email: 'limite@example.ma' })).status);
    expect(statuses.slice(0, 5).every((s) => s === 202)).toBe(true);
    expect(statuses[5]).toBe(429);
    // Une autre adresse depuis la même IP passe encore
    expect((await ag.post('/api/auth/login/code', { email: 'autre@example.ma' })).status).toBe(202);
  });

  it('limite par IP : 30 demandes par heure toutes adresses confondues', async () => {
    const ag = await agent();
    let first429 = -1;
    for (let i = 0; i < 40 && first429 < 0; i++) {
      const r = await ag.post('/api/auth/login/code', { email: `ip${i}@example.ma` });
      if (r.status === 429) first429 = i;
    }
    expect(first429).toBe(30);
  });
});
