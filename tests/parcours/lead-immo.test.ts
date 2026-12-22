/**
 * Parcours 1 : lead Immobilier, du site public au CRM.
 * Un visiteur trouve une annonce publiée, ouvre la fiche et envoie une demande de contact ; l'équipe retrouve le lead
 * dans le CRM, l'affecte à un commercial, qui fait avancer l'étape et note son appel. L'historique garde tout, dans l'ordre.
 */
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { leadEvents, leads, listings } from '../../src/db/schema.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent } from '../helpers.js';
import { annonceImmoPubliee, nettoyerStockage, typesEvenements, visiteurSansCompte } from './fixtures.js';

beforeEach(resetDb);
afterAll(nettoyerStockage);

describe('parcours : lead Immobilier, du site au CRM', () => {
  it('annonce → demande de contact → CRM → affectation → étape → activité → historique ordonné', async () => {
    const { annonce } = await annonceImmoPubliee();
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales'); // can_manage_leads
    const commercial = await staffAgent('commercial@wisal.ma', 'staff'); // accès admin, sans can_manage_leads

    // 1. Site public : recherche, puis fiche de l'annonce (visiteur sans compte)
    const visiteur = await agent();
    const recherche = await visiteur.get('/api/immo/listings?city=Casablanca');
    expect(recherche.status).toBe(200);
    expect(recherche.body.items.map((i: { id: string }) => i.id)).toContain(annonce.id);
    const fiche = await visiteur.get(`/api/immo/listings/${annonce.slug}`);
    expect(fiche.status).toBe(200);
    expect(fiche.body.id).toBe(annonce.id);
    expect(fiche.body).not.toHaveProperty('addressPrivate');

    // 2. Demande de contact depuis la fiche
    const contact = await visiteur.post(`/api/immo/listings/${annonce.id}/contact`, {
      ...visiteurSansCompte(),
      message: 'Bonjour, je souhaite visiter ce plateau samedi matin.',
      source: { utmSource: 'instagram', landingPage: `/immobilier/${annonce.slug}` },
    });
    expect(contact.status).toBe(201);
    expect(contact.body.reference).toMatch(/^WSL-\d{4}-[A-Z2-9]{6}$/);
    const leadId = contact.body.lead.id as string;
    const [compteurs] = await db.select({ contactsCount: listings.contactsCount }).from(listings).where(eq(listings.id, annonce.id));
    expect(compteurs?.contactsCount).toBe(1);

    // 3. CRM : le lead apparaît pour un membre de l'équipe ayant can_manage_leads
    const liste = await responsable.get('/api/admin/crm/leads');
    expect(liste.status).toBe(200);
    const ligne = liste.body.items.find((l: { reference: string }) => l.reference === contact.body.reference);
    expect(ligne).toMatchObject({ id: leadId, rubric: 'immo', subjectId: annonce.id, stage: 'new', assigneeId: null, requester: null });
    expect(ligne.guest).toEqual({ name: 'Houda Berrada', email: 'houda.berrada@example.ma', phone: '+212661457890' });
    // Avant affectation, le commercial ne le voit pas
    expect((await commercial.get('/api/admin/crm/leads')).body.items).toHaveLength(0);
    expect((await commercial.get(`/api/admin/crm/leads/${leadId}`)).status).toBe(403);

    // 4. Affectation au commercial
    const affecte = await responsable.post(`/api/admin/crm/leads/${leadId}/assign`, { assigneeId: commercial.id });
    expect(affecte.status).toBe(200);
    expect(affecte.body.assigneeId).toBe(commercial.id);
    await flushOutbox(); // relation « assignee » écrite dans OpenFGA

    // Le commercial est prévenu et voit désormais le lead
    const notifs = await commercial.get('/api/notifications');
    expect(notifs.body.items.map((n: { type: string }) => n.type)).toContain('lead.assigned');
    const sesLeads = await commercial.get('/api/admin/crm/leads');
    expect(sesLeads.body.items.map((l: { id: string }) => l.id)).toEqual([leadId]);

    // 5. Le commercial fait avancer l'étape, puis note son appel
    const etape = await commercial.post(`/api/admin/crm/leads/${leadId}/stage`, { stage: 'qualified', note: 'Besoin confirmé, budget validé.' });
    expect(etape.status).toBe(200);
    expect(etape.body.closedAt).toBeNull();
    const appel = await commercial.post(`/api/admin/crm/leads/${leadId}/activities`, { type: 'call', body: 'Appel : visite fixée samedi 10 h.' });
    expect(appel.status).toBe(201);
    expect(appel.body.type).toBe('call');

    // 6. Fiche CRM : étape, responsable, premier contact et historique complet dans l'ordre
    const detail = await responsable.get(`/api/admin/crm/leads/${leadId}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ stage: 'qualified', assigneeId: commercial.id, message: 'Bonjour, je souhaite visiter ce plateau samedi matin.' });
    expect(detail.body.firstContactAt).not.toBeNull();
    expect(detail.body.source).toMatchObject({ utmSource: 'instagram' });
    expect(typesEvenements(detail.body.events)).toEqual(['created', 'assigned', 'stage_changed', 'call']);
    const [cree, affectation, changement, appelEv] = detail.body.events;
    expect(cree.actorId).toBeNull(); // visiteur sans compte
    expect(affectation).toMatchObject({ actorId: responsable.id, meta: { from: null, to: commercial.id } });
    expect(appelEv).toMatchObject({ actorId: commercial.id, body: 'Appel : visite fixée samedi 10 h.' });
    expect(changement).toMatchObject({ actorId: commercial.id, body: 'Besoin confirmé, budget validé.', meta: { stage: 'qualified' } });

    // Même ordre dans la table lead_events (source de l'historique)
    const enBase = await db.select({ type: leadEvents.type }).from(leadEvents).where(eq(leadEvents.leadId, leadId)).orderBy(asc(leadEvents.createdAt));
    expect(enBase.map((e) => e.type)).toEqual(['created', 'assigned', 'stage_changed', 'call']);
    const [enregistre] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(enregistre?.assigneeId).toBe(commercial.id);
  });

  it('un praticien connecté qui contacte l’annonce retrouve sa demande dans son espace', async () => {
    const { annonce, owner } = await annonceImmoPubliee();
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const praticien = await registeredAgent({ email: 'dr.nabil@example.ma' });

    // L'annonceur ne peut pas se contacter lui-même
    expect((await owner.post(`/api/immo/listings/${annonce.id}/contact`, { message: 'Test de ma propre annonce' })).body.code).toBe('OWN_LISTING');

    const contact = await praticien.post(`/api/immo/listings/${annonce.id}/contact`, { message: 'Bonjour, le plateau est-il toujours disponible ?' });
    expect(contact.status).toBe(201);

    const mine = await praticien.get('/api/leads/mine');
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.items[0]).toMatchObject({ reference: contact.body.reference, status: 'received' });

    // L'équipe le prend en charge : le statut vu par le praticien évolue
    await responsable.post(`/api/admin/crm/leads/${contact.body.lead.id}/stage`, { stage: 'contacted' }).expect(200);
    expect((await praticien.get('/api/leads/mine')).body.items[0].status).toBe('in_progress');
    const ligne = (await responsable.get('/api/admin/crm/leads')).body.items[0];
    expect(ligne.requester).toMatchObject({ email: 'dr.nabil@example.ma' });
  });
});
