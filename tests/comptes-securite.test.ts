import { eq } from 'drizzle-orm';
import { importPKCS8, SignJWT } from 'jose';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, otpCodes, staffNotifications, users } from '../src/db/schema.js';
import { dureeUniforme, plancher } from '../src/modules/auth/duree.js';
import { notifyTeam } from '../src/modules/team-notifications/team-notifications.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Comptes et accès : centre de notifications par rôle, codes, changement d'adresse, identité Google, invitation de l'équipe. */
beforeEach(resetDb);

const EMAIL = 'dr.amal@example.ma';
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const FEED = '/api/admin/team-notifications/feed';

describe('centre de notifications de l’équipe : chacun voit ce que son rôle permet (A07-5)', () => {
  const categories = async (ag: Awaited<ReturnType<typeof staffAgent>>, qs = '') => ((await ag.get(`${FEED}${qs}`)).body.items as { category: string }[]).map((i) => i.category).sort();

  it('un rédacteur ne lit pas les messages des membres, le commercial si ; compteur et « tout lu » suivent', async () => {
    const u = await registeredAgent();
    await u.post('/api/chat', { subject: 'Question privée', body: 'SECRET-MEMBRE-42' }).expect(201);
    await u.post('/api/leads', { rubric: 'finance', type: 'demande_financement', city: 'Rabat', message: 'Financer un fauteuil.', data: {}, partnerConsent: false }).expect(201);
    await db.insert(staffNotifications).values([
      { category: 'moderation_queue', title: 'Vérification en attente : Dr Untel', emailOutcome: 'skipped_disabled' },
      { category: 'weekly_report', title: 'Rapport de la semaine', emailOutcome: 'skipped_disabled' },
    ]);
    const editor = await staffAgent('redac@wisal.ma', 'editor');
    const feed = await editor.get(FEED);
    expect(feed.status).toBe(200);
    expect(JSON.stringify(feed.body)).not.toMatch(/SECRET-MEMBRE-42|Question privée|WSL-|Dr Untel/);
    expect(feed.body.items).toHaveLength(1);
    expect(feed.body.unread).toBe(1);
    expect(await categories(editor, '?category=chat_message')).toEqual([]);
    await editor.post(`${FEED}/read`, { ids: 'all' }).expect(204);
    expect((await editor.get(FEED)).body.unread).toBe(0);

    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect(await categories(sales)).toEqual(['chat_message', 'new_lead', 'weekly_report']);
    expect((await sales.get(FEED)).body.unread).toBe(3);
    expect(await categories(await staffAgent('nadia@wisal.ma', 'moderator'))).toEqual(['moderation_queue', 'weekly_report']);
    expect(await categories(await staffAgent('sara@wisal.ma', 'super_admin'))).toEqual(['chat_message', 'moderation_queue', 'new_lead', 'weekly_report']);
  });

  it('un commercial voit les remboursements à examiner, pas le reste de la modération (B5, E7)', async () => {
    await db.insert(staffNotifications).values([
      { category: 'moderation_queue', title: 'Remboursement à examiner', payload: { kind: 'cancelled', paymentId: 'x', payableType: 'supply_order' }, emailOutcome: 'skipped_disabled' },
      { category: 'moderation_queue', title: 'Vérification en attente : Dr Untel', emailOutcome: 'skipped_disabled' },
    ]);
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const feed = await sales.get(FEED);
    expect([feed.body.items.map((i: { title: string }) => i.title), feed.body.unread]).toEqual([['Remboursement à examiner'], 1]);
    expect(await categories(await staffAgent('redac@wisal.ma', 'editor'))).toEqual([]);
  });

  it('les destinataires d’une catégorie qui cite des membres sont choisis par un super admin (B5, E7)', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const manager = await staffAgent('lina@wisal.ma', 'notifications_manager');
    const put = (ag: typeof admin, category: string, body: object) => ag.a.put(`/api/admin/team-notifications/settings/${category}`).set('X-CSRF-Token', ag.csrf).send(body);
    await put(admin, 'chat_message', { enabled: true, recipients: ['equipe@wisal.ma'] }).expect(200);
    for (const recipients of [['equipe@wisal.ma', 'lina@wisal.ma'], []]) expect((await put(manager, 'chat_message', { enabled: true, recipients })).status).toBe(403);
    await put(manager, 'chat_message', { enabled: false, recipients: ['equipe@wisal.ma'] }).expect(200);
    await put(manager, 'backup_alert', { enabled: true, recipients: ['lina@wisal.ma'] }).expect(200);
  });

  it('le journal des envois ne montre ni le contenu des e-mails ni l’objet d’une conversation au gestionnaire de notifications', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const manager = await staffAgent('lina@wisal.ma', 'notifications_manager');
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma'], admin.id);
    await notifyTeam(db, 'chat_message', { title: 'Message', email: { subject: 'Nouveau message — Question privée', html: '<p>SECRET-MEMBRE-42</p>', text: 'SECRET-MEMBRE-42', tag: 'chat_team' } });
    expect(JSON.stringify((await db.select().from(emailDeliveries)).map((d) => d.payload))).toContain('SECRET-MEMBRE-42');
    const url = '/api/admin/team-notifications/deliveries?category=chat_message';
    const seen = await manager.get(url);
    expect(seen.body.items).toHaveLength(1);
    expect(seen.body.items[0]).toMatchObject({ template: 'chat_team', recipients: ['equipe@wisal.ma'], status: 'sent', subject: 'Messages du chat' });
    expect(JSON.stringify(seen.body)).not.toMatch(/SECRET-MEMBRE-42|Question privée/);
    const full = await admin.get(url);
    expect(full.body.items[0].subject).toBe('Nouveau message — Question privée');
    expect(JSON.stringify(full.body)).not.toContain('SECRET-MEMBRE-42');
  });
});

describe('codes par e-mail : rien ne dit qu’un compte existe (A07-6)', () => {
  it('mêmes réponses pour un compte existant et une adresse inconnue après six codes faux, dans les trois parcours', async () => {
    await registeredAgent();
    const pending = await agent();
    await pending.post('/api/auth/register', { email: 'attente@example.ma', password: 'MotDePasse2026', firstName: 'A', lastName: 'B', phone: '0612345678', accountType: 'candidate', acceptTerms: true }).expect(202);
    const ag = await agent();
    const answers = async (path: string, email: string, extra: object = {}) => {
      const out: string[] = [];
      for (let i = 0; i < 6; i++) {
        const r = await ag.post(path, { email, code: '000000', ...extra });
        out.push(`${r.status} ${r.body.code} ${r.body.message}`);
      }
      return out;
    };
    await ag.post('/api/auth/forgot-password', { email: EMAIL }).expect(202);
    await ag.post('/api/auth/login/code', { email: EMAIL }).expect(202);
    const password = { password: 'NouveauMotDePasse2026' };
    const unknown = await answers('/api/auth/reset-password', 'inconnu@example.ma', password);
    expect(new Set(unknown)).toEqual(new Set(['400 OTP_INVALID Code invalide ou expiré. Demandez un nouveau code.']));
    expect(await answers('/api/auth/reset-password', EMAIL, password)).toEqual(unknown);
    expect(await answers('/api/auth/login/code/verify', EMAIL)).toEqual(unknown);
    expect(await answers('/api/auth/login/code/verify', 'inconnu@example.ma')).toEqual(unknown);
    expect(await answers('/api/auth/verify-email', 'attente@example.ma')).toEqual(unknown);
    expect(await answers('/api/auth/verify-email', EMAIL)).toEqual(unknown);
  });
});

describe('codes bloqués et durée des réponses (B5, E5 et E6)', () => {
  it('plafond quotidien atteint : l’e-mail l’explique, sans code ; la réponse à l’écran ne change pas', async () => {
    await registeredAgent();
    const id = await userId(EMAIL);
    const ag = await agent();
    const normal = await ag.post('/api/auth/forgot-password', { email: 'inconnu@example.ma' });
    for (const [purpose, path] of [['reset_password', '/api/auth/forgot-password'], ['login_code', '/api/auth/login/code']] as const) {
      await db.insert(otpCodes).values(Array.from({ length: 4 }, () => ({ userId: id, purpose, codeHash: 'x', attempts: 5, expiresAt: new Date(), consumedAt: new Date() })));
      devOutbox.length = 0;
      const res = await ag.post(path, { email: EMAIL });
      expect([res.status, res.body]).toEqual([normal.status, normal.body]);
      expect(devOutbox.map((m) => [m.to, m.tag])).toEqual([[EMAIL, 'otp_blocked']]);
      expect(devOutbox[0]!.text).toContain('aucun code n’est accepté');
      expect(devOutbox[0]!.subject + devOutbox[0]!.text).not.toMatch(/\b\d{6}\b/);
    }
  });

  it('même durée plancher, que l’adresse soit connue ou non ; un code juste n’attend pas', async () => {
    await registeredAgent();
    const ag = await agent();
    plancher.ms = 8000;
    try {
      const time = async (path: string, body: object) => {
        const t = Date.now();
        await ag.post(path, body);
        return Date.now() - t;
      };
      const calls = [EMAIL, 'inconnu@example.ma'].flatMap((email) => [
        time('/api/auth/forgot-password', { email }),
        time('/api/auth/login/code', { email }),
        time('/api/auth/resend-verification', { email }),
        time('/api/auth/verify-email', { email, code: '000000' }),
        time('/api/auth/login/code/verify', { email, code: '000000' }),
        time('/api/auth/reset-password', { email, code: '000000', password: 'NouveauMotDePasse2026' }),
      ]);
      for (const ms of await Promise.all(calls)) expect(ms).toBeGreaterThanOrEqual(8000);
      expect(await dureeUniforme(async () => 'ok', { succes: false })).toBe('ok');
    } finally {
      plancher.ms = 0;
    }
  });
});

describe('changement d’adresse par l’équipe (A07-8)', () => {
  it('l’ancienne adresse est prévenue, sans la nouvelle en clair ; rien si l’adresse ne change pas', async () => {
    await registeredAgent();
    const id = await userId(EMAIL);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const patch = (body: object) => mod.a.patch(`/api/admin/accounts/users/${id}`).set('X-CSRF-Token', mod.csrf).send(body);
    devOutbox.length = 0;
    await patch({ lastName: 'Idrissi', email: EMAIL.toUpperCase() }).expect(200);
    expect(devOutbox).toHaveLength(0);
    await patch({ email: 'pirate@example.ma' }).expect(200);
    const mails = devOutbox.filter((m) => m.to === EMAIL);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ tag: 'account_email_changed', priority: 'critical' });
    expect(mails[0]!.html).toContain('p•••@example.ma');
    expect(mails[0]!.html).toContain('/contact');
    expect(mails[0]!.html + mails[0]!.text).not.toContain('pirate@example.ma');
  });
});

describe('connexion Google (A07-10)', () => {
  const token = async (sub: string, email: string) =>
    new SignJWT({ email_verified: true, sub, email }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('https://accounts.google.com').setAudience('wisal-test.apps.googleusercontent.com').setIssuedAt().setExpirationTime('5m').sign(await importPKCS8(process.env.TEST_GOOGLE_PRIVATE_KEY!, 'RS256'));

  it('une autre identité Google avec la même adresse ne prend pas un compte déjà lié', async () => {
    await registeredAgent();
    await (await agent()).post('/api/auth/google', { credential: await token('sub-1', EMAIL) }).expect(200);
    const intrus = await agent();
    const res = await intrus.post('/api/auth/google', { credential: await token('sub-2', EMAIL) });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('GOOGLE_ACCOUNT_MISMATCH');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect((await intrus.get('/api/auth/me')).status).toBe(401);
    expect((await db.select().from(users).where(eq(users.email, EMAIL)))[0]!.googleSub).toBe('sub-1');
    // L'identité liée continue d'ouvrir le compte
    await (await agent()).post('/api/auth/google', { credential: await token('sub-1', EMAIL) }).expect(200);
  });
});
