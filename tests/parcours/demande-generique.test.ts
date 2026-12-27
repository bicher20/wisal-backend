/**
 * Parcours 5 : demande générique (POST /api/leads), exemple d'une cession de cabinet.
 * Le consentement « partenaires » est horodaté à la création ; sans lui, l'équipe ne peut pas transmettre
 * la demande à un partenaire (règle AGENTS.md : aucune donnée personnelle transmise sans consentement horodaté).
 */
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { leadEvents, leads } from '../../src/db/schema.js';
import { agent, partnerShare, registeredAgent, resetDb, staffAgent } from '../helpers.js';
import { typesEvenements, visiteurSansCompte } from './fixtures.js';

beforeEach(resetDb);

const cession = (over: Record<string, unknown> = {}) => ({
  rubric: 'transfer',
  type: 'cession_cabinet',
  city: 'Marrakech',
  message: 'Je souhaite céder mon cabinet (2 fauteuils, patientèle établie) d’ici l’été.',
  data: { fauteuils: 2, anciennete: 15 },
  source: { utmSource: 'newsletter', landingPage: '/cession' },
  ...over,
});

describe('parcours : demande générique (cession de cabinet)', () => {
  it('visiteur avec accord pour un partenaire : horodaté, puis transmis au partenaire par l’équipe', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const visiteur = await agent();

    const avant = Date.now();
    const envoi = await visiteur.post('/api/leads', { ...cession(await partnerShare()), ...visiteurSansCompte() });
    const apres = Date.now();
    expect(envoi.status).toBe(201);
    expect(envoi.body.reference).toMatch(/^WSL-\d{4}-[A-Z2-9]{6}$/);
    expect(envoi.body.id).toBeNull(); // un visiteur ne reçoit pas l'identifiant interne

    // « Créée » et l'accord sont écrits dans la même opération : chacun a son heure, sinon l'historique peut s'afficher dans le désordre
    const [heures] = await db.select({ lignes: sql<number>`count(*)::int`, distinctes: sql<number>`count(distinct ${leadEvents.createdAt})::int` }).from(leadEvents);
    expect(heures).toEqual({ lignes: 2, distinctes: 2 });

    // L'équipe retrouve la demande dans le CRM par l'email du visiteur
    const liste = await responsable.get('/api/admin/crm/leads?q=houda.berrada');
    expect(liste.body.items).toHaveLength(1);
    const ligne = liste.body.items[0];
    expect(ligne).toMatchObject({ reference: envoi.body.reference, rubric: 'transfer', type: 'cession_cabinet', stage: 'new' });

    // Consentement horodaté au moment de la demande
    const detail = await responsable.get(`/api/admin/crm/leads/${ligne.id}`);
    expect(detail.body.consents).toMatchObject([{ partnerName: 'Partenaire Test', withdrawnAt: null }]);
    const horodatage = new Date(detail.body.consents[0].grantedAt).getTime();
    expect(horodatage).toBeGreaterThanOrEqual(avant - 1000);
    expect(horodatage).toBeLessThanOrEqual(apres + 1000);

    // Transmission au partenaire, puis étape « Transmis au partenaire »
    const transmission = await responsable.post(`/api/admin/crm/leads/${ligne.id}/activities`, { type: 'transferred_to_partner', body: 'Dossier envoyé au cabinet de conseil partenaire.' });
    expect(transmission.status).toBe(201);
    await responsable.post(`/api/admin/crm/leads/${ligne.id}/stage`, { stage: 'transferred' }).expect(200);
    const final = await responsable.get(`/api/admin/crm/leads/${ligne.id}`);
    expect(final.body.stage).toBe('transferred');
    expect(typesEvenements(final.body.events)).toEqual(['created', 'note', 'transferred_to_partner', 'stage_changed']);
  });

  it('sans consentement : pas d’horodatage, transmission refusée, rien d’écrit dans l’historique', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const visiteur = await agent();
    const envoi = await visiteur.post('/api/leads', { ...cession({ partnerConsent: false }), ...visiteurSansCompte() });
    expect(envoi.status).toBe(201);

    const [lead] = await db.select().from(leads).where(eq(leads.reference, envoi.body.reference));
    expect(lead?.partnerConsentAt).toBeNull();

    const refus = await responsable.post(`/api/admin/crm/leads/${lead!.id}/activities`, { type: 'transferred_to_partner', body: 'Envoi au partenaire' });
    expect(refus.status).toBe(400);
    expect(refus.body.code).toBe('NO_PARTNER_CONSENT');
    const detail = await responsable.get(`/api/admin/crm/leads/${lead!.id}`);
    expect(detail.body.partnerConsentAt).toBeNull();
    expect(typesEvenements(detail.body.events)).toEqual(['created']);

    // Les échanges internes restent possibles
    expect((await responsable.post(`/api/admin/crm/leads/${lead!.id}/activities`, { type: 'call', body: 'Rappel du cédant pour recueillir son accord.' })).status).toBe(201);
  });

  it('consentement absent : il vaut « non » par défaut', async () => {
    const praticien = await registeredAgent({ email: 'dr.cedant@example.ma' });
    const envoi = await praticien.post('/api/leads', cession());
    expect(envoi.status).toBe(201);
    const [lead] = await db.select().from(leads).where(eq(leads.id, envoi.body.id));
    expect(lead?.partnerConsentAt).toBeNull();
  });

  it('praticien connecté : la demande suit son statut dans l’espace personnel jusqu’à la transmission', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const praticien = await registeredAgent({ email: 'dr.cedant@example.ma' });
    const envoi = await praticien.post('/api/leads', cession(await partnerShare()));
    expect(envoi.status).toBe(201);

    const mine = await praticien.get('/api/leads/mine');
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.items[0]).toMatchObject({ reference: envoi.body.reference, rubric: 'transfer', status: 'received', title: 'Cession de cabinet' });

    await responsable.post(`/api/admin/crm/leads/${envoi.body.id}/activities`, { type: 'transferred_to_partner', body: 'Envoyé au partenaire' }).expect(201);
    await responsable.post(`/api/admin/crm/leads/${envoi.body.id}/stage`, { stage: 'transferred' }).expect(200);
    expect((await praticien.get('/api/leads/mine')).body.items[0].status).toBe('transferred');
  });

  it('un visiteur ne peut déposer sans compte que les types ouverts aux invités', async () => {
    const visiteur = await agent();
    const financement = await visiteur.post('/api/leads', { rubric: 'finance', type: 'demande_financement', partnerConsent: true, ...visiteurSansCompte() });
    expect(financement.status).toBe(400);
    const sansCoordonnees = await visiteur.post('/api/leads', cession({ partnerConsent: true }));
    expect(sansCoordonnees.status).toBe(400);
    expect(await db.select().from(leads)).toHaveLength(0);
  });
});
