import { and, count, eq, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db, pool } from '../src/db/client.js';
import { adCampaigns, auditLogs, conversations, creditTransactions, emailDeliveries, idempotencyKeys, labOrderMessages, labOrders, labProfiles, leadEvents, listingPromotions, listings, messages, notifications, organizationInvitations, organizations, payments, users } from '../src/db/schema.js';
import { anonymizeAccount } from '../src/modules/account/account.service.js';
import { createLead } from '../src/modules/leads/leads.service.js';
import { purgerClesEnvoi } from '../src/shared/envoi-unique.js';
import { devOutbox, setMailTransport } from '../src/shared/email/mailer.js';
import { app, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Clé d'envoi (Idempotency-Key, controles/M1.md J1) : une réponse perdue puis un second envoi ne refont rien. */
type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const H = 3600_000;
const cle = (n: number | string) => `essai-cle-envoi-${n}`;
const envoyer = (ag: Ag, url: string, corps: object, k?: string, methode: 'post' | 'put' = 'post') => {
  const r = ag.a[methode](url).set('X-CSRF-Token', ag.csrf);
  return (k ? r.set('Idempotency-Key', k) : r).send(corps);
};
const nombre = async (t: PgTable) => (await db.select({ n: count() }).from(t))[0]!.n;
const compte = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!;
const connexions = pool.options.max;
beforeEach(resetDb);
afterEach(() => {
  pool.options.max = connexions;
  setMailTransport();
});

describe('crédits', () => {
  const AJOUT = { amount: 10, channel: 'bank_transfer', note: 'Virement 123' };
  async function decor() {
    const ventes = await staffAgent('karim@wisal.ma', 'sales');
    await registeredAgent();
    const client = await compte('dr.amal@example.ma');
    await db.delete(creditTransactions);
    await db.delete(notifications);
    const solde = async () => Number((await db.select({ n: sql<string>`coalesce(sum(amount), 0)` }).from(creditTransactions).where(eq(creditTransactions.userId, client.id)))[0]!.n);
    const audits = async () => (await db.select().from(auditLogs).where(eq(auditLogs.action, 'credits.adjusted'))).length;
    return { ventes, client, solde, audits, url: `/api/admin/credits/${client.id}` };
  }

  it('dix envois simultanés de la même clé : un seul ajout, une notification, une trace ; ensuite la première réponse', async () => {
    const d = await decor();
    const r = await Promise.all(Array.from({ length: 10 }, () => envoyer(d.ventes, d.url, AJOUT, cle(1))));
    expect(r.filter((x) => x.status === 201).length).toBeGreaterThan(0);
    for (const x of r) expect(x.status === 201 ? x.body : [x.status, x.body.code]).toEqual(x.status === 201 ? { balance: 10 } : [409, 'IDEMPOTENCY_IN_PROGRESS']);
    expect([await d.solde(), await d.audits(), await nombre(notifications)]).toEqual([10, 1, 1]);
    const encore = await envoyer(d.ventes, d.url, AJOUT, cle(1));
    expect([encore.status, encore.body, encore.headers['idempotent-replayed']]).toEqual([201, { balance: 10 }, 'true']);
    // Lisible par le navigateur de l'admin
    const admin = await envoyer(d.ventes, d.url, AJOUT, cle(1)).set('Origin', env.ADMIN_URL);
    expect(admin.headers['access-control-allow-origin']).toBe(env.ADMIN_URL);
    expect(admin.headers['access-control-expose-headers']!.split(',')).toEqual(expect.arrayContaining(['Idempotent-Replayed', 'Retry-After']));
    expect(await d.solde()).toBe(10);
    // Titulaire rendu par l'API : ni nom ni e-mail dans l'adresse de la page de l'admin
    expect((await d.ventes.get(d.url)).body).toMatchObject({ balance: 10, account: { email: 'dr.amal@example.ma', firstName: expect.any(String) } });
  });

  it('dix gestes différents en même temps : dix ajouts, aucune attente entre connexions', async () => {
    const d = await decor();
    const r = await Promise.all(Array.from({ length: 10 }, (_, i) => envoyer(d.ventes, d.url, AJOUT, cle(`geste-${i}`))));
    expect(r.map((x) => x.status)).toEqual(Array(10).fill(201));
    expect(r.map((x) => x.body.balance).sort((a, b) => a - b)).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it('autre contenu ou autre client avec la même clé : 422 ; clé d’un autre membre : la sienne ; clé absente : comme avant ; clé mal formée : 400', async () => {
    const d = await decor();
    await envoyer(d.ventes, d.url, AJOUT, cle(1)).expect(201);
    const autre = await envoyer(d.ventes, d.url, { ...AJOUT, amount: 20 }, cle(1));
    expect([autre.status, autre.body.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    expect(autre.body.message).toBe('Cet envoi a déjà été fait avec un autre contenu. Vérifiez le résultat, puis recommencez.');
    expect((await envoyer(d.ventes, `/api/admin/credits/${d.ventes.id}`, AJOUT, cle(1))).status).toBe(422);
    expect(await d.solde()).toBe(10);
    const nadia = await staffAgent('nadia@wisal.ma', 'sales');
    await envoyer(nadia, d.url, AJOUT, cle(1)).expect(201);
    await envoyer(d.ventes, d.url, AJOUT).expect(201);
    await envoyer(d.ventes, d.url, AJOUT).expect(201);
    expect(await d.solde()).toBe(40);
    for (const k of ['court', 'avec espace au milieu', 'é'.repeat(20), 'a'.repeat(129)]) {
      const r = await envoyer(d.ventes, d.url, AJOUT, encodeURI(k) === k || k.includes(' ') ? k : 'clé%accentuee-longue');
      expect([r.status, r.body.code]).toEqual([400, 'IDEMPOTENCY_KEY_INVALID']);
    }
    expect(await d.solde()).toBe(40);
  });

  it('retrait refusé : la clé reste libre, le même geste réussit quand le solde le permet', async () => {
    const d = await decor();
    const retrait = { amount: -5, channel: 'phone', note: 'Erreur de saisie' };
    expect((await envoyer(d.ventes, d.url, retrait, cle(1))).body.code).toBe('NEGATIVE_BALANCE');
    expect(await nombre(idempotencyKeys)).toBe(0);
    await envoyer(d.ventes, d.url, AJOUT, cle(2)).expect(201);
    expect((await envoyer(d.ventes, d.url, retrait, cle(1)).expect(201)).body).toEqual({ balance: 5 });
  });

  it('arrêt entre l’écriture et la clé : ni l’une ni l’autre ; le nouvel essai refait tout, une fois', async () => {
    const d = await decor();
    await db.execute(sql`alter table idempotency_keys add constraint essai_panne check (status <> 201)`);
    try {
      expect((await envoyer(d.ventes, d.url, AJOUT, cle(1))).status).toBe(500);
      expect([await d.solde(), await d.audits(), await nombre(notifications)]).toEqual([0, 0, 0]);
    } finally {
      await db.execute(sql`alter table idempotency_keys drop constraint essai_panne`);
    }
    await envoyer(d.ventes, d.url, AJOUT, cle(1)).expect(201);
    expect([await d.solde(), await d.audits(), await nombre(notifications)]).toEqual([10, 1, 1]);
  });

  it('24 heures : au-delà la clé ne compte plus, même avant la purge ; compte supprimé : ses clés partent', async () => {
    const d = await decor();
    await envoyer(d.ventes, d.url, AJOUT, cle(1)).expect(201);
    await db.update(idempotencyKeys).set({ createdAt: new Date(Date.now() - 23 * H) });
    expect(await purgerClesEnvoi(db)).toBe(0);
    await envoyer(d.ventes, d.url, AJOUT, cle(1)).expect(201);
    expect(await d.solde()).toBe(10);
    await db.update(idempotencyKeys).set({ createdAt: new Date(Date.now() - 25 * H) });
    await envoyer(d.ventes, d.url, AJOUT, cle(1)).expect(201);
    expect(await d.solde()).toBe(20);
    await db.update(idempotencyKeys).set({ createdAt: new Date(Date.now() - 25 * H) });
    expect(await purgerClesEnvoi(db)).toBe(1);
    await envoyer(d.ventes, d.url, AJOUT, cle(3)).expect(201);
    await db.update(idempotencyKeys).set({ userId: d.client.id });
    await anonymizeAccount(db, d.client, d.client.id);
    expect(await nombre(idempotencyKeys)).toBe(0);
  });
});

/** Une annonce en ligne, une demande, un bon, une conversation, un paiement et une structure à trois rôles. */
async function plateau() {
  const boss = await staffAgent('sara@wisal.ma', 'super_admin');
  await staffAgent('lina@wisal.ma', 'editor');
  const dr = await registeredAgent();
  const moi = await compte('dr.amal@example.ma');
  const [org] = await db.select().from(organizations);
  const [annonce] = await db.insert(listings).values({ rubric: 'immo', transaction: 'rent', category: 'medical_floor', status: 'published', title: 'Plateau', slug: 'plateau', description: 'd', city: 'Rabat', ownerId: moi.id, publishedAt: new Date(), expiresAt: new Date(Date.now() + 240 * H) }).returning();
  const lead = await createLead(db, moi.id, { rubric: 'finance', type: 'demande_financement', message: 'M', data: {}, source: {}, partnerConsent: false });
  const [conv] = await db.insert(conversations).values({ userId: moi.id, subject: 'Question' }).returning();
  const [paye] = await db.insert(payments).values({ reference: 'PAYE1', payableType: 'credit_pack', payableId: crypto.randomUUID(), userId: moi.id, payerEmail: moi.email, amountCents: 1000, status: 'paid', paidAt: new Date(), expiresAt: new Date(Date.now() + H) }).returning();
  const [labo] = await db.insert(organizations).values({ type: 'lab', name: 'Labo' }).returning();
  await db.insert(labProfiles).values({ organizationId: labo!.id, slug: 'labo', published: true } as typeof labProfiles.$inferInsert);
  const [bon] = await db.insert(labOrders).values({ reference: 'LAB-1', labOrganizationId: labo!.id, dentistId: moi.id, patientRef: 'P-12', workType: 'crown' }).returning();
  const [mail] = await db.insert(emailDeliveries).values({ template: 'lead_ack', recipients: [moi.email], subject: 'S', audience: 'user', userId: moi.id, status: 'sent', payload: { subject: 'S', html: '<p>h</p>', text: 't' } }).returning();
  await dr.post(`/api/account/organizations/${org!.id}/members`, { email: 'invitee@example.ma', role: 'member' }).expect(202);
  const [invitation] = await db.select().from(organizationInvitations);
  await db.execute(sql`update otp_codes set consumed_at = now()`);
  return { boss, dr, moi, org: org!, annonce: annonce!, lead, conv: conv!, paye: paye!, bon: bon!, mail: mail!, invitation: invitation!, lina: await compte('lina@wisal.ma') };
}

describe('chaque route', () => {
  it('second envoi : même statut, même réponse, aucun effet de plus ; tout tient sur une seule connexion ; rien de secret gardé', async () => {
    const p = await plateau();
    const mails = (tag: string) => async () => devOutbox.filter((m) => m.tag === tag).length;
    const lignes = (t: PgTable) => () => nombre(t);
    const cas: { ag: Ag; url: string; corps?: object; statut: number; effet: () => Promise<number>; plus?: number; methode?: 'put' }[] = [
      { ag: p.boss, url: `/api/admin/credits/${p.moi.id}`, corps: { amount: 3, channel: 'phone', note: 'Geste' }, statut: 201, effet: lignes(creditTransactions) },
      { ag: p.boss, url: `/api/admin/payments/${p.paye.id}/refund`, corps: { note: 'Remboursé à la banque' }, statut: 200, effet: async () => (await db.select().from(payments).where(eq(payments.status, 'refunded'))).length },
      { ag: p.boss, url: `/api/admin/crm/leads/${p.lead.id}/activities`, corps: { type: 'call', body: 'Rappelé' }, statut: 201, effet: async () => (await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, p.lead.id), eq(leadEvents.type, 'call')))).length },
      { ag: p.boss, url: `/api/admin/chat/${p.conv.id}/messages`, corps: { body: 'Réponse' }, statut: 201, effet: lignes(messages) },
      { ag: p.dr, url: `/api/chat/${p.conv.id}/messages`, corps: { body: 'Merci' }, statut: 201, effet: lignes(messages) },
      { ag: p.dr, url: '/api/chat', corps: { subject: 'Autre sujet', body: 'Bonjour' }, statut: 201, effet: lignes(conversations) },
      { ag: p.dr, url: `/api/lab/orders/${p.bon.id}/messages`, corps: { body: 'Teinte A2' }, statut: 201, effet: lignes(labOrderMessages) },
      { ag: p.boss, url: `/api/admin/emails/deliveries/${p.mail.id}/resend`, statut: 202, effet: mails('lead_ack') },
      { ag: p.boss, url: `/api/admin/staff/${p.lina.id}/invite`, statut: 204, effet: mails('staff_invite') },
      { ag: p.boss, url: `/api/admin/accounts/users/${p.moi.id}/invite`, statut: 204, effet: mails('account_invite') },
      { ag: p.dr, url: `/api/account/organizations/${p.org.id}/members`, corps: { email: 'autre@example.ma', role: 'member' }, statut: 202, effet: mails('organization_invite') },
      { ag: p.dr, url: `/api/account/organizations/${p.org.id}/invitations/${p.invitation.id}/resend`, statut: 202, effet: mails('organization_invite') },
      { ag: p.boss, url: `/api/admin/accounts/organizations/${p.org.id}/invitations/${p.invitation.id}/resend`, statut: 202, effet: mails('organization_invite') },
      { ag: p.boss, url: `/api/admin/accounts/organizations/${p.org.id}/members`, corps: { userId: '', role: 'member' }, statut: 202, effet: mails('organization_invite'), methode: 'put' },
      { ag: p.dr, url: '/api/account/organizations', corps: { type: 'cabinet', name: 'Second cabinet' }, statut: 201, effet: lignes(organizations) },
      { ag: p.boss, url: '/api/admin/accounts/organizations', corps: { type: 'agency', name: 'Agence', ownerId: p.moi.id }, statut: 201, effet: lignes(organizations) },
      { ag: p.boss, url: '/api/admin/ads', corps: { advertiserName: 'Banque', placement: 'home_banner', title: 'Offre', href: 'https://exemple.ma', startsAt: '2026-12-01', endsAt: '2027-12-01' }, statut: 201, effet: lignes(adCampaigns) },
      { ag: p.boss, url: '/api/admin/promotions', corps: { listingId: p.annonce.id, kind: 'editorial', endsAt: new Date(Date.now() + 48 * H).toISOString() }, statut: 201, effet: lignes(listingPromotions) },
    ];
    await registeredAgent({ email: 'membre@example.ma', accountType: 'candidate', organizationName: undefined });
    (cas.find((c) => c.methode === 'put')!.corps as { userId: string }).userId = (await compte('membre@example.ma')).id;
    // Une seule connexion : un service qui sortirait de la transaction s'attendrait lui-même
    pool.options.max = 1;
    (await Promise.all(Array.from({ length: pool.idleCount }, () => pool.connect()))).forEach((c) => c.release(true));
    expect(pool.totalCount).toBe(0);
    for (const [i, c] of cas.entries()) {
      const avant = await c.effet();
      const un = await envoyer(c.ag, c.url, c.corps ?? {}, cle(`route-${i}`), c.methode);
      expect([un.status, un.headers['idempotent-replayed']], `${c.url} ${JSON.stringify(un.body)}`).toEqual([c.statut, undefined]);
      expect(await c.effet(), c.url).toBe(avant + 1);
      const deux = await envoyer(c.ag, c.url, c.corps ?? {}, cle(`route-${i}`), c.methode);
      expect([deux.status, deux.text, deux.headers['idempotent-replayed']], c.url).toEqual([un.status, un.text, 'true']);
      expect(await c.effet(), c.url).toBe(avant + 1);
    }
    const gardees = await db.select().from(idempotencyKeys);
    expect(gardees).toHaveLength(cas.length);
    const codes = devOutbox.flatMap((m) => [...m.text.matchAll(/\b\d{6}\b|(?<=#)[\w.-]{20,}/g)].map((x) => x[0]));
    expect(codes.length).toBeGreaterThan(3);
    for (const g of gardees) for (const c of codes) expect(JSON.stringify(g)).not.toContain(c);
  }, 240_000);

  it('invitation dont l’e-mail ne part pas : erreur rendue, le même geste peut recommencer', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await staffAgent('lina@wisal.ma', 'editor');
    const url = `/api/admin/staff/${(await compte('lina@wisal.ma')).id}/invite`;
    await db.execute(sql`update otp_codes set consumed_at = now()`);
    setMailTransport(() => Promise.reject(new Error('Resend injoignable')));
    expect((await envoyer(boss, url, {}, cle(1))).status).toBe(500);
    setMailTransport();
    await envoyer(boss, url, {}, cle(1)).expect(204);
    expect(devOutbox.filter((m) => m.tag === 'staff_invite')).toHaveLength(1);
  });

  it('message annulé avec sa clé : aucun e-mail n’est parti ni inscrit au journal', async () => {
    const p = await plateau();
    devOutbox.length = 0;
    const avant = await nombre(emailDeliveries);
    await db.execute(sql`alter table idempotency_keys add constraint essai_panne check (status <> 201)`);
    try {
      expect((await envoyer(p.boss, `/api/admin/chat/${p.conv.id}/messages`, { body: 'Réponse' }, cle(1))).status).toBe(500);
    } finally {
      await db.execute(sql`alter table idempotency_keys drop constraint essai_panne`);
    }
    expect([devOutbox.length, await nombre(messages), await nombre(emailDeliveries)]).toEqual([0, 0, avant]);
  });
});

it('CORS : en-tête accepté pour le site et l’admin, réponse rejouée lisible par l’écran ; refusé à une autre origine', async () => {
  const demande = (origine: string) => request(app).options('/api/chat').set('Origin', origine).set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'idempotency-key');
  for (const origine of [env.WEB_URL, env.ADMIN_URL]) {
    const r = await demande(origine);
    expect(r.headers['access-control-allow-origin']).toBe(origine);
    expect(r.headers['access-control-allow-headers']).toContain('Idempotency-Key');
    const csrf = await request(app).get('/api/auth/csrf').set('Origin', origine);
    expect(csrf.headers['access-control-expose-headers']).toContain('Idempotent-Replayed');
    expect(csrf.body.idempotency).toBe(true); // l'écran n'envoie l'en-tête que sur ce signe
  }
  expect((await demande('https://ailleurs.example')).headers['access-control-allow-origin']).toBeUndefined();
});
