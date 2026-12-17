import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, organizations, otpCodes, outbox, sessions, users } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, app, lastOtpFor, registeredAgent, resetDb, validUser } from './helpers.js';
import request from 'supertest';

beforeEach(resetDb);

const cookieValue = (res: request.Response, name: string) => {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const c = raw.find((x) => x.startsWith(`${name}=`));
  return c?.split(';')[0]?.split('=').slice(1).join('=');
};

describe('protection CSRF', () => {
  it('refuse une requête qui modifie des données sans jeton', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'a@b.ma', password: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });
});

describe('inscription', () => {
  it('crée un compte en attente, son cabinet, et envoie un code par email', async () => {
    const ag = await agent();
    const res = await ag.post('/api/auth/register', validUser());
    expect(res.status).toBe(202);

    const [u] = await db.select().from(users).where(eq(users.email, 'dr.amal@example.ma'));
    expect(u?.status).toBe('pending_email');
    expect(u?.phone).toBe('+212612345678');
    expect(u?.passwordHash).toMatch(/^\$argon2id\$/);

    const orgs = await db.select().from(organizations);
    expect(orgs).toHaveLength(1);
    expect(orgs[0]?.verificationStatus).toBe('pending');

    const [box] = await db.select().from(outbox);
    expect(box?.topic).toBe('authz.tuples');

    expect(lastOtpFor('dr.amal@example.ma')).toMatch(/^\d{6}$/);
    // Le code n'est jamais stocké en clair
    const [otp] = await db.select().from(otpCodes);
    expect(otp?.codeHash).not.toContain(lastOtpFor('dr.amal@example.ma'));
  });

  it('valide les champs et renvoie des erreurs en français', async () => {
    const ag = await agent();
    const res = await ag.post('/api/auth/register', validUser({ phone: '12345', password: 'court', organizationName: undefined }));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    const paths = res.body.details.map((i: { path: string[] }) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['phone', 'password']));
  });

  it('refuse les champs inconnus (pas d’élévation de droits par le corps de requête)', async () => {
    const ag = await agent();
    const res = await ag.post('/api/auth/register', validUser({ kind: 'staff' }));
    expect(res.status).toBe(400);
  });

  it('ne révèle pas qu’un email existe déjà', async () => {
    await registeredAgent();
    const ag = await agent();
    const res = await ag.post('/api/auth/register', validUser({ firstName: 'Autre' }));
    expect(res.status).toBe(202);
    const all = await db.select().from(users);
    expect(all).toHaveLength(1);
  });
});

describe('confirmation par code', () => {
  it('limite les essais puis bloque le code', async () => {
    const ag = await agent();
    await ag.post('/api/auth/register', validUser());
    const good = lastOtpFor('dr.amal@example.ma');
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const r = await ag.post('/api/auth/verify-email', { email: 'dr.amal@example.ma', code: bad });
      expect(r.body.code).toBe('OTP_INVALID');
    }
    const locked = await ag.post('/api/auth/verify-email', { email: 'dr.amal@example.ma', code: good });
    expect(locked.body.code).toBe('OTP_LOCKED');
  });

  it('active le compte, ouvre une session et offre les crédits de bienvenue', async () => {
    const { get } = await registeredAgent();
    const me = await get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.status).toBe('active');
    expect(me.body.credits).toBe(5);
    expect(me.body.organizations[0].role).toBe('owner');
    expect(me.body.passwordHash).toBeUndefined();
  });

  it('un code ne sert qu’une fois', async () => {
    const ag = await agent();
    await ag.post('/api/auth/register', validUser());
    const code = lastOtpFor('dr.amal@example.ma');
    await ag.post('/api/auth/verify-email', { email: 'dr.amal@example.ma', code }).expect(200);
    const again = await ag.post('/api/auth/verify-email', { email: 'dr.amal@example.ma', code });
    expect(again.status).toBe(400);
  });

  it('crédite le parrain (3) et le filleul (5 + 2)', async () => {
    const sponsor = await registeredAgent();
    const code = (await sponsor.get('/api/auth/me')).body.referralCode;
    const referee = await registeredAgent({ email: 'dr.karim@example.ma', referralCode: code });
    expect((await referee.get('/api/auth/me')).body.credits).toBe(7);
    expect((await sponsor.get('/api/auth/me')).body.credits).toBe(8);
  });

  it('impose un délai avant de renvoyer un code', async () => {
    const ag = await agent();
    await ag.post('/api/auth/register', validUser());
    const sent = devOutbox.length;
    await ag.post('/api/auth/resend-verification', { email: 'dr.amal@example.ma' }).expect(202);
    expect(devOutbox.length).toBe(sent); // délai de 60 s non écoulé : pas de nouvel email
  });
});

describe('connexion et sessions', () => {
  it('refuse un mauvais mot de passe avec un message neutre', async () => {
    await registeredAgent();
    const ag = await agent();
    const res = await ag.post('/api/auth/login', { email: 'dr.amal@example.ma', password: 'Mauvais2026x' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
    const unknown = await ag.post('/api/auth/login', { email: 'inconnu@example.ma', password: 'Mauvais2026x' });
    expect(unknown.body).toEqual(res.body);
  });

  it('exige la confirmation de l’email', async () => {
    const ag = await agent();
    await ag.post('/api/auth/register', validUser());
    const res = await ag.post('/api/auth/login', { email: 'dr.amal@example.ma', password: 'MotDePasse2026' });
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('pose des cookies httpOnly, SameSite=Lax', async () => {
    await registeredAgent();
    const ag = await agent();
    const res = await ag.post('/api/auth/login', { email: 'DR.AMAL@example.ma', password: 'MotDePasse2026' });
    expect(res.status).toBe(200);
    const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join('\n');
    expect(raw).toMatch(/wisal_at=[^;]+;.*HttpOnly/);
    expect(raw).toMatch(/wisal_rt=[^;]+;.*Path=\/api\/auth.*HttpOnly/);
    expect(raw).toMatch(/SameSite=Lax/);
  });

  it('fait tourner le jeton de renouvellement et détecte sa réutilisation', async () => {
    await registeredAgent();
    const ag = await agent();
    const login = await ag.post('/api/auth/login', { email: 'dr.amal@example.ma', password: 'MotDePasse2026' });
    const oldRt = cookieValue(login, 'wisal_rt')!;

    const r1 = await ag.post('/api/auth/refresh');
    expect(r1.status).toBe(200);

    // Un attaquant rejoue l'ancien jeton : toute la famille est révoquée
    const replay = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', [`wisal_rt=${oldRt}`, `wisal_csrf=${ag.csrf}`])
      .set('X-CSRF-Token', ag.csrf);
    expect(replay.status).toBe(401);
    const r2 = await ag.post('/api/auth/refresh');
    expect(r2.status).toBe(401);

    const [reuse] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.refresh_reuse_detected'));
    expect(reuse).toBeDefined();
  });

  it('la déconnexion coupe l’accès immédiatement, même avec un ancien jeton d’accès', async () => {
    await registeredAgent();
    const ag = await agent();
    const login = await ag.post('/api/auth/login', { email: 'dr.amal@example.ma', password: 'MotDePasse2026' });
    const at = cookieValue(login, 'wisal_at')!;
    await ag.post('/api/auth/logout').expect(204);
    const me = await request(app).get('/api/auth/me').set('Cookie', [`wisal_at=${at}`]);
    expect(me.status).toBe(401);
  });

  it('un compte désactivé perd l’accès immédiatement', async () => {
    const { get } = await registeredAgent();
    await db.update(users).set({ status: 'disabled' });
    expect((await get('/api/auth/me')).status).toBe(401);
  });
});

describe('mot de passe oublié', () => {
  it('réinitialise et révoque toutes les sessions', async () => {
    const logged = await registeredAgent();
    const ag = await agent();
    await ag.post('/api/auth/forgot-password', { email: 'dr.amal@example.ma' }).expect(202);
    const code = lastOtpFor('dr.amal@example.ma');
    await ag.post('/api/auth/reset-password', { email: 'dr.amal@example.ma', code, password: 'NouveauMdp2027' }).expect(200);

    expect((await logged.get('/api/auth/me')).status).toBe(401);
    const active = await db.select().from(sessions).where(sql`${sessions.revokedAt} is null`);
    expect(active).toHaveLength(0);
    await ag.post('/api/auth/login', { email: 'dr.amal@example.ma', password: 'NouveauMdp2027' }).expect(200);
  });

  it('répond pareil pour un email inconnu', async () => {
    const ag = await agent();
    const res = await ag.post('/api/auth/forgot-password', { email: 'personne@example.ma' });
    expect(res.status).toBe(202);
    expect(devOutbox).toHaveLength(0);
  });
});

describe('santé et erreurs', () => {
  it('/health vérifie la base et Redis', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ database: 'ok', redis: 'ok' });
  });

  it('route inconnue : 404 propre', async () => {
    const res = await request(app).get('/api/inexistant');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });

  it('en-têtes de sécurité présents', async () => {
    const res = await request(app).get('/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
