import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, emailDeliveries, leads, listingPromotions, listings, promotionExposures, staffNotifications, users } from '../src/db/schema.js';
import { sendDailyDigest } from '../src/modules/leads/leads.jobs.js';
import { checkSla } from '../src/modules/leads/leads.service.js';
import { endStalePromotions, weightedPick } from '../src/modules/promotions/promotions.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox, setMailTransport } from '../src/shared/email/mailer.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);
afterEach(() => setMailTransport());

const leadBody = () => ({ rubric: 'finance', type: 'demande_financement', city: 'Casablanca', message: 'Financement d’un fauteuil', data: {}, partnerConsent: false, source: {} });

// ------------------------------------------------------------------ Notifications de l'équipe

describe('notifications de l’équipe', () => {
  it('sans destinataire : aucun email, mais l’événement est conservé et signalé au tableau de bord', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const dr = await registeredAgent();
    devOutbox.length = 0;
    await dr.post('/api/leads', leadBody()).expect(201);

    expect(devOutbox.filter((m) => m.tag === 'lead_alert')).toHaveLength(0);
    const [n] = await db.select().from(staffNotifications);
    expect(n).toMatchObject({ category: 'new_lead', emailOutcome: 'skipped_no_recipients', link: expect.stringMatching(/^\/crm\/leads\//) });

    const overview = await admin.get('/api/admin/overview');
    expect(overview.body.notificationWarnings.map((w: { category: string }) => w.category)).toEqual(['new_lead', 'overdue_callback', 'chat_message', 'daily_summary', 'map_quota', 'email_quota', 'weekly_report', 'backup_alert', 'moderation_queue', 'system_alert', 'payment_refund']);

    const feed = await admin.get('/api/admin/team-notifications/feed');
    expect(feed.body.unread).toBe(1);
    expect(feed.body.items[0]).toMatchObject({ category: 'new_lead', read: false });
    await admin.post('/api/admin/team-notifications/feed/read', { ids: 'all' }).expect(204);
    expect((await admin.get('/api/admin/team-notifications/feed?unread=true')).body.items).toHaveLength(0);
  });

  it('réglage par catégorie : validation, doublons retirés, désactivation indépendante, audit', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const bad = await admin.a.put('/api/admin/team-notifications/settings/new_lead').set('X-CSRF-Token', admin.csrf).send({ enabled: true, recipients: ['pas-un-email'] });
    expect(bad.status).toBe(400);

    const ok = await admin.a
      .put('/api/admin/team-notifications/settings/new_lead')
      .set('X-CSRF-Token', admin.csrf)
      .send({ enabled: true, recipients: ['Equipe@Wisal.ma', 'equipe@wisal.ma', 'direction@wisal.ma'] });
    expect(ok.status).toBe(200);
    expect(ok.body.recipients).toEqual(['equipe@wisal.ma', 'direction@wisal.ma']);
    await admin.a.put('/api/admin/team-notifications/settings/chat_message').set('X-CSRF-Token', admin.csrf).send({ enabled: false, recipients: ['chat@wisal.ma'] }).expect(200);

    const settings = await admin.get('/api/admin/team-notifications/settings');
    const byCat = Object.fromEntries(settings.body.categories.map((c: { category: string }) => [c.category, c]));
    expect(byCat.new_lead.recipients).toHaveLength(2);
    expect(byCat.chat_message.enabled).toBe(false);
    expect(settings.body.warnings.find((w: { category: string }) => w.category === 'chat_message').reason).toBe('disabled');
    expect(settings.body.warnings.find((w: { category: string }) => w.category === 'new_lead')).toBeUndefined();

    const dr = await registeredAgent();
    devOutbox.length = 0;
    await dr.post('/api/leads', leadBody()).expect(201);
    expect(devOutbox.filter((m) => m.tag === 'lead_alert').map((m) => m.to).sort()).toEqual(['direction@wisal.ma', 'equipe@wisal.ma']);
    // Le journal contient aussi les e-mails des utilisateurs (code d'inscription) : seuls ceux de l'équipe sont vérifiés ici
    const deliveries = (await db.select().from(emailDeliveries)).filter((d) => d.audience === 'team');
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((d) => d.status === 'sent' && d.attempts === 1 && d.category === 'new_lead')).toBe(true);

    // Chat désactivé : pas d'email, mais événement
    await dr.post('/api/chat', { subject: 'Question', body: 'Bonjour, une question rapide.' }).expect(201);
    expect(devOutbox.some((m) => m.tag === 'chat_team')).toBe(false);
    const chatEvents = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'chat_message'));
    expect(chatEvents[0]?.emailOutcome).toBe('skipped_disabled');

    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, 'notifications.team_updated'));
    expect(audits).toHaveLength(2);
  });

  it('compatibilité : l’ancien réglage leads.teamEmails alimente les 4 catégories tant que le nouveau n’existe pas', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma'], sales.id);
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/leads', leadBody());
    await db.update(leads).set({ slaDueAt: new Date(Date.now() - 60_000) }).where(eq(leads.id, body.id));
    devOutbox.length = 0;
    expect(await checkSla(db, body.id)).toBe(true);
    expect(devOutbox.filter((m) => m.tag === 'lead_sla').map((m) => m.to)).toEqual(['equipe@wisal.ma']);
    devOutbox.length = 0;
    expect(await sendDailyDigest(db, new Date(Date.now() + 24 * 3600_000))).toBe(1);
  });

  it('journal des envois : échec du fournisseur enregistré, sans bloquer les autres destinataires', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await admin.a.put('/api/admin/team-notifications/settings/new_lead').set('X-CSRF-Token', admin.csrf).send({ enabled: true, recipients: ['ok@wisal.ma', 'ko@wisal.ma'] }).expect(200);
    const dr = await registeredAgent();
    setMailTransport(async (mail) => {
      if (mail.to === 'ko@wisal.ma') throw new Error('Boîte inexistante');
      return { id: `prov-${mail.to}` };
    });
    await dr.post('/api/leads', leadBody()).expect(201);
    const rows = await db.select().from(emailDeliveries);
    const ok = rows.find((r) => r.recipients[0] === 'ok@wisal.ma');
    const ko = rows.find((r) => r.recipients[0] === 'ko@wisal.ma');
    expect(ok).toMatchObject({ status: 'sent', providerId: 'prov-ok@wisal.ma', attempts: 1 });
    expect(ko).toMatchObject({ status: 'failed', attempts: 1, lastError: expect.stringContaining('Boîte inexistante') });

    const failed = await admin.get('/api/admin/team-notifications/deliveries?status=failed');
    expect(failed.body.total).toBe(1);
    expect(failed.body.items[0].recipients).toEqual(['ko@wisal.ma']);
  });

  it('email de test : refusé sans destinataire, envoyé et audité sinon, limité', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const none = await admin.post('/api/admin/team-notifications/settings/daily_summary/test');
    expect(none.body.code).toBe('NO_RECIPIENTS');
    await admin.a.put('/api/admin/team-notifications/settings/daily_summary').set('X-CSRF-Token', admin.csrf).send({ enabled: true, recipients: ['direction@wisal.ma'] }).expect(200);
    const sent = await admin.post('/api/admin/team-notifications/settings/daily_summary/test');
    expect(sent.status).toBe(202);
    expect(sent.body.deliveries[0]).toMatchObject({ status: 'sent', recipients: ['direction@wisal.ma'] });
    expect(devOutbox.some((m) => m.to === 'direction@wisal.ma' && m.tag === 'team_test')).toBe(true);
    const [row] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'team_test'));
    expect(row?.isTest).toBe(true);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'notifications.test_sent')))).toHaveLength(1);
    await admin.post('/api/admin/team-notifications/settings/daily_summary/test');
    const limited = await admin.post('/api/admin/team-notifications/settings/daily_summary/test');
    expect(limited.status).toBe(429);
  });

  it('droits : réglages réservés au droit « notifications », centre visible par l’équipe, refusé aux clients', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const manager = await staffAgent('leila@wisal.ma', 'notifications_manager');
    const dr = await registeredAgent({ email: 'client@example.ma' });

    expect((await sales.get('/api/admin/team-notifications/settings')).status).toBe(403);
    expect((await sales.a.put('/api/admin/team-notifications/settings/new_lead').set('X-CSRF-Token', sales.csrf).send({ enabled: true, recipients: [] })).status).toBe(403);
    expect((await sales.get('/api/admin/team-notifications/deliveries')).status).toBe(403);
    expect((await sales.get('/api/admin/team-notifications/feed')).status).toBe(200);

    expect((await manager.get('/api/admin/team-notifications/settings')).status).toBe(200);
    expect((await manager.get('/api/admin/team-notifications/deliveries')).status).toBe(200);
    expect((await manager.get('/api/admin/settings')).status).toBe(403); // pas les autres réglages

    expect((await dr.get('/api/admin/team-notifications/feed')).status).toBe(403);
    expect((await dr.get('/api/admin/team-notifications/settings')).status).toBe(403);
  });

  it('lecture : chaque membre a son propre état de lecture', async () => {
    const a = await staffAgent('sara@wisal.ma', 'super_admin');
    const b = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    await dr.post('/api/leads', leadBody()).expect(201);
    const feed = await a.get('/api/admin/team-notifications/feed');
    await a.post('/api/admin/team-notifications/feed/read', { ids: [feed.body.items[0].id] }).expect(204);
    expect((await a.get('/api/admin/team-notifications/feed')).body.unread).toBe(0);
    expect((await b.get('/api/admin/team-notifications/feed')).body.unread).toBe(1);
  });
});

// ------------------------------------------------------------------ À la une

let n = 0;
async function makeListing(ownerId: string, over: Partial<typeof listings.$inferInsert> = {}) {
  n += 1;
  const [l] = await db
    .insert(listings)
    .values({
      rubric: 'immo',
      transaction: 'rent',
      category: 'medical_floor',
      status: 'published',
      title: `Local ${n}`,
      slug: `local-${n}-${Date.now()}`,
      description: 'Local pour cabinet dentaire, test.',
      city: 'Casablanca',
      price: 10000 + n * 1000,
      priceUnit: 'month',
      ownerId,
      publishedAt: new Date(Date.now() - n * 1000),
      expiresAt: new Date(Date.now() + 30 * 24 * 3600_000),
      ...over,
    })
    .returning();
  return l!;
}

async function owner() {
  const ag = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: `p${Date.now()}@example.ma` });
  const [u] = await db.select().from(users).where(eq(users.email, ag.user.email as string));
  return u!;
}

describe('à la une', () => {
  it('encart séparé qui respecte les filtres ; tri organique honnête ; compté dans le total, jamais répété dans les résultats', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const o = await owner();
    const cheapCasa = await makeListing(o.id, { price: 5000 });
    const expensiveCasa = await makeListing(o.id, { price: 50000 });
    const rabat = await makeListing(o.id, { city: 'Rabat', price: 9000 });
    for (let i = 0; i < 4; i++) await makeListing(o.id, { price: 20000 + i });
    const end = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    for (const l of [expensiveCasa, rabat]) await sales.post('/api/admin/promotions', { listingId: l.id, kind: 'sponsored', priority: 5, endsAt: end }).expect(201);

    // Filtre ville : la promotion de Rabat n'apparaît pas à Casablanca
    const casa = await sales.get('/api/immo/listings?city=Casablanca&sort=price_asc&perPage=2');
    expect(casa.body.featured.map((f: { id: string }) => f.id)).toEqual([expensiveCasa.id]);
    expect(casa.body.featured[0]).toMatchObject({ featured: true, featuredKind: 'sponsored', promotionId: expect.any(String) });
    // Tri par prix strict, l'annonce à la une n'est pas mêlée aux résultats
    expect(casa.body.items.map((i: { id: string }) => i.id)[0]).toBe(cheapCasa.id);
    expect(casa.body).toMatchObject({ total: 6, featuredTotal: 1 }); // 6 annonces à Casablanca, dont celle de l'encart
    expect(casa.body.pages).toBe(3);
    const all = [];
    for (let p = 1; p <= 3; p++) all.push(...(await sales.get(`/api/immo/listings?city=Casablanca&sort=price_asc&perPage=2&page=${p}`)).body.items);
    const prices = all.map((i: { price: number }) => i.price);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(all.map((i: { id: string }) => i.id)).not.toContain(expensiveCasa.id);
    // Encart seulement en page 1
    expect((await sales.get('/api/immo/listings?city=Casablanca&page=2&perPage=2')).body.featured).toEqual([]);
    // Filtre budget : l'annonce à la une trop chère disparaît de l'encart
    expect((await sales.get('/api/immo/listings?city=Casablanca&maxPrice=30000')).body.featured).toEqual([]);
  });

  it('au plus N annonces (réglage) et rotation pondérée par la priorité', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const o = await owner();
    const end = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const heavy = await makeListing(o.id);
    await sales.post('/api/admin/promotions', { listingId: heavy.id, kind: 'sponsored', priority: 10, endsAt: end }).expect(201);
    for (let i = 0; i < 5; i++) {
      const l = await makeListing(o.id);
      await sales.post('/api/admin/promotions', { listingId: l.id, kind: 'editorial', priority: 1, endsAt: end }).expect(201);
    }
    const res = await sales.get('/api/immo/listings?seed=abc');
    expect(res.body.featured).toHaveLength(3);
    await setSetting(db, 'promotions.maxFeatured', 1, sales.id);
    expect((await sales.get('/api/immo/listings?seed=abc')).body.featured).toHaveLength(1);
    await setSetting(db, 'promotions.maxFeatured', 0, sales.id);
    expect((await sales.get('/api/immo/listings')).body.featured).toEqual([]);

    // Équité statistique (fonction de tirage) : poids 10 contre 1 sur 6 candidats, 1 place
    const items = [{ id: 'lourd', priority: 10 }, ...Array.from({ length: 5 }, (_, i) => ({ id: `leger-${i}`, priority: 1 }))];
    const wins: Record<string, number> = {};
    for (let s = 0; s < 3000; s++) {
      const [w] = weightedPick(items, 1, `graine-${s}`);
      wins[w!.id] = (wins[w!.id] ?? 0) + 1;
    }
    // Probabilité attendue : 10 / 15 ≈ 0,667 pour le lourd, 1/15 ≈ 0,067 pour chaque léger
    expect(wins.lourd! / 3000).toBeGreaterThan(0.6);
    expect(wins.lourd! / 3000).toBeLessThan(0.73);
    for (let i = 0; i < 5; i++) expect(wins[`leger-${i}`]! / 3000).toBeGreaterThan(0.04);
    // Même graine : même encart (pagination cohérente) ; graines différentes : rotation
    expect(weightedPick(items, 3, 'x').map((i) => i.id)).toEqual(weightedPick(items, 3, 'x').map((i) => i.id));
  });

  it('fin automatique : promotion échue ou annonce plus en ligne ; jamais affichée entre-temps', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const o = await owner();
    const a = await makeListing(o.id);
    const b = await makeListing(o.id);
    const end = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const pa = await sales.post('/api/admin/promotions', { listingId: a.id, kind: 'editorial', endsAt: end });
    await sales.post('/api/admin/promotions', { listingId: b.id, kind: 'sponsored', endsAt: end }).expect(201);
    await db.update(listingPromotions).set({ startsAt: new Date(Date.now() - 3 * 3600_000), endsAt: new Date(Date.now() - 1000) }).where(eq(listingPromotions.id, pa.body.id));
    await db.update(listings).set({ status: 'archived' }).where(eq(listings.id, b.id));
    expect((await sales.get('/api/immo/listings')).body.featured).toEqual([]); // filtre immédiat
    expect(await endStalePromotions(db)).toEqual({ expired: 1, unavailable: 1 });
    const rows = await db.select().from(listingPromotions);
    expect(rows.map((r) => r.endedReason).sort()).toEqual(['annonce_indisponible', 'expiree']);
    // Création refusée pour une annonce non publiée
    const refused = await sales.post('/api/admin/promotions', { listingId: b.id, kind: 'editorial', endsAt: end });
    expect(refused.body.code).toBe('NOT_ELIGIBLE');
  });

  it('administration : pause, reprise, modification, statistiques, suppression, audit, droits', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const editor = await staffAgent('ines@wisal.ma', 'editor');
    const o = await owner();
    const l = await makeListing(o.id);
    const end = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const p = (await sales.post('/api/admin/promotions', { listingId: l.id, kind: 'sponsored', priority: 3, endsAt: end })).body;

    await sales.a.patch(`/api/admin/promotions/${p.id}`).set('X-CSRF-Token', sales.csrf).send({ status: 'paused' }).expect(200);
    expect((await sales.get('/api/immo/listings')).body.featured).toEqual([]);
    await sales.a.patch(`/api/admin/promotions/${p.id}`).set('X-CSRF-Token', sales.csrf).send({ status: 'active', priority: 8, kind: 'editorial' }).expect(200);
    const shown = (await sales.get('/api/immo/listings')).body.featured;
    expect(shown[0]).toMatchObject({ id: l.id, featuredKind: 'editorial' });

    // Mesure : sendBeacon text/plain, sans jeton CSRF
    const anon = await agent();
    const beacon = await anon.a
      .post('/api/promotions/events')
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify({ events: [{ promotionId: p.id, type: 'impression' }, { promotionId: p.id, type: 'impression' }, { promotionId: p.id, type: 'click' }] }))
      .expect(204);
    // Réponse lisible par une requête « no-cors » du site (sinon erreur ERR_BLOCKED_BY_RESPONSE en console)
    expect(beacon.headers['cross-origin-resource-policy']).toBe('cross-origin');
    await anon.a.post('/api/promotions/events').set('Content-Type', 'text/plain').send('pas du json').expect(400);
    const [exp] = await db.select().from(promotionExposures);
    expect(exp).toMatchObject({ impressions: 2, clicks: 1 });
    const stats = await sales.get(`/api/admin/promotions/${p.id}/stats`);
    expect(stats.body).toMatchObject({ impressions: 2, clicks: 1 });
    const list = await sales.get('/api/admin/promotions?live=true');
    expect(list.body.items[0]).toMatchObject({ id: p.id, live: true, eligible: true, impressions: 2, clicks: 1, listing: { id: l.id } });

    const bad = await sales.a.patch(`/api/admin/promotions/${p.id}`).set('X-CSRF-Token', sales.csrf).send({ endsAt: new Date(Date.now() - 86400_000).toISOString() });
    expect(bad.body.code).toBe('INVALID_DATES');

    expect((await editor.get('/api/admin/promotions')).status).toBe(403);
    const client = await registeredAgent({ email: 'client@example.ma' });
    expect((await client.get('/api/admin/promotions')).status).toBe(403);
    expect((await client.post('/api/admin/promotions', { listingId: l.id, kind: 'sponsored', endsAt: end })).status).toBe(403);

    await sales.a.delete(`/api/admin/promotions/${p.id}`).set('X-CSRF-Token', sales.csrf).expect(204);
    const actions = (await db.select().from(auditLogs)).map((a) => a.action).filter((a) => a.startsWith('promotion.'));
    expect(actions).toEqual(expect.arrayContaining(['promotion.created', 'promotion.updated', 'promotion.deleted']));
  });

  it('migration : une ancienne mise en avant (featured_until) continue de s’afficher', async () => {
    const o = await owner();
    const l = await makeListing(o.id, { featuredUntil: new Date(Date.now() + 86400_000) });
    // Même requête que la migration 0015
    const { sql } = await import('drizzle-orm');
    await db.execute(sql`INSERT INTO listing_promotions (listing_id, kind, priority, starts_at, ends_at, status, note)
      SELECT id, 'editorial', 5, now(), featured_until, 'active', 'Reprise' FROM listings WHERE featured_until IS NOT NULL AND featured_until > now()`);
    const anon = await agent();
    expect((await anon.get('/api/immo/listings')).body.featured.map((f: { id: string }) => f.id)).toEqual([l.id]);
  });
});
