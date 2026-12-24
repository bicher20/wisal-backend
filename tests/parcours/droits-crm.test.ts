/**
 * Parcours 2 : droits d'accès au CRM.
 * - un commercial sans le rôle « sales » ne voit et ne traite que les leads qui lui sont affectés ;
 * - un utilisateur qui n'est pas membre de l'équipe reçoit 403 sur /api/admin/crm/* (401 sans session) ;
 * - un compte d'équipe sans double authentification reçoit MFA_REQUIRED, puis accède au CRM une fois la 2FA activée.
 */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { staffGrants, users } from '../../src/db/schema.js';
import { enqueueTuples, PLATFORM, userRef } from '../../src/modules/authz/authz.service.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent, totpCode } from '../helpers.js';

beforeEach(resetDb);

/** Demande de financement d'un praticien connecté (POST /api/leads). */
const demandeFinancement = (over: Record<string, unknown> = {}) => ({
  rubric: 'finance',
  type: 'demande_financement',
  city: 'Rabat',
  message: 'Financement d’un capteur et d’un fauteuil.',
  data: { montant: 280000, objet: 'equipement' },
  partnerConsent: true,
  ...over,
});

describe('parcours : droits d’accès au CRM', () => {
  it('un commercial sans rôle « sales » ne voit et ne traite que ses leads', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const commercial = await staffAgent('commercial@wisal.ma', 'staff');
    const praticien = await registeredAgent();
    const sien = await praticien.post('/api/leads', demandeFinancement());
    const autre = await praticien.post('/api/leads', demandeFinancement({ city: 'Fès' }));
    expect(sien.status).toBe(201);
    expect(autre.status).toBe(201);

    await responsable.post(`/api/admin/crm/leads/${sien.body.id}/assign`, { assigneeId: commercial.id }).expect(200);
    await flushOutbox();

    // Le responsable voit tout, le commercial seulement son lead
    expect((await responsable.get('/api/admin/crm/leads')).body.items).toHaveLength(2);
    const liste = await commercial.get('/api/admin/crm/leads');
    expect(liste.status).toBe(200);
    expect(liste.body.items.map((l: { id: string }) => l.id)).toEqual([sien.body.id]);
    // Le filtre « non affectés » ne contourne pas la restriction
    expect((await commercial.get('/api/admin/crm/leads?assignee=none')).body.items).toHaveLength(0);

    // Son lead : lecture, étape, activité autorisées
    expect((await commercial.get(`/api/admin/crm/leads/${sien.body.id}`)).status).toBe(200);
    expect((await commercial.post(`/api/admin/crm/leads/${sien.body.id}/stage`, { stage: 'contacted' })).status).toBe(200);
    expect((await commercial.post(`/api/admin/crm/leads/${sien.body.id}/activities`, { type: 'note', body: 'Dossier complet.' })).status).toBe(201);

    // Étapes et motifs de perte lisibles : il choisit l'étape de sa demande. Les modifier reste réservé, et sans demande confiée, rien
    for (const liste of ['stages', 'lost-reasons']) expect((await commercial.get(`/api/admin/crm/config/${liste}`)).body.items.length, liste).toBeGreaterThan(0);
    expect((await commercial.post('/api/admin/crm/config/stages', { key: 'x_y', label: 'X', position: 90 })).status).toBe(403);
    expect((await commercial.get('/api/admin/crm/config/routing-rules')).status).toBe(403);
    const sansDemande = await staffAgent('redaction@wisal.ma', 'editor');
    expect((await sansDemande.get('/api/admin/crm/config/stages')).status).toBe(403);

    // Étape « Transmise » en lot : refusée, chaque transmission nomme son partenaire
    const lot = await responsable.post('/api/admin/ops/leads/bulk', { ids: [sien.body.id, autre.body.id], action: 'stage', stage: 'transferred' });
    expect([lot.status, lot.body.code]).toEqual([400, 'TRANSFER_ONE_BY_ONE']);

    // Le lead d'un autre : tout est refusé
    expect((await commercial.get(`/api/admin/crm/leads/${autre.body.id}`)).status).toBe(403);
    expect((await commercial.post(`/api/admin/crm/leads/${autre.body.id}/stage`, { stage: 'contacted' })).status).toBe(403);
    expect((await commercial.post(`/api/admin/crm/leads/${autre.body.id}/activities`, { type: 'note', body: 'Intrusion' })).status).toBe(403);
    // Ni réaffectation, ni statistiques globales (réservées à can_manage_leads)
    expect((await commercial.post(`/api/admin/crm/leads/${sien.body.id}/assign`, { assigneeId: commercial.id })).status).toBe(403);
    expect((await commercial.get('/api/admin/crm/stats')).status).toBe(403);

    // Rien n'a bougé sur le lead d'un autre
    const intact = await responsable.get(`/api/admin/crm/leads/${autre.body.id}`);
    expect(intact.body.stage).toBe('new');
    expect(intact.body.events.map((e: { type: string }) => e.type)).toEqual(['created']);
  });

  it('un utilisateur hors équipe reçoit 403 sur le CRM, un visiteur 401', async () => {
    const responsable = await staffAgent('responsable.ventes@wisal.ma', 'sales');
    const praticien = await registeredAgent();
    const { body } = await praticien.post('/api/leads', demandeFinancement());
    await flushOutbox();

    const routes = ['/api/admin/crm/leads', `/api/admin/crm/leads/${body.id}`, '/api/admin/crm/stats', '/api/admin/crm/assignees'];
    for (const url of routes) {
      expect((await praticien.get(url)).status, url).toBe(403);
    }
    expect((await praticien.post(`/api/admin/crm/leads/${body.id}/stage`, { stage: 'won' })).status).toBe(403);
    expect((await praticien.post(`/api/admin/crm/leads/${body.id}/activities`, { type: 'note', body: 'x' })).status).toBe(403);
    expect((await praticien.post(`/api/admin/crm/leads/${body.id}/assign`, { assigneeId: null })).status).toBe(403);

    const visiteur = await agent();
    expect((await visiteur.get('/api/admin/crm/leads')).status).toBe(401);

    // Le praticien garde l'accès à sa propre demande, côté espace personnel
    expect((await praticien.get(`/api/leads/mine/${body.id}`)).status).toBe(200);
    expect((await responsable.get(`/api/admin/crm/leads/${body.id}`)).body.stage).toBe('new');
  });

  it('un compte d’équipe sans double authentification reçoit MFA_REQUIRED', async () => {
    // Membre de l'équipe avec le rôle « sales », mais sans 2FA activée
    const membre = await registeredAgent({ email: 'nouvelle.recrue@wisal.ma', accountType: 'candidate', organizationName: undefined });
    const [u] = await db.select().from(users).where(eq(users.email, 'nouvelle.recrue@wisal.ma'));
    await db.update(users).set({ kind: 'staff' }).where(eq(users.id, u!.id));
    await db.insert(staffGrants).values({ userId: u!.id, relation: 'sales' });
    await enqueueTuples(db, { writes: [{ user: userRef(u!.id), relation: 'sales', object: PLATFORM }] });
    await flushOutbox();

    const bloque = await membre.get('/api/admin/crm/leads');
    expect(bloque.status).toBe(403);
    expect(bloque.body.code).toBe('MFA_REQUIRED');
    expect((await membre.get('/api/admin/crm/stats')).body.code).toBe('MFA_REQUIRED');

    // Activation de la 2FA : l'accès s'ouvre dans la même session
    const setup = await membre.post('/api/auth/mfa/setup');
    expect(setup.status).toBe(200);
    expect((await membre.post('/api/auth/mfa/enable', { code: totpCode(setup.body.secret) })).status).toBe(200);
    expect((await membre.get('/api/admin/crm/leads')).status).toBe(200);
  });
});
