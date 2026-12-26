import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leadEvents, leads, notifications } from '../src/db/schema.js';
import { checkSla } from '../src/modules/leads/leads.service.js';
import { sendDailyDigest } from '../src/modules/leads/leads.jobs.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { addBusinessMinutes, type BusinessHours } from '../src/shared/utils/businessHours.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

const leadBody = (over: Record<string, unknown> = {}) => ({
  rubric: 'finance',
  type: 'demande_financement',
  city: 'Casablanca',
  message: 'Je souhaite financer un fauteuil et un capteur.',
  data: { montant: 350000, objet: 'equipement' },
  source: { utmSource: 'google', utmCampaign: 'finance-lancement', landingPage: '/finance' },
  partnerConsent: true,
  ...over,
});

describe('heures ouvrées (Maroc)', () => {
  const cfg: BusinessHours = { days: { '1': [9, 18], '2': [9, 18], '3': [9, 18], '4': [9, 18], '5': [9, 18], '6': [9, 13] }, holidays: ['2027-01-11'], timeZone: 'UTC' };
  it('reporte au lundi une demande du samedi après-midi', () => {
    // Samedi 9 janvier 2027, 14 h (fuseau UTC pour un test indépendant des changements d'heure)
    const due = addBusinessMinutes(new Date('2027-01-09T14:00:00Z'), 60, cfg);
    // Fermé le samedi après 13 h, dimanche fermé, lundi 11 férié → mardi 12, 9 h + 60 min
    expect(due.toISOString()).toBe('2027-01-12T10:00:00.000Z');
  });
  it('reste le même jour en pleine journée', () => {
    const due = addBusinessMinutes(new Date('2027-01-13T09:00:00Z'), 240, cfg); // mercredi 9 h
    expect(due.toISOString()).toBe('2027-01-13T13:00:00.000Z');
  });
});

describe('création d’un lead', () => {
  it('enregistre la demande, la source, le consentement, l’accusé et l’attribution automatique', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await sales.post('/api/admin/crm/config/routing-rules', { rubric: 'finance', assigneeIds: [sales.id] }).expect(201);
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma'], sales.id);

    const dr = await registeredAgent();
    const res = await dr.post('/api/leads', leadBody());
    expect(res.status).toBe(201);
    expect(res.body.reference).toMatch(/^WSL-\d{4}-[A-Z2-9]{6}$/);

    const [lead] = await db.select().from(leads);
    expect(lead?.assigneeId).toBe(sales.id);
    expect(lead?.partnerConsentAt).toBeInstanceOf(Date);
    expect((lead?.source as { utmSource: string }).utmSource).toBe('google');
    expect(lead!.slaDueAt.getTime()).toBeGreaterThan(Date.now());

    const subjects = devOutbox.map((m) => `${m.to}|${m.subject}`);
    expect(subjects.some((s) => s.startsWith('dr.amal@example.ma|Votre demande'))).toBe(true);
    expect(subjects.some((s) => s.startsWith('equipe@wisal.ma|Nouveau lead Finance'))).toBe(true);
    expect(subjects.some((s) => s.startsWith('karim@wisal.ma|Nouveau lead'))).toBe(true);

    const notifs = await db.select().from(notifications).where(eq(notifications.userId, sales.id));
    expect(notifs[0]?.type).toBe('lead.assigned');

    const mine = await dr.get('/api/leads/mine');
    expect(mine.body.items[0].status).toBe('received');
  });

  it('répartit les leads en tour de rôle', async () => {
    const a = await staffAgent('a@wisal.ma', 'sales');
    const b = await staffAgent('b@wisal.ma', 'sales');
    await a.post('/api/admin/crm/config/routing-rules', { rubric: 'immo', assigneeIds: [a.id, b.id] }).expect(201);
    const dr = await registeredAgent();
    for (let i = 0; i < 4; i++) await dr.post('/api/leads', leadBody({ rubric: 'immo', type: 'contact_annonce', message: `Annonce n° ${i}` })).expect(201);
    const rows = await db.select({ assigneeId: leads.assigneeId }).from(leads);
    expect(rows.filter((r) => r.assigneeId === a.id)).toHaveLength(2);
    expect(rows.filter((r) => r.assigneeId === b.id)).toHaveLength(2);
  });

  it('refuse un lead sans connexion ou avec des données invalides', async () => {
    // Sans connexion : coordonnées obligatoires, et jamais pour un type réservé aux comptes
    const visitor = await agent();
    expect((await visitor.post('/api/leads', leadBody())).status).toBe(400);
    expect((await visitor.post('/api/leads', leadBody({ name: 'Dr Amine', email: 'amine@example.ma', phone: '0661223344' }))).status).toBe(400);
    const dr = await registeredAgent();
    expect((await dr.post('/api/leads', leadBody({ rubric: 'inconnue' }))).status).toBe(400);
    expect((await dr.post('/api/leads', { ...leadBody(), assigneeId: 'x' })).status).toBe(400);
    expect(await db.select().from(leads)).toHaveLength(0);
  });
});

describe('CRM', () => {
  it('un praticien n’a pas accès au CRM', async () => {
    const dr = await registeredAgent();
    await flushOutbox();
    expect((await dr.get('/api/admin/crm/leads')).status).toBe(403);
  });

  it('pipeline : contact, perte avec motif obligatoire, historique complet', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/leads', leadBody());

    const list = await sales.get('/api/admin/crm/leads?stage=new');
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].requester.phone).toBe('+212612345678');

    await sales.post(`/api/admin/crm/leads/${body.id}/activities`, { type: 'call', body: 'Appel : besoin confirmé, rappel jeudi.' }).expect(201);
    const lost = await sales.post(`/api/admin/crm/leads/${body.id}/stage`, { stage: 'lost' });
    expect(lost.body.code).toBe('LOST_REASON_REQUIRED');
    await sales.post(`/api/admin/crm/leads/${body.id}/stage`, { stage: 'lost', lostReason: 'budget', note: 'Reporte à 2028' }).expect(200);

    const detail = await sales.get(`/api/admin/crm/leads/${body.id}`);
    expect(detail.body.stage).toBe('lost');
    expect(detail.body.firstContactAt).not.toBeNull();
    expect(detail.body.closedAt).not.toBeNull();
    expect(detail.body.events.map((e: { type: string }) => e.type)).toEqual(['created', 'call', 'stage_changed']);

    expect((await dr.get('/api/leads/mine')).body.items[0].status).toBe('closed');
  });

  it('transmission à un partenaire impossible sans consentement', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/leads', leadBody({ partnerConsent: false }));
    const res = await sales.post(`/api/admin/crm/leads/${body.id}/activities`, { type: 'transferred_to_partner', body: 'Envoyé à la banque' });
    expect(res.body.code).toBe('NO_PARTNER_CONSENT');
  });

  it('un commercial sans rôle « sales » ne voit que ses leads attribués', async () => {
    const lead1 = await staffAgent('sara@wisal.ma', 'sales');
    const junior = await staffAgent('junior@wisal.ma', 'staff');
    const dr = await registeredAgent();
    const a = await dr.post('/api/leads', leadBody());
    await dr.post('/api/leads', leadBody({ rubric: 'immo', type: 'contact_annonce' }));
    await lead1.post(`/api/admin/crm/leads/${a.body.id}/assign`, { assigneeId: junior.id }).expect(200);
    await flushOutbox();

    const list = await junior.get('/api/admin/crm/leads');
    expect(list.body.items).toHaveLength(1);
    expect((await junior.get(`/api/admin/crm/leads/${a.body.id}`)).status).toBe(200);
    const other = (await lead1.get('/api/admin/crm/leads')).body.items.find((l: { id: string }) => l.id !== a.body.id);
    expect((await junior.get(`/api/admin/crm/leads/${other.id}`)).status).toBe(403);
    expect((await junior.post(`/api/admin/crm/leads/${a.body.id}/assign`, { assigneeId: null })).status).toBe(403);
  });

  it('étapes et motifs personnalisés par l’équipe', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await sales.post('/api/admin/crm/config/stages', { key: 'rdv_pris', label: 'RDV pris', position: 35, countsAsContact: true }).expect(200);
    await sales.post('/api/admin/crm/config/lost-reasons', { key: 'spam', label: 'Spam', excludeFromConversion: true }).expect(200);
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/leads', leadBody());
    await sales.post(`/api/admin/crm/leads/${body.id}/stage`, { stage: 'rdv_pris' }).expect(200);
    // Délai tenu : depuis le 27/12/2026, prouvé par un contact enregistré, pas par l'étape
    await sales.post(`/api/admin/crm/leads/${body.id}/activities`, { type: 'call', body: 'Rappelé.' }).expect(201);
    await sales.post(`/api/admin/crm/leads/${body.id}/stage`, { stage: 'lost', lostReason: 'spam' }).expect(200);

    const stats = await sales.get('/api/admin/crm/stats');
    expect(stats.body.total).toBe(1);
    expect(stats.body.conversionRate).toBeNull(); // le spam est exclu du taux de conversion
    expect(stats.body.slaRate).toBe(100);
    expect(stats.body.bySource[0]).toEqual({ source: 'google', n: 1 });
  });
});

describe('automatisations', () => {
  it('escalade une seule fois un lead non contacté dans le délai', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma'], sales.id);
    const dr = await registeredAgent();
    const { body } = await dr.post('/api/leads', leadBody());
    expect(await checkSla(db, body.id)).toBe(false); // pas encore échu

    await db.update(leads).set({ slaDueAt: new Date(Date.now() - 60_000), assigneeId: sales.id }).where(eq(leads.id, body.id));
    devOutbox.length = 0;
    expect(await checkSla(db, body.id)).toBe(true);
    expect(await checkSla(db, body.id)).toBe(false);
    expect(devOutbox.filter((m) => m.subject.startsWith('Délai dépassé'))).toHaveLength(1);
    const events = await db.select().from(leadEvents).where(eq(leadEvents.type, 'sla_escalated'));
    expect(events).toHaveLength(1);
  });

  it('résumé quotidien envoyé à l’équipe', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma', 'direction@wisal.ma'], sales.id);
    const dr = await registeredAgent();
    await dr.post('/api/leads', leadBody());
    devOutbox.length = 0;
    const tomorrow = new Date(Date.now() + 24 * 3600_000);
    expect(await sendDailyDigest(db, tomorrow)).toBe(2);
    expect(devOutbox[0]?.subject).toMatch(/1 nouveau lead/);
  });
});

describe('notifications', () => {
  it('liste et marque comme lues', async () => {
    const dr = await registeredAgent();
    await dr.post('/api/leads', leadBody());
    const list = await dr.get('/api/notifications');
    expect(list.body.unread).toBe(1);
    await dr.post('/api/notifications/read', { ids: 'all' }).expect(204);
    expect((await dr.get('/api/notifications')).body.unread).toBe(0);
  });
});

describe('réglages', () => {
  it('seul un super admin modifie les réglages, avec validation', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await sales.get('/api/admin/settings')).status).toBe(403);
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const bad = await admin.a.put('/api/admin/settings/credits.welcome').set('X-CSRF-Token', admin.csrf).send({ value: -3 });
    expect(bad.status).toBe(400);
    const ok = await admin.a.put('/api/admin/settings/credits.welcome').set('X-CSRF-Token', admin.csrf).send({ value: 10 });
    expect(ok.body.value).toBe(10);
    const denied = await sales.a.put('/api/admin/settings/credits.welcome').set('X-CSRF-Token', sales.csrf).send({ value: 1 });
    expect(denied.status).toBe(403);
    // Le réglage s'applique immédiatement aux nouvelles inscriptions
    const nouveau = await registeredAgent({ email: 'nouveau@example.ma' });
    expect((await nouveau.get('/api/auth/me')).body.credits).toBe(10);
  });
});

describe('règles d’attribution', () => {
  it('une modification partielle conserve la priorité et la ville', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const rule = await sales.post('/api/admin/crm/config/routing-rules', { rubric: 'immo', city: 'Rabat', assigneeIds: [sales.id], priority: 5 });
    const patched = await sales.a.patch(`/api/admin/crm/config/routing-rules/${rule.body.id}`).set('X-CSRF-Token', sales.csrf).send({ active: false });
    expect(patched.body).toMatchObject({ city: 'Rabat', priority: 5, active: false });
  });
});

describe('espace personnel : détail d’une demande', () => {
  it('liste avec intitulé, détail réservé à l’auteur, pièces ajoutables pour un financement', async () => {
    const dr = await registeredAgent();
    const other = await registeredAgent({ email: 'autre@example.ma' });
    const { body } = await dr.post('/api/leads', leadBody()).expect(201);
    const mine = await dr.get('/api/leads/mine');
    expect(mine.body.items[0].title).toBe('Demande de financement');
    const detail = await dr.get(`/api/leads/mine/${body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ reference: body.reference, rubric: 'finance', status: 'received', canAddDocuments: true, documents: [], data: { montant: 350000 } });
    expect((await other.get(`/api/leads/mine/${body.id}`)).status).toBe(404);
  });
});
