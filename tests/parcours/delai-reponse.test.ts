/**
 * Parcours : délai de première réponse d'un lead (promesse « Réponse sous 2 h ouvrées », décision du 22/12/2026).
 * - délai en minutes ouvrées : soir et week-end exclus (essai avec lundi-vendredi 9 h-18 h, Africa/Casablanca) ;
 * - seule la PREMIÈRE réponse compte, et seulement un appel, un e-mail ou un WhatsApp de l'équipe (pas une note, une
 *   transmission à un partenaire ni un changement d'étape) ;
 * - horaires réglables (`leads.responseHours`) : le délai est recalculé ;
 * - statistiques : médiane, 90e centile, part sous l'objectif, par rubrique et par source, échantillon minimal ;
 * - droits : ceux des statistiques et de la liste actuelles.
 *
 * Les horodatages sont posés en base après coup (création du lead, événements) pour tomber sur des heures précises.
 * Les heures locales sont converties par PostgreSQL (même base de fuseaux que le calcul) : le décalage du Maroc dépend
 * de la version des données de fuseaux (UTC+1, ou UTC+0 dans les versions récentes), le test n'en suppose aucun.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { leadEvents, leads, leadStages } from '../../src/db/schema.js';
import { SETTINGS, setSetting } from '../../src/modules/settings/settings.service.js';
import { flushOutbox, partnerShare, registeredAgent, resetDb, staffAgent } from '../helpers.js';

beforeEach(resetDb);

/** Heure locale du Maroc → Date, convertie par PostgreSQL. Lundi 23/11/2026, vendredi 27, samedi 28, lundi 30. */
async function maroc(local: string): Promise<Date> {
  const res = await db.execute(sql`select to_char((${local}::timestamp at time zone 'Africa/Casablanca') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as t`);
  return new Date(String((res.rows[0] as { t: string }).t));
}
const plus = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);

const demandeFinancement = (over: Record<string, unknown> = {}) => ({
  rubric: 'finance',
  type: 'demande_financement',
  city: 'Rabat',
  message: 'Financement d’un fauteuil et d’un capteur.',
  data: { montant: 250000, objet: 'equipement' },
  partnerConsent: true,
  ...over,
});

type Agent = Awaited<ReturnType<typeof staffAgent>>;

/** Lead créé par un praticien via le site, puis daté. */
async function leadCreeLe(praticien: Awaited<ReturnType<typeof registeredAgent>>, createdAt: Date, over: Record<string, unknown> = {}) {
  const res = await praticien.post('/api/leads', demandeFinancement(over));
  expect(res.status).toBe(201);
  await db.update(leads).set({ createdAt }).where(eq(leads.id, res.body.id));
  return res.body.id as string;
}

/** Activité saisie dans le CRM, puis datée. */
async function activite(staff: Agent, leadId: string, type: string, at: Date) {
  const res = await staff.post(`/api/admin/crm/leads/${leadId}/activities`, { type, body: `Activité ${type}` });
  expect(res.status).toBe(201);
  await db.update(leadEvents).set({ createdAt: at }).where(eq(leadEvents.id, res.body.id));
}

describe('parcours : délai de première réponse', () => {
  it('compte les minutes ouvrées : le soir et le week-end ne comptent pas', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const praticien = await registeredAgent();
    // Horaires de bureau : la règle par défaut (7 j/7, 9 h-19 h) n'a ni soir libre ni week-end
    const { days, ...defaut_ } = SETTINGS['leads.responseHours'].default;
    expect(days).toEqual({ '1': [9, 19], '2': [9, 19], '3': [9, 19], '4': [9, 19], '5': [9, 19], '6': [9, 19], '7': [9, 19] });
    await setSetting(db, 'leads.responseHours', { ...defaut_, days: { '1': [9, 18], '2': [9, 18], '3': [9, 18], '4': [9, 18], '5': [9, 18] } }, responsable.id);

    // Lundi 10 h → appel à 11 h 30 : 90 min
    const journee = await leadCreeLe(praticien, await maroc('2026-11-23T10:00'));
    await activite(responsable, journee, 'call', await maroc('2026-11-23T11:30'));
    // Lundi 17 h 30 → e-mail mardi 9 h 45 : 30 + 45 = 75 min (la nuit ne compte pas)
    const soir = await leadCreeLe(praticien, await maroc('2026-11-23T17:30'));
    await activite(responsable, soir, 'email', await maroc('2026-11-24T09:45'));
    // Vendredi 17 h → WhatsApp lundi 10 h : 60 + 60 = 120 min (le week-end ne compte pas), pile dans l'objectif
    const weekend = await leadCreeLe(praticien, await maroc('2026-11-27T17:00'));
    await activite(responsable, weekend, 'whatsapp', await maroc('2026-11-30T10:00'));
    // Samedi 11 h → appel lundi 9 h 30 : 30 min
    const samedi = await leadCreeLe(praticien, await maroc('2026-11-28T11:00'));
    await activite(responsable, samedi, 'call', await maroc('2026-11-30T09:30'));
    // Sans réponse
    const muet = await leadCreeLe(praticien, await maroc('2026-11-30T09:00'));

    const detail = async (id: string) => (await responsable.get(`/api/admin/crm/leads/${id}`)).body;
    expect((await detail(journee)).firstResponseMinutes).toBe(90);
    expect((await detail(soir)).firstResponseMinutes).toBe(75);
    const we = await detail(weekend);
    expect(we.firstResponseMinutes).toBe(120);
    expect(we.firstResponseOnTime).toBe(true);
    expect(new Date(we.firstResponseAt).toISOString()).toBe((await maroc('2026-11-30T10:00')).toISOString());
    expect((await detail(samedi)).firstResponseMinutes).toBe(30);
    const sansReponse = await detail(muet);
    expect(sansReponse.firstResponseAt).toBeNull();
    expect(sansReponse.firstResponseMinutes).toBeNull();
    expect(sansReponse.firstResponseOnTime).toBeNull();

    // Liste : champs additifs, et tri serveur sur le délai (sans réponse en dernier)
    const liste = await responsable.get('/api/admin/crm/leads?sort=first_response_asc');
    expect(liste.status).toBe(200);
    expect(liste.body.items.map((l: { id: string }) => l.id)).toEqual([samedi, soir, journee, weekend, muet]);
    expect(liste.body.items.map((l: { firstResponseMinutes: number | null }) => l.firstResponseMinutes)).toEqual([30, 75, 90, 120, null]);
    const desc = await responsable.get('/api/admin/crm/leads?sort=first_response_desc');
    expect(desc.body.items.map((l: { id: string }) => l.id)).toEqual([weekend, journee, soir, samedi, muet]);
    // Sans tri : ordre historique (création la plus récente d'abord), inchangé
    const defaut = await responsable.get('/api/admin/crm/leads');
    expect(defaut.body.items.map((l: { id: string }) => l.id)).toEqual([muet, samedi, weekend, soir, journee]);
    expect((await responsable.get('/api/admin/crm/leads?sort=nimporte')).status).toBe(400);

    // Horaires réglables : le samedi matin (9 h-13 h) ouvert → samedi 11 h → lundi 9 h 30 = 120 + 30 min
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    const reglage = (await boss.get('/api/admin/settings')).body['leads.responseHours'];
    expect(reglage).toMatchObject({ days: { '1': [9, 18], '5': [9, 18] }, timeZone: 'Africa/Casablanca', targetMinutes: 120 });
    expect(reglage.days['6']).toBeUndefined();
    const put = await boss.a
      .put('/api/admin/settings/leads.responseHours')
      .set('X-CSRF-Token', boss.csrf)
      .send({ value: { ...reglage, days: { ...reglage.days, '6': [9, 13] } } });
    expect(put.status).toBe(200);
    expect((await detail(samedi)).firstResponseMinutes).toBe(150);
    expect((await detail(journee)).firstResponseMinutes).toBe(90);
    // Fuseau inconnu ou plage inversée : refusés
    expect((await boss.a.put('/api/admin/settings/leads.responseHours').set('X-CSRF-Token', boss.csrf).send({ value: { ...reglage, timeZone: 'Mars/Olympus' } })).status).toBe(400);
    expect((await boss.a.put('/api/admin/settings/leads.responseHours').set('X-CSRF-Token', boss.csrf).send({ value: { ...reglage, days: { '1': [18, 9] } } })).status).toBe(400);
  });

  it('seule la première réponse de l’équipe compte (ni note, ni transmission, ni étape, ni événement sans auteur)', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const praticien = await registeredAgent();
    const cree = await maroc('2026-11-23T09:00');
    const id = await leadCreeLe(praticien, cree, await partnerShare());

    await activite(responsable, id, 'note', plus(cree, 5));
    await activite(responsable, id, 'transferred_to_partner', plus(cree, 10));
    expect((await responsable.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'contacted' })).status).toBe(200);
    await db.update(leadEvents).set({ createdAt: plus(cree, 15) }).where(and(eq(leadEvents.leadId, id), eq(leadEvents.type, 'stage_changed')));
    // E-mail sans auteur (trace système) : pas une réponse de l'équipe
    await db.insert(leadEvents).values({ leadId: id, type: 'email', actorId: null, body: 'Accusé automatique', createdAt: plus(cree, 20) });

    let lead = (await responsable.get(`/api/admin/crm/leads/${id}`)).body;
    expect(lead.firstResponseAt).toBeNull();
    expect(lead.firstResponseMinutes).toBeNull();
    // Le chrono SLA, lui, s'est arrêté (transmission) : les deux notions restent distinctes
    expect(lead.firstContactAt).not.toBeNull();

    // Premier appel à 12 h 20 (200 min), puis un e-mail plus tard : le délai reste celui de l'appel
    await activite(responsable, id, 'call', plus(cree, 200));
    await activite(responsable, id, 'email', plus(cree, 250));
    lead = (await responsable.get(`/api/admin/crm/leads/${id}`)).body;
    expect(lead.firstResponseMinutes).toBe(200);
    expect(lead.firstResponseOnTime).toBe(false);
    expect(new Date(lead.firstResponseAt).toISOString()).toBe(plus(cree, 200).toISOString());
    // Un appel saisi a posteriori, daté AVANT le premier, devient la première réponse
    await activite(responsable, id, 'whatsapp', plus(cree, 100));
    expect((await responsable.get(`/api/admin/crm/leads/${id}`)).body.firstResponseMinutes).toBe(100);
  });

  it('statistiques : médiane, 90e centile, part sous 2 h, par rubrique et par source, échantillon minimal', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const [nouveau] = await db.select().from(leadStages).where(eq(leadStages.key, 'new'));
    const cree = await maroc('2026-11-23T09:00');
    let n = 0;
    const lead = async (rubric: 'finance' | 'immo', source: Record<string, string>, reponseMin: number | null, over: Partial<typeof leads.$inferInsert> = {}) => {
      const [l] = await db
        .insert(leads)
        .values({ reference: `WSL-T-${++n}-${randomUUID().slice(0, 4)}`, rubric, type: 'demande_devis', guestName: 'Client', guestEmail: `client${n}@exemple.ma`, stageId: nouveau!.id, slaDueAt: plus(cree, 60), source, createdAt: cree, ...over })
        .returning();
      if (reponseMin !== null) await db.insert(leadEvents).values({ leadId: l!.id, type: 'call', actorId: responsable.id, body: 'Appel', createdAt: plus(cree, reponseMin) });
      return l!;
    };
    // Finance, campagne « google » : 12 réponses le même lundi
    for (const m of [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 150, 300]) await lead('finance', { utmSource: 'google' }, m);
    // Finance : un lead ouvert sans réponse (objectif dépassé depuis longtemps) et un lead clos sans réponse (exclu)
    await lead('finance', { utmSource: 'google' }, null);
    await lead('finance', { utmSource: 'google' }, null, { closedAt: plus(cree, 30) });
    // Immo, accès direct : 3 réponses, échantillon trop petit
    for (const m of [5, 5, 5]) await lead('immo', {}, m);
    // Hors période : ignoré
    await lead('finance', { utmSource: 'google' }, 1, { createdAt: await maroc('2026-10-05T10:00') });

    const res = await responsable.get(`/api/admin/crm/stats?from=${(await maroc('2026-11-01T00:00')).toISOString()}&to=${(await maroc('2026-11-30T23:59')).toISOString()}`);
    expect(res.status).toBe(200);
    // Champs existants toujours présents (ajout rétrocompatible)
    expect(res.body.total).toBe(17);
    expect(res.body).toHaveProperty('slaRate');
    expect(res.body).toHaveProperty('avgFirstContactMinutes');
    const fr = res.body.firstResponse;
    expect(fr).toMatchObject({
      targetMinutes: 120,
      minSample: 10,
      leads: 17,
      responded: 15,
      missed: 1,
      pending: 0,
      closedWithoutResponse: 1,
      withinTarget: 13,
      rateBase: 16,
      sufficient: true,
      // [5,5,5,10,20,30,40,50,60,70,80,90,100,150,300] : médiane 50, 90e centile 100 + 0,6 × 50 = 130
      medianMinutes: 50,
      p90Minutes: 130,
      withinTargetRate: 81,
    });

    const finance = fr.byRubric.find((r: { rubric: string }) => r.rubric === 'finance');
    // 12 réponses : médiane (60 + 70) / 2 = 65, 90e centile 100 + 0,9 × 50 = 145 ; 10 sous l'objectif sur 13
    expect(finance).toMatchObject({ leads: 14, responded: 12, missed: 1, closedWithoutResponse: 1, medianMinutes: 65, p90Minutes: 145, withinTarget: 10, rateBase: 13, withinTargetRate: 77, sufficient: true });
    const immo = fr.byRubric.find((r: { rubric: string }) => r.rubric === 'immo');
    expect(immo).toMatchObject({ leads: 3, responded: 3, withinTarget: 3, sufficient: false, medianMinutes: null, p90Minutes: null, withinTargetRate: null });

    expect(fr.bySource.find((s: { source: string }) => s.source === 'google')).toMatchObject({ leads: 14, medianMinutes: 65 });
    expect(fr.bySource.find((s: { source: string }) => s.source === 'direct')).toMatchObject({ leads: 3, medianMinutes: null, sufficient: false });

    // Période vide : aucun chiffre
    const vide = await responsable.get(`/api/admin/crm/stats?from=${(await maroc('2026-09-01T00:00')).toISOString()}&to=${(await maroc('2026-09-30T00:00')).toISOString()}`);
    expect(vide.body.firstResponse).toMatchObject({ leads: 0, responded: 0, medianMinutes: null, p90Minutes: null, withinTargetRate: null, byRubric: [], bySource: [] });
  });

  it('droits : statistiques réservées au CRM complet, un commercial ne voit que le délai de ses leads', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const commercial = await staffAgent('commercial@wisal.ma', 'staff');
    const praticien = await registeredAgent();
    const sien = await leadCreeLe(praticien, await maroc('2026-11-23T10:00'));
    const autre = await leadCreeLe(praticien, await maroc('2026-11-23T11:00'), { city: 'Fès' });
    await responsable.post(`/api/admin/crm/leads/${sien}/assign`, { assigneeId: commercial.id }).expect(200);
    await flushOutbox();
    await activite(commercial, sien, 'call', await maroc('2026-11-23T10:45'));
    await activite(responsable, autre, 'call', await maroc('2026-11-23T11:10'));

    const liste = await commercial.get('/api/admin/crm/leads?sort=first_response_asc');
    expect(liste.status).toBe(200);
    expect(liste.body.items.map((l: { id: string; firstResponseMinutes: number }) => [l.id, l.firstResponseMinutes])).toEqual([[sien, 45]]);
    expect((await commercial.get(`/api/admin/crm/leads/${sien}`)).body.firstResponseMinutes).toBe(45);
    expect((await commercial.get(`/api/admin/crm/leads/${autre}`)).status).toBe(403);
    expect((await commercial.get('/api/admin/crm/stats')).status).toBe(403);
    // Réglage des horaires : réservé aux paramètres (super admin)
    expect((await responsable.a.put('/api/admin/settings/leads.responseHours').set('X-CSRF-Token', responsable.csrf).send({ value: {} })).status).toBe(403);

    expect((await responsable.get('/api/admin/crm/stats')).status).toBe(200);
    expect((await praticien.get('/api/admin/crm/stats')).status).toBe(403);
  });
});
