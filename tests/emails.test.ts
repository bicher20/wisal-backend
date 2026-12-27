import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, emailDeliveries, emailSuppressions, emailTemplates, emailUsage, staffNotifications } from '../src/db/schema.js';
import { env } from '../src/config/env.js';
import { checkQuotaThresholds, dayPeriod, handleResendEvent, monthPeriod, nextPeriodStart, purgeOldPayloads, quotaDecision, reserveSend } from '../src/modules/emails/emails.service.js';
import { signSvix } from '../src/modules/emails/emails.webhook.js';
import { unsubscribeToken } from '../src/modules/emails/emails.unsubscribe.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox, ProviderError, sendMail, setMailTransport, type Mail } from '../src/shared/email/mailer.js';
import { layout } from '../src/shared/email/templates.js';
import { agent, app, registeredAgent, resetDb, staffAgent } from './helpers.js';
import request from 'supertest';

beforeEach(resetDb);
afterEach(() => setMailTransport());

const mail = (over: Partial<Mail> = {}): Mail => ({ to: 'dr.salma@exemple.ma', subject: 'Sujet', html: layout('Sujet', '<p>Bonjour</p>'), text: 'Bonjour', tag: 'lead_ack', ...over });
const setUsage = async (day: number, month = day) => {
  for (const [kind, period, count] of [['day', dayPeriod(), day], ['month', monthPeriod(), month]] as const) {
    await db.insert(emailUsage).values({ kind, period, count }).onConflictDoUpdate({ target: [emailUsage.kind, emailUsage.period], set: { count } });
  }
};
/** Un envoi compté, comme le fait `deliverMail`. */
const recordSent = async (d: typeof db) => {
  await reserveSend(d, 'critical');
  await checkQuotaThresholds(d);
};
const lastRow = async () => (await db.select().from(emailDeliveries)).sort((a, b) => +b.createdAt - +a.createdAt)[0]!;

describe('journal de tous les e-mails', () => {
  it('chaque e-mail est journalisé avec sa priorité ; les codes sont masqués et jamais conservés', async () => {
    const dr = await registeredAgent();
    const rows = await db.select().from(emailDeliveries);
    const code = rows.find((r) => r.template === 'verify_email')!;
    expect(code).toMatchObject({ status: 'sent', priority: 'critical', audience: 'user', payload: null, recipients: [dr.user.email] });
    expect(code.subject).not.toMatch(/\d{6}/);
    await sendMail(mail());
    const ack = await lastRow();
    expect(ack).toMatchObject({ template: 'lead_ack', priority: 'business', status: 'sent' });
    expect(ack.payload?.html).toContain('Édité par ALL MEDICAL, société');
    const usage = await db.select().from(emailUsage);
    expect(usage.find((u) => u.kind === 'day')?.count).toBe(2);
  });
});

describe('offre gratuite Resend : plafonds et priorités', () => {
  it('marketing reporté dès 50 % du jour ; engagement envoyé jusqu’à 80 % ; priorité explicite prioritaire sur le tag', async () => {
    await setUsage(50, 50);
    expect(await sendMail(mail({ tag: 'newsletter' }))).toMatchObject({ status: 'deferred' });
    expect(await sendMail(mail({ tag: 'search_alert' }))).toMatchObject({ status: 'sent' });
    expect(await sendMail(mail({ tag: 'lead_ack', priority: 'marketing' }))).toMatchObject({ status: 'deferred' });
    expect((await lastRow()).priority).toBe('marketing');
  });

  it('mode Pro : plus de limite par jour, seul le plafond du mois compte ; pas d’alerte quotidienne', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await setUsage(150, 150);
    expect((await quotaDecision(db, 'business')).defer).toBe(true);
    await setSetting(db, 'emails.quota', { proMode: true, dailyCap: 100, monthlyCap: 50000, engagementDeferPct: 80, marketingDeferPct: 50, alertPct: 80 }, admin.id);
    expect((await quotaDecision(db, 'marketing')).defer).toBe(false);
    await recordSent(db);
    expect(await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'email_quota'))).toHaveLength(0);
    await db.update(emailUsage).set({ count: 50000 }).where(eq(emailUsage.kind, 'month'));
    expect(await quotaDecision(db, 'business')).toMatchObject({ defer: true, until: nextPeriodStart('month') });
    const usage = await admin.get('/api/admin/emails/usage');
    expect(usage.body.config.proMode).toBe(true);
  });

  it('priorité faible reportée au lendemain au-delà de 80 % du jour ; normale et critique envoyées', async () => {
    await setUsage(80, 80);
    const low = await sendMail(mail({ tag: 'search_alert' }));
    expect(low).toMatchObject({ status: 'deferred' });
    const row = await lastRow();
    expect(row.status).toBe('deferred');
    expect(row.deferredUntil!.getTime()).toBeGreaterThanOrEqual(nextPeriodStart('day').getTime());
    expect(await sendMail(mail({ tag: 'lead_ack' }))).toMatchObject({ status: 'sent' });
    expect(await sendMail(mail({ tag: 'login_code' }))).toMatchObject({ status: 'sent' });
  });

  it('plafond du jour atteint : normal reporté, critique toujours envoyé ; plafond du mois : report au mois suivant', async () => {
    await setUsage(100, 100);
    expect(await sendMail(mail({ tag: 'lead_ack' }))).toMatchObject({ status: 'deferred' });
    expect(await sendMail(mail({ tag: 'supply_order_confirmed' }))).toMatchObject({ status: 'sent' });
    expect(await sendMail(mail({ tag: 'reset_password' }))).toMatchObject({ status: 'sent' });
    const monthly = await quotaDecision(db, 'business', new Date());
    expect(monthly.defer).toBe(true);
    await db.delete(emailUsage);
    await setUsage(0, 3000);
    const d = await quotaDecision(db, 'business');
    expect(d).toMatchObject({ defer: true, until: nextPeriodStart('month') });
  });

  it('plafonds réglables : un plafond relevé débloque les envois', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await setUsage(100, 100);
    expect((await quotaDecision(db, 'business')).defer).toBe(true);
    await setSetting(db, 'emails.quota', { dailyCap: 1000, monthlyCap: 50000, engagementDeferPct: 80, marketingDeferPct: 50, alertPct: 80 }, admin.id);
    // Ancien format enregistré (lowDeferPct) : relu avec les valeurs par défaut des nouveaux champs
    await setSetting(db, 'emails.quota', { dailyCap: 1000, monthlyCap: 50000, lowDeferPct: 80, alertPct: 80 }, admin.id);
    expect((await quotaDecision(db, 'business')).defer).toBe(false);
  });

  it('alerte de l’équipe à 80 % : une seule fois par période, dans le centre de notifications', async () => {
    await setUsage(78, 78);
    await recordSent(db);
    expect(await db.select().from(staffNotifications)).toHaveLength(0);
    await recordSent(db);
    await recordSent(db);
    const alerts = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'email_quota'));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.title).toContain('80 % du plafond du jour');
    expect(alerts[0]!.link).toBe('/emails');
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'emails.quota_threshold'))).toHaveLength(1);
  });

  it('429 Resend sans perte : cadence → nouvel essai dans quelques secondes ; quota → report et compteur synchronisé ; codes non reportés', async () => {
    setMailTransport(async () => {
      throw new ProviderError('rate_limit_exceeded', 'Too many requests', 429);
    });
    const r = await sendMail(mail());
    expect(r).toMatchObject({ status: 'deferred' });
    expect((r as { deferredUntil: Date }).deferredUntil.getTime() - Date.now()).toBeLessThan(15_000);

    setMailTransport(async () => {
      throw new ProviderError('daily_quota_exceeded', 'Daily quota exceeded', 429);
    });
    expect(await sendMail(mail({ tag: 'supply_order_shipped' }))).toMatchObject({ status: 'deferred' });
    const [day] = await db.select().from(emailUsage).where(and(eq(emailUsage.kind, 'day'), eq(emailUsage.period, dayPeriod())));
    expect(day!.count).toBe(100);
    expect(await sendMail(mail({ tag: 'login_code' }))).toMatchObject({ status: 'failed' });
    expect((await lastRow()).lastError).toContain('code à usage unique non reporté');
  });
});

describe('liste de suppression', () => {
  it('rejet définitif : plus rien ; désinscription : seulement les e-mails non transactionnels', async () => {
    await db.insert(emailSuppressions).values([{ email: 'rejet@exemple.ma', reason: 'bounce' }, { email: 'desabonne@exemple.ma', reason: 'unsubscribe' }]);
    expect(await sendMail(mail({ to: 'rejet@exemple.ma', tag: 'login_code' }))).toMatchObject({ status: 'suppressed' });
    expect(await sendMail(mail({ to: 'desabonne@exemple.ma', tag: 'search_alert' }))).toMatchObject({ status: 'suppressed' });
    expect(await sendMail(mail({ to: 'desabonne@exemple.ma', tag: 'lead_ack' }))).toMatchObject({ status: 'sent' });
    expect(devOutbox.filter((m) => m.to === 'rejet@exemple.ma')).toHaveLength(0);
  });
});

describe('webhook Resend (Svix)', () => {
  const secret = `whsec_${Buffer.from('cle-de-webhook-de-test-wisal-32oc').toString('base64')}`;
  const post = (body: object, opts: { sig?: string; ts?: number } = {}) => {
    const raw = JSON.stringify(body);
    const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
    return request(app)
      .post('/api/webhooks/resend')
      .set('Content-Type', 'application/json')
      .set('svix-id', 'msg_test')
      .set('svix-timestamp', ts)
      .set('svix-signature', opts.sig ?? `v1,${signSvix(secret, 'msg_test', ts, raw)}`)
      .send(raw);
  };
  beforeEach(() => {
    (env as { RESEND_WEBHOOK_SECRET?: string }).RESEND_WEBHOOK_SECRET = secret;
  });
  afterEach(() => {
    (env as { RESEND_WEBHOOK_SECRET?: string }).RESEND_WEBHOOK_SECRET = undefined;
  });

  it('signature absente ou fausse refusée ; non configuré → 503', async () => {
    expect((await post({ type: 'email.delivered' }, { sig: 'v1,faux' })).status).toBe(401);
    expect((await post({ type: 'email.delivered' }, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    (env as { RESEND_WEBHOOK_SECRET?: string }).RESEND_WEBHOOK_SECRET = undefined;
    expect((await post({ type: 'email.delivered' })).status).toBe(503);
  });

  it('délivré, rejet définitif (→ suppression), plainte (→ suppression) ; rejet temporaire sans suppression', async () => {
    setMailTransport(async (m) => ({ id: `re_${m.to}` }));
    await sendMail(mail({ to: 'ok@exemple.ma' }));
    await sendMail(mail({ to: 'ko@exemple.ma' }));
    await sendMail(mail({ to: 'spam@exemple.ma' }));
    await sendMail(mail({ to: 'temp@exemple.ma' }));
    await post({ type: 'email.delivered', data: { email_id: 're_ok@exemple.ma', to: ['ok@exemple.ma'] } }).expect(204);
    await post({ type: 'email.bounced', data: { email_id: 're_ko@exemple.ma', to: ['ko@exemple.ma'], bounce: { type: 'Permanent', subType: 'General', message: 'Adresse inexistante' } } }).expect(204);
    await post({ type: 'email.complained', data: { email_id: 're_spam@exemple.ma', to: ['spam@exemple.ma'] } }).expect(204);
    await post({ type: 'email.bounced', data: { email_id: 're_temp@exemple.ma', to: ['temp@exemple.ma'], bounce: { type: 'Transient', subType: 'MailboxFull', message: 'Boîte pleine' } } }).expect(204);
    // Un « délivré » arrivé après le rejet ne l'écrase pas
    await handleResendEvent(db, { type: 'email.delivered', data: { email_id: 're_ko@exemple.ma' } });
    const rows = await db.select().from(emailDeliveries);
    const by = (to: string) => rows.find((r) => r.recipients[0] === to)!;
    expect(by('ok@exemple.ma')).toMatchObject({ status: 'delivered', lastEvent: 'email.delivered' });
    expect(by('ko@exemple.ma')).toMatchObject({ status: 'bounced', lastError: 'Adresse inexistante' });
    expect(by('spam@exemple.ma').status).toBe('complained');
    const sup = await db.select().from(emailSuppressions);
    expect(sup.map((s) => `${s.email}:${s.reason}`).sort()).toEqual(['ko@exemple.ma:bounce', 'spam@exemple.ma:complaint']);
  });
});

describe('désinscription en un clic', () => {
  it('GET affiche une confirmation sans désinscrire ; POST (un clic RFC 8058) désinscrit ; jeton falsifié refusé', async () => {
    const t = unsubscribeToken('lecteur@exemple.ma');
    const page = await request(app).get(`/api/emails/unsubscribe?t=${t}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Confirmer la désinscription');
    expect(await db.select().from(emailSuppressions)).toHaveLength(0);
    // Client de messagerie : POST sans cookie ni jeton CSRF
    await request(app).post(`/api/emails/unsubscribe?t=${t}`).type('form').send('List-Unsubscribe=One-Click').expect(200);
    const [row] = await db.select().from(emailSuppressions);
    expect(row).toMatchObject({ email: 'lecteur@exemple.ma', reason: 'unsubscribe' });
    await request(app).post('/api/emails/unsubscribe?t=abc.def').type('form').send('List-Unsubscribe=One-Click').expect(400);
    // Un rejet définitif n'est pas rétrogradé par une désinscription
    await db.update(emailSuppressions).set({ reason: 'bounce' });
    await request(app).post(`/api/emails/unsubscribe?t=${t}`).type('form').send('').expect(200);
    expect((await db.select().from(emailSuppressions))[0]!.reason).toBe('bounce');
  });
});

describe('écran admin « E-mails »', () => {
  it('droits : consommation et journal (notifications), plafonds (super admin), refus client et équipe sans droit', async () => {
    const manager = await staffAgent('leila@wisal.ma', 'notifications_manager');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const client = await registeredAgent({ email: 'client@exemple.ma' });
    expect((await manager.get('/api/admin/emails/usage')).status).toBe(200);
    expect((await sales.get('/api/admin/emails/usage')).status).toBe(403);
    expect((await client.get('/api/admin/emails/usage')).status).toBe(403);
    expect((await sales.get('/api/admin/emails/deliveries')).status).toBe(403);
    const put = await manager.a.put('/api/admin/emails/quota').set('X-CSRF-Token', manager.csrf).send({ dailyCap: 500, monthlyCap: 15000, engagementDeferPct: 80, marketingDeferPct: 50, alertPct: 80 });
    expect(put.status).toBe(403);
    // Aperçus : toute l'équipe
    expect((await sales.get('/api/admin/emails/previews/login_code')).status).toBe(200);
    expect((await client.get('/api/admin/emails/previews/login_code')).status).toBe(403);
    expect((await (await agent()).get('/api/admin/emails/usage')).status).toBe(401);
  });

  it('plafonds modifiés par le super admin (validation stricte, audit), consommation, journal filtré', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const bad = await admin.a.put('/api/admin/emails/quota').set('X-CSRF-Token', admin.csrf).send({ dailyCap: 0, monthlyCap: 3000, engagementDeferPct: 80, marketingDeferPct: 50, alertPct: 80 });
    expect(bad.status).toBe(400);
    const extra = await admin.a.put('/api/admin/emails/quota').set('X-CSRF-Token', admin.csrf).send({ dailyCap: 100, monthlyCap: 3000, engagementDeferPct: 80, marketingDeferPct: 50, alertPct: 80, autre: 1 });
    expect(extra.status).toBe(400);
    const ok = await admin.a.put('/api/admin/emails/quota').set('X-CSRF-Token', admin.csrf).send({ dailyCap: 500, monthlyCap: 15000, engagementDeferPct: 70, marketingDeferPct: 40, alertPct: 90 });
    expect(ok.status).toBe(200);
    expect(ok.body.day.cap).toBe(500);
    expect(ok.body.config.engagementDeferPct).toBe(70);
    expect(ok.body.config.proMode).toBe(false);
    await sendMail(mail({ tag: 'search_alert', to: 'x@exemple.ma' }));
    const usage = await admin.get('/api/admin/emails/usage');
    expect(usage.body.day.count).toBeGreaterThanOrEqual(1);
    expect(usage.body.month.cap).toBe(15000);
    const low = await admin.get('/api/admin/emails/deliveries?priority=engagement');
    expect(low.body.total).toBe(1);
    expect(low.body.items[0]).toMatchObject({ template: 'search_alert', resendable: true });
    const search = await admin.get('/api/admin/emails/deliveries?q=x@exemple');
    expect(search.body.total).toBe(1);
  });

  it('renvoi : nouvelle ligne liée, contenu identique ; code à usage unique non renvoyable ; contenu visible', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await sendMail(mail({ to: 'renvoi@exemple.ma' }));
    const original = await lastRow();
    devOutbox.length = 0;
    const res = await admin.post(`/api/admin/emails/deliveries/${original.id}/resend`);
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('sent');
    const [copy] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.resentFromId, original.id));
    expect(copy!.recipients).toEqual(['renvoi@exemple.ma']);
    expect(devOutbox[0]!.html).toBe(original.payload!.html);
    expect((devOutbox[0]!.html.match(/Édité par/g) ?? []).length).toBe(1);
    const content = await admin.get(`/api/admin/emails/deliveries/${original.id}/content`);
    expect(content.body.html).toContain('data:image/png;base64,');

    const [codeRow] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'verify_email'));
    const refused = await admin.post(`/api/admin/emails/deliveries/${codeRow!.id}/resend`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('NOT_RESENDABLE');
    expect((await admin.post('/api/admin/emails/deliveries/00000000-0000-4000-8000-000000000000/resend')).status).toBe(404);
  });

  it('liste de suppression : ajout, recherche, retrait audité', async () => {
    const manager = await staffAgent('leila@wisal.ma', 'notifications_manager');
    expect((await manager.post('/api/admin/emails/suppressions', { email: 'pas-une-adresse' })).status).toBe(400);
    expect((await manager.post('/api/admin/emails/suppressions', { email: 'Stop@Exemple.ma' })).status).toBe(201);
    const list = await manager.get('/api/admin/emails/suppressions?q=stop');
    expect(list.body.items[0]).toMatchObject({ email: 'stop@exemple.ma', reason: 'manual' });
    expect(await sendMail(mail({ to: 'stop@exemple.ma' }))).toMatchObject({ status: 'suppressed' });
    expect(await sendMail(mail({ to: 'stop@exemple.ma', tag: 'login_code' }))).toMatchObject({ status: 'sent' });
    await manager.post('/api/admin/emails/suppressions/remove', { email: 'stop@exemple.ma' }).expect(204);
    expect((await manager.post('/api/admin/emails/suppressions/remove', { email: 'stop@exemple.ma' })).status).toBe(404);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'emails.suppression_removed'))).toHaveLength(1);
  });

  it('aperçus : exemples, modèle modifié avec son texte, brouillon de l’éditeur dans l’enveloppe commune', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const keys = await admin.get('/api/admin/emails/previews');
    expect(keys.body.items.map((i: { key: string }) => i.key)).toEqual(expect.arrayContaining(['login_code', 'lead_alert', 'search_alert', 'lead_ack', 'auto_lead_unhandled']));
    expect((await admin.get('/api/admin/emails/previews/notification')).body.audience).toBe('team');
    const p = await admin.get('/api/admin/emails/previews/search_alert');
    expect(p.body).toMatchObject({ priority: 'engagement', audience: 'user' });
    expect(p.body.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(p.body.html).toContain('data:image/png;base64,');
    // Modèle jamais modifié : aperçu du texte par défaut
    expect((await admin.get('/api/admin/emails/previews/template:lead_ack')).body.subject).toBe('Votre demande WSL-2612-0042 est bien reçue');
    await admin.a.put('/api/admin/cms/email-templates/lead_ack').set('X-CSRF-Token', admin.csrf).send({ subject: 'Demande {{reference}} reçue', body: '<p>Bonjour {{firstName}},</p><p><a href="{{link}}">Suivre ma demande</a></p>' }).expect(204);
    const custom = await admin.get('/api/admin/emails/previews/template:lead_ack');
    expect(custom.body.subject).toBe('Demande WSL-2612-0042 reçue');
    expect(custom.body.html).toContain('class="btn"');
    expect(custom.body.text).toContain('Suivre ma demande : ');
    const draft = await admin.post('/api/admin/emails/previews/template/login_code', { subject: 'Code {{code}}', body: '<p>Votre code :</p><p>{{code}}</p><script>alert(1)</script>' });
    expect(draft.status).toBe(200);
    expect(draft.body.html).toContain('class="code"');
    expect(draft.body.html).not.toContain('<script>alert');
    expect(await db.select().from(emailTemplates)).toHaveLength(1);
  });

  it('modèle modifié dans l’admin : envoyé dans l’enveloppe commune (logo, pied de page)', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await admin.a.put('/api/admin/cms/email-templates/verify_email').set('X-CSRF-Token', admin.csrf).send({ subject: 'Code Wisal {{code}}', body: '<p>Bonjour {{firstName}},</p><p>{{code}}</p>' }).expect(204);
    devOutbox.length = 0;
    await registeredAgent({ email: 'nouveau@exemple.ma' });
    const sent = devOutbox.find((m) => m.to === 'nouveau@exemple.ma')!;
    expect(sent.html).toContain('cid:wisal-logo');
    expect(sent.html).toContain('class="code"');
    expect(sent.html).toContain('Édité par ALL MEDICAL, société');
    expect(sent.attachments?.[0]?.contentId).toBe('wisal-logo');
  });
});

describe('maintenance', () => {
  it('contenu des envois effacé après 30 jours ; logo servi publiquement', async () => {
    await sendMail(mail());
    await db.update(emailDeliveries).set({ createdAt: new Date(Date.now() - 31 * 86400_000) });
    expect(await purgeOldPayloads(db)).toBe(1);
    expect((await lastRow()).payload).toBeNull();
    const logo = await request(app).get('/email-assets/wisal-logo-email-v1.png');
    expect(logo.status).toBe(200);
    expect(logo.headers['content-type']).toBe('image/png');
    expect(logo.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });
});
