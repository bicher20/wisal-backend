import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, automationSends, leadEvents, leadRoutingRules, leads, leadStages, listings, notifications, projectRequests, staffNotifications, users } from '../src/db/schema.js';
import { runRule } from '../src/modules/automations/automations.service.js';
import { createLead, checkSla } from '../src/modules/leads/leads.service.js';
import { adminListQuery } from '../src/modules/leads/leads.schema.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { requestAccess } from '../src/modules/transfer/transfer.service.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { devOutbox, setMailTransport } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, partnerShare, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Demandes et CRM : attribution, doublons, création en une fois, étapes, retards (lot B5, étape 2). */
beforeEach(resetDb);
afterEach(async () => {
  setMailTransport();
  await db.update(leadStages).set({ active: true }).where(eq(leadStages.isSystem, true));
});

const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const input = (over: Record<string, unknown> = {}) => ({ rubric: 'finance' as const, type: 'demande_financement', city: 'Casablanca', message: `Demande ${Math.random()}`, data: {}, source: {}, partnerConsent: false, ...over });
const put = (ag: Awaited<ReturnType<typeof registeredAgent>>, url: string, body: object) => ag.a.put(url).set('X-CSRF-Token', ag.csrf).send(body);

describe('attribution automatique (A06-2)', () => {
  it('une personne désactivée ne reçoit plus rien ; ses demandes ouvertes sont libérées ; personne de valable : non attribuée', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const a = await staffAgent('a@wisal.ma', 'sales');
    const b = await staffAgent('b@wisal.ma', 'sales');
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma'], admin.id);
    await a.post('/api/admin/crm/config/routing-rules', { rubric: 'finance', assigneeIds: [a.id, b.id] }).expect(201);
    await registeredAgent();
    const dr = await userId('dr.amal@example.ma');
    const first = await createLead(db, dr, input());
    expect(first.assigneeId).toBe(a.id);
    const closed = await createLead(db, dr, input());
    await db.update(leads).set({ assigneeId: a.id, closedAt: new Date() }).where(eq(leads.id, closed.id));

    await admin.post(`/api/admin/users/${a.id}/status`, { status: 'disabled' }).expect(204);
    // Demande ouverte : sans responsable, avec une trace ; demande close : historique intact
    const rows = Object.fromEntries((await db.select().from(leads)).map((l) => [l.id, l.assigneeId]));
    expect(rows).toEqual({ [first.id]: null, [closed.id]: a.id });
    expect((await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, first.id), eq(leadEvents.type, 'assigned')))).at(-1)!.meta).toMatchObject({ from: a.id, to: null, reason: 'account_disabled' });
    await flushOutbox();

    devOutbox.length = 0;
    for (let i = 0; i < 3; i++) expect((await createLead(db, dr, input())).assigneeId).toBe(b.id);
    expect(devOutbox.filter((m) => m.to === 'a@wisal.ma')).toEqual([]);
    expect((await admin.post(`/api/admin/crm/leads/${first.id}/assign`, { assigneeId: a.id })).body.code).toBe('INVALID_ASSIGNEE');

    // Toujours active, mais plus commerciale
    await put(admin, `/api/admin/staff/${b.id}/access`, { relations: ['editor'], roleIds: [] }).expect(204);
    expect((await createLead(db, dr, input())).assigneeId).toBeNull();
  });

  it('règle de la ville sans personne valable : la règle générale prend le relais ; un rôle personnalisé commercial compte', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const a = await staffAgent('a@wisal.ma', 'sales');
    const c = await staffAgent('c@wisal.ma', 'staff');
    const role = await admin.post('/api/admin/roles', { key: 'commercial-casa', name: 'Commercial Casablanca', relations: ['sales'] });
    await put(admin, `/api/admin/staff/${c.id}/access`, { relations: ['staff'], roleIds: [role.body.id] }).expect(204);
    await db.insert(leadRoutingRules).values([
      { rubric: 'finance', city: 'Casablanca', assigneeIds: [a.id], priority: 10 },
      { rubric: 'finance', city: null, assigneeIds: [c.id], priority: 100 },
    ]);
    await registeredAgent();
    const dr = await userId('dr.amal@example.ma');
    expect((await createLead(db, dr, input())).assigneeId).toBe(a.id);
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, a.id));
    expect((await createLead(db, dr, input())).assigneeId).toBe(c.id);
  });
});

describe('doublons (A06-6)', () => {
  const body = { rubric: 'finance', type: 'demande_financement', city: 'Rabat', message: 'Financer un fauteuil.', data: { montant: 100_000 }, partnerConsent: false };

  it('deux envois simultanés identiques : une demande, un événement, un seul accusé ; contenu différent : deux demandes', async () => {
    const dr = await registeredAgent();
    devOutbox.length = 0;
    const [x, y] = await Promise.all([1, 2].map(() => dr.post('/api/leads', { ...body, partnerConsent: true })));
    expect([x!.status, y!.status]).toEqual([201, 201]);
    expect(x!.body).toEqual(y!.body);
    const [lead, ...others] = await db.select().from(leads);
    expect(others).toHaveLength(0);
    // Accord donné dans les deux envois : gardé (choix différents : projets-suites.test.ts, R5)
    expect(lead!.partnerConsentAt).toBeInstanceOf(Date);
    const repeats = (await db.select().from(leadEvents)).filter((e) => (e.meta as { kind?: string } | null)?.kind === 'repeated_request');
    expect(repeats).toHaveLength(1);
    expect(devOutbox.filter((m) => m.tag === 'lead_ack')).toHaveLength(1);

    await dr.post('/api/leads', { ...body, data: { montant: 200_000 } }).expect(201);
    await dr.post('/api/leads', { ...body, message: 'Autre projet.' }).expect(201);
    expect(await db.select().from(leads)).toHaveLength(3);
  });

  it('même annonce, nouveau message : rattaché, et le responsable le lit ; délai passé, demande close ou autre personne : nouvelle demande', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await db.insert(leadRoutingRules).values({ rubric: 'immo', city: null, assigneeIds: [sales.id] });
    await registeredAgent();
    await registeredAgent({ email: 'dr.nora@example.ma' });
    const dr = await userId('dr.amal@example.ma');
    const contact = (message: string) => input({ rubric: 'immo', type: 'contact_annonce', subjectType: 'listing', subjectId: 'annonce-1', message });
    const first = await createLead(db, dr, contact('Toujours disponible ?'));
    const again = await createLead(db, dr, contact('Je peux visiter samedi.'));
    expect(again.id).toBe(first.id);
    const events = await db.select().from(leadEvents).where(eq(leadEvents.leadId, first.id));
    expect(events.at(-1)).toMatchObject({ type: 'note', body: 'Je peux visiter samedi.', actorId: dr });
    expect((await db.select().from(notifications).where(and(eq(notifications.userId, sales.id), eq(notifications.type, 'lead.repeated')))).length).toBe(1);

    expect((await createLead(db, await userId('dr.nora@example.ma'), contact('Toujours disponible ?'))).id).not.toBe(first.id);
    await db.update(leads).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(leads.id, first.id));
    const second = await createLead(db, dr, contact('Et maintenant ?'));
    expect(second.id).not.toBe(first.id);
    await db.update(leads).set({ closedAt: new Date() }).where(eq(leads.id, second.id));
    expect((await createLead(db, dr, contact('Je reviens vers vous.'))).id).not.toBe(second.id);
  });

  it('visiteur : seules les mêmes coordonnées rejoignent la demande ; réglage à 0 : plus de regroupement', async () => {
    await registeredAgent();
    const dr = await userId('dr.amal@example.ma');
    const same = input({ rubric: 'immo', type: 'contact_annonce', subjectType: 'listing', subjectId: 'annonce-1', message: 'Bonjour' });
    const own = await createLead(db, dr, same);
    // Visiteur qui saisit l'adresse d'un compte : jamais mêlé à la demande de son titulaire
    const guest = await createLead(db, { name: 'Amal B', email: 'dr.amal@example.ma', phone: '+212611111111' }, same);
    expect(guest.id).not.toBe(own.id);
    expect((await createLead(db, { name: 'Amal B', email: 'dr.amal@example.ma', phone: '+212611111111' }, same)).id).toBe(guest.id);
    expect((await createLead(db, { name: 'Autre', email: 'dr.amal@example.ma', phone: '+212622222222' }, same)).id).not.toBe(guest.id);
    await setSetting(db, 'leads.duplicateWindowHours', 0, dr);
    expect((await createLead(db, dr, same)).id).not.toBe(own.id);
  });
});

describe('demande et dossier créés ensemble (A06-9)', () => {
  const project = { rubric: 'design', city: 'Casablanca', message: 'Deux fauteuils.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, partnerConsent: false };

  it('projet impossible à enregistrer : ni demande, ni e-mail', async () => {
    const dr = await registeredAgent();
    devOutbox.length = 0;
    await db.execute(sql`alter table project_requests add constraint essai_echec check (city <> 'Casablanca') not valid`);
    try {
      expect((await dr.post('/api/projects', project)).status).toBe(500);
    } finally {
      await db.execute(sql`alter table project_requests drop constraint essai_echec`);
    }
    expect(await db.select().from(leads)).toHaveLength(0);
    expect(devOutbox).toHaveLength(0);
  });

  it('double envoi d’un projet : un seul projet ; après annulation, un nouveau', async () => {
    const dr = await registeredAgent();
    const [x, y] = await Promise.all([dr.post('/api/projects', project), dr.post('/api/projects', project)]);
    expect([x.status, y.status]).toEqual([201, 201]);
    expect(x.body).toEqual(y.body);
    expect(await db.select().from(projectRequests)).toHaveLength(1);
    expect((await db.select().from(leads))[0]!.subjectId).toBe(x.body.id);
    await dr.post(`/api/projects/mine/${x.body.id}/cancel`).expect(204);
    const again = await dr.post('/api/projects', project);
    expect(again.body.id).not.toBe(x.body.id);
  });

  it('deux demandes d’accès simultanées à un dossier de cession : 201 et 409, une seule demande', async () => {
    await registeredAgent();
    const [l] = await db.insert(listings).values({ rubric: 'transfer', transaction: 'full_sale', category: 'general', status: 'published', title: 'Cabinet à céder', slug: 'cabinet-a-ceder', description: 'd', city: 'Rabat', ownerId: await userId('dr.amal@example.ma'), publishedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }).returning();
    const buyer = await registeredAgent({ email: 'repreneur@example.ma', accountType: 'buyer', organizationName: undefined });
    const message = 'Je cherche à reprendre un cabinet à Rabat.';
    const buyerId = await userId('repreneur@example.ma');
    const res = await during(
      (tx) => requestAccess(tx as typeof db, { listingId: l!.id, buyerId, message, ndaVersion: NDA_VERSION }),
      () => buyer.post(`/api/transfer/listings/${l!.id}/access`, { message, acceptNda: true, ndaVersion: NDA_VERSION }).then((r) => r),
    );
    expect([res.status, res.body.code]).toEqual([409, 'ALREADY_REQUESTED']);
    expect(await db.select().from(leads)).toHaveLength(1);
    expect(await db.select().from(accessRequests)).toHaveLength(1);
  });
});

describe('étapes du CRM', () => {
  const stage = (over: Record<string, unknown>) => ({ key: 'new', label: 'Nouveau', position: 10, kind: 'open', countsAsContact: false, active: true, ...over });

  it('une étape système ou occupée ne se désactive pas ; une demande peut toujours être créée (A10-1)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const save = (over: Record<string, unknown>) => sales.post('/api/admin/crm/config/stages', stage(over));
    expect(await save({ active: false }).then((r) => [r.status, r.body.code])).toEqual([409, 'STAGE_REQUIRED']);
    await save({ label: 'Nouvelle demande' }).expect(200);
    const { body } = await dr.post('/api/leads', input()).expect(201);

    const custom = { key: 'visite', label: 'Visite prévue', position: 25 };
    await save(custom).expect(200);
    await sales.post(`/api/admin/crm/leads/${body.id}/stage`, { stage: 'visite' }).expect(200);
    expect((await save({ ...custom, active: false })).body.code).toBe('STAGE_IN_USE');
    await sales.post(`/api/admin/crm/leads/${body.id}/stage`, { stage: 'contacted' }).expect(200);
    await save({ ...custom, active: false }).expect(200);

    // Base où « Nouveau » a déjà été désactivée avant cette règle
    await db.update(leadStages).set({ active: false }).where(eq(leadStages.key, 'new'));
    await dr.post('/api/leads', input()).expect(201);
  });

  it('« Transmis au partenaire » exige le consentement (A01-14)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const no = (await dr.post('/api/leads', input())).body.id;
    const yes = (await dr.post('/api/leads', input(await partnerShare()))).body.id;
    const move = (id: string) => sales.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'transferred' });
    expect(await move(no).then((r) => [r.status, r.body.code])).toEqual([400, 'NO_PARTNER_CONSENT']);
    expect((await sales.get(`/api/admin/crm/leads/${no}`)).body.stage).toBe('new');
    await move(yes).expect(200);
  });

  it('changement parti d’un écran périmé : 409 ; sans l’étape vue, comme avant (A10-9)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/leads', input())).body;
    const move = (body: object) => sales.post(`/api/admin/crm/leads/${id}/stage`, body);
    await move({ stage: 'won', seenStage: 'new' }).expect(200);
    expect(await move({ stage: 'contacted', seenStage: 'new' }).then((r) => [r.status, r.body.code])).toEqual([409, 'STAGE_CHANGED']);
    await move({ stage: 'contacted' }).expect(200);
  });

  it('filtre « en retard » : false et absent ne filtrent pas (A06-12)', async () => {
    expect(['true', 'false', undefined].map((overdue) => adminListQuery.parse({ overdue }).overdue)).toEqual([true, false, undefined]);
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const u = await registeredAgent();
    await u.post('/api/chat', { subject: 'Bonjour', body: 'Une question.' }).expect(201);
    await sales.post(`/api/admin/chat/${(await sales.get('/api/admin/chat')).body.items[0].c.id}/messages`, { body: 'Bonjour, nous regardons.' }).expect(201);
    // Conversation lue et attribuée : visible avec les filtres à false, absente avec true
    expect((await sales.get('/api/admin/chat?unread=false&unassigned=false')).body.items).toHaveLength(1);
    expect((await sales.get('/api/admin/chat?unread=true')).body.items).toHaveLength(0);
  });
});

describe('retards et relances', () => {
  it('e-mail d’escalade en échec : l’alerte interne existe, en une seule fois (A06-16)', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma'], admin.id);
    await registeredAgent();
    const lead = await createLead(db, await userId('dr.amal@example.ma'), input());
    await db.update(leads).set({ slaDueAt: new Date(Date.now() - 1000) });
    const alerts = () => db.select().from(staffNotifications).where(eq(staffNotifications.category, 'overdue_callback'));

    // Alerte impossible à écrire : la demande n'est pas marquée « escaladée », la tâche la reprendra
    await db.execute(sql`alter table staff_notifications add constraint essai_echec check (category <> 'overdue_callback') not valid`);
    try {
      await expect(checkSla(db, lead.id)).rejects.toThrow();
    } finally {
      await db.execute(sql`alter table staff_notifications drop constraint essai_echec`);
    }
    expect((await db.select().from(leads))[0]!.escalatedAt).toBeNull();

    setMailTransport(async () => Promise.reject(new Error('fournisseur en panne')));
    expect(await checkSla(db, lead.id)).toBe(true);
    expect(await alerts()).toHaveLength(1);
    expect(await checkSla(db, lead.id)).toBe(false);
    expect(await alerts()).toHaveLength(1);
  });

  it('plus de 500 demandes déjà relancées ne cachent pas la suivante (A06-15)', async () => {
    const [stage] = await db.select().from(leadStages).where(eq(leadStages.key, 'new'));
    const at = (h: number) => new Date(Date.now() - h * 3600_000);
    const rows = await db.insert(leads).values(Array.from({ length: 501 }, (_, i) => ({ reference: `T-${i}`, rubric: 'finance' as const, type: 'x', stageId: stage!.id, slaDueAt: at(1), createdAt: at(200 - i / 10), data: {}, source: {}, guestName: 'Dr Test', guestEmail: `t${i}@example.ma`, guestPhone: '+212600000000' }))).returning({ id: leads.id });
    await db.insert(automationSends).values(rows.slice(0, 500).map((r) => ({ ruleKey: 'lead_unhandled', subjectKey: `lead:${r.id}`, status: 'sent' as const, meta: { leadId: r.id } })));
    expect((await runRule(db, 'lead_unhandled'))!).toMatchObject({ candidates: 1, sent: 1 });

    // Attribution : 250 demandes d'une rubrique sans règle n'empêchent pas d'attribuer la plus récente
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await db.insert(leadRoutingRules).values({ rubric: 'immo', city: null, assigneeIds: [sales.id] });
    const [last] = await db.insert(leads).values({ reference: 'T-immo', rubric: 'immo', type: 'x', stageId: stage!.id, slaDueAt: at(1), createdAt: at(2), data: {}, source: {}, guestName: 'Dr Test', guestEmail: 't@example.ma', guestPhone: '+212600000000' }).returning();
    await runRule(db, 'lead_routing');
    expect((await db.select().from(leads).where(eq(leads.id, last!.id)))[0]!.assigneeId).toBe(sales.id);
  });
});

describe('erreurs du client (A06-13)', () => {
  it('adresse mal encodée : 400 ; jeu de caractères non pris en charge : 415 ; vraie panne : 500', async () => {
    const ag = await agent();
    expect(await ag.get('/api/pros/%E0%A4%A').then((r) => [r.status, r.body.code])).toEqual([400, 'BAD_REQUEST']);
    const latin = await ag.a.post('/api/auth/login').set('X-CSRF-Token', ag.csrf).set('Content-Type', 'application/json; charset=latin9').send('{"a":1}');
    expect([latin.status, latin.body.code]).toEqual([415, 'BAD_REQUEST']);
    // Erreur d'un service tiers portant un code 4xx : reste une panne de notre côté, jamais un « 401 » au client
    const down = vi.spyOn(db, 'select').mockImplementationOnce(() => { throw Object.assign(new Error('service tiers'), { status: 401 }); });
    try {
      expect((await ag.get('/api/pros')).status).toBe(500);
    } finally {
      down.mockRestore();
    }
  });
});
