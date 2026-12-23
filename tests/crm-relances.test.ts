/**
 * Lot L7 (22/12/2026) : relance effective des leads perdus (« Relancer après N jours ») et total de la liste CRM.
 */
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leadEvents, leads, notifications, staffNotifications } from '../src/db/schema.js';
import { recontactLead, runDueRecontacts } from '../src/modules/leads/leads.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

const DAY = 24 * 3600_000;

const leadBody = (over: Record<string, unknown> = {}) => ({
  rubric: 'finance',
  type: 'demande_financement',
  city: 'Casablanca',
  message: 'Je souhaite financer un fauteuil.',
  data: {},
  source: {},
  partnerConsent: true,
  ...over,
});

async function lostLead(reason: string) {
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const dr = await registeredAgent();
  const { body } = await dr.post('/api/leads', leadBody()).expect(201);
  await db.update(leads).set({ assigneeId: sales.id }).where(eq(leads.id, body.id));
  await sales.post(`/api/admin/crm/leads/${body.id}/activities`, { type: 'call', body: 'Appel : budget non disponible.' }).expect(201);
  await sales.post(`/api/admin/crm/leads/${body.id}/stage`, { stage: 'lost', lostReason: reason }).expect(200);
  return { sales, dr, id: body.id as string, reference: body.reference as string };
}

/** Avance l'échéance de relance dans le passé (simule J+N). */
const makeDue = (id: string) => db.update(leads).set({ recontactAt: new Date(Date.now() - 60_000) }).where(eq(leads.id, id));

describe('relance des leads perdus', () => {
  it('programme la relance à J+N pour un motif « Relancer après N jours », visible dans la fiche et la liste', async () => {
    const before = Date.now();
    const { sales, id } = await lostLead('budget'); // motif par défaut : relance après 90 jours
    const [row] = await db.select().from(leads).where(eq(leads.id, id));
    expect(row!.recontactAt).toBeInstanceOf(Date);
    const delta = row!.recontactAt!.getTime() - before;
    expect(delta).toBeGreaterThanOrEqual(90 * DAY);
    expect(delta).toBeLessThan(90 * DAY + 60_000);

    const detail = await sales.get(`/api/admin/crm/leads/${id}`);
    expect(new Date(detail.body.recontactAt).getTime()).toBe(row!.recontactAt!.getTime());
    const list = await sales.get('/api/admin/crm/leads?stage=lost');
    expect(list.body.items[0].recontactAt).toBe(detail.body.recontactAt);
    const stageEvent = detail.body.events.find((e: { type: string }) => e.type === 'stage_changed');
    expect(stageEvent.meta.recontactAt).toBe(detail.body.recontactAt);
  });

  it('aucune relance pour un motif sans délai', async () => {
    const { id } = await lostLead('not_serious');
    const [row] = await db.select().from(leads).where(eq(leads.id, id));
    expect(row!.recontactAt).toBeNull();
    expect(await runDueRecontacts(db, new Date(Date.now() + 800 * DAY))).toBe(0);
  });

  it('à échéance : le lead revient à « Contacté », historique, cloche du commercial, centre de l’équipe et e-mail', async () => {
    const { sales, id, reference } = await lostLead('budget');
    await setSetting(db, 'leads.teamEmails', ['equipe@wisal.ma'], sales.id);
    expect(await runDueRecontacts(db)).toBe(0); // pas encore échu
    await makeDue(id);
    devOutbox.length = 0;

    expect(await runDueRecontacts(db)).toBe(1);

    const detail = await sales.get(`/api/admin/crm/leads/${id}`);
    expect(detail.body).toMatchObject({ stage: 'contacted', stageKind: 'open', closedAt: null, recontactAt: null, lostReasonId: null });
    expect(detail.body.firstContactAt).not.toBeNull();
    const due = detail.body.events.filter((e: { type: string }) => e.type === 'recontact_due');
    expect(due).toHaveLength(1);
    expect(due[0].meta).toMatchObject({ stage: 'contacted', reason: 'Budget insuffisant' });

    const bell = await db.select().from(notifications).where(and(eq(notifications.userId, sales.id), eq(notifications.type, 'lead.recontact')));
    expect(bell).toHaveLength(1);
    expect(bell[0]!.title).toBe(`Relance : ${reference}`);
    expect(bell[0]!.link).toBe(`/crm/leads/${id}`);

    const team = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'overdue_callback'));
    expect(team.map((t) => t.title)).toEqual([`Relance prévue : ${reference}`]);

    const mails = devOutbox.filter((m) => m.subject === `Relance prévue — lead ${reference}`).map((m) => m.to).sort();
    expect(mails).toEqual(['equipe@wisal.ma', 'karim@wisal.ma']);

    // Idempotent : un second passage ne fait rien
    expect(await runDueRecontacts(db)).toBe(0);
    expect(await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, id), eq(leadEvents.type, 'recontact_due')))).toHaveLength(1);
  });

  it('pas de doublon : deux balayages simultanés ne relancent qu’une fois', async () => {
    const { id } = await lostLead('unreachable');
    await makeDue(id);
    const results = await Promise.all([recontactLead(db, id), recontactLead(db, id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, id), eq(leadEvents.type, 'recontact_due')))).toHaveLength(1);
  });

  it('un lead qui change d’étape avant l’échéance n’est pas relancé', async () => {
    const { sales, id } = await lostLead('budget');
    await sales.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'qualified' }).expect(200);
    const [row] = await db.select().from(leads).where(eq(leads.id, id));
    expect(row!.recontactAt).toBeNull();
    expect(await runDueRecontacts(db, new Date(Date.now() + 365 * DAY))).toBe(0);
    expect((await sales.get(`/api/admin/crm/leads/${id}`)).body.stage).toBe('qualified');

    // Perdu de nouveau avec un autre motif : nouvelle échéance (30 jours), l'ancienne n'existe plus
    await sales.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'lost', lostReason: 'unreachable' }).expect(200);
    const [again] = await db.select().from(leads).where(eq(leads.id, id));
    expect(Math.round((again!.recontactAt!.getTime() - Date.now()) / DAY)).toBe(30);
    expect(await runDueRecontacts(db, new Date(Date.now() + 31 * DAY))).toBe(1);
    expect(await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, id), eq(leadEvents.type, 'recontact_due')))).toHaveLength(1);
  });

  it('échéance orpheline (lead sorti de « Perdu » hors CRM) : effacée sans relance', async () => {
    const { sales, id } = await lostLead('budget');
    const qualified = (await sales.get('/api/admin/crm/config/stages')).body.items.find((s: { key: string }) => s.key === 'qualified');
    await db.update(leads).set({ stageId: qualified.id, recontactAt: new Date(Date.now() - 60_000) }).where(eq(leads.id, id));
    expect(await runDueRecontacts(db)).toBe(0);
    const [row] = await db.select().from(leads).where(eq(leads.id, id));
    expect(row!.recontactAt).toBeNull();
  });
});

describe('GET /api/admin/crm/leads : total', () => {
  it('renvoie { items, total } avec les mêmes filtres, pages stables', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const dr = await registeredAgent();
    for (let i = 0; i < 3; i++) await dr.post('/api/leads', leadBody({ message: `Demande ${i}` })).expect(201);
    await dr.post('/api/leads', leadBody({ rubric: 'immo', type: 'contact_annonce' })).expect(201);
    await flushOutbox();

    const all = await sales.get('/api/admin/crm/leads?limit=2');
    expect(all.body.items).toHaveLength(2);
    expect(all.body.total).toBe(4);
    const next = await sales.get('/api/admin/crm/leads?limit=2&offset=2');
    expect(next.body.items).toHaveLength(2);
    expect(next.body.total).toBe(4);
    const ids = [...all.body.items, ...next.body.items].map((l: { id: string }) => l.id);
    expect(new Set(ids).size).toBe(4);
    expect((await sales.get('/api/admin/crm/leads?limit=2&offset=4')).body).toEqual({ items: [], total: 4 });

    const finance = await sales.get('/api/admin/crm/leads?rubric=finance&limit=1');
    expect(finance.body.items).toHaveLength(1);
    expect(finance.body.total).toBe(3);
    expect((await sales.get('/api/admin/crm/leads?stage=lost')).body.total).toBe(0);
  });

  it('le total d’un membre sans rôle « sales » ne compte que ses leads attribués', async () => {
    const sales = await staffAgent('sara@wisal.ma', 'sales');
    const junior = await staffAgent('junior@wisal.ma', 'staff');
    const dr = await registeredAgent();
    const a = await dr.post('/api/leads', leadBody()).expect(201);
    await dr.post('/api/leads', leadBody({ message: 'Autre demande' })).expect(201);
    await sales.post(`/api/admin/crm/leads/${a.body.id}/assign`, { assigneeId: junior.id }).expect(200);
    await flushOutbox();
    const list = await junior.get('/api/admin/crm/leads');
    expect(list.body.items).toHaveLength(1);
    expect(list.body.total).toBe(1);
    expect((await sales.get('/api/admin/crm/leads')).body.total).toBe(2);
  });
});
