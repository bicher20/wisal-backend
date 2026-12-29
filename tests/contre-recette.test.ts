import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { creditTransactions, cvUnlocks, leads, users } from '../src/db/schema.js';
import { getSetting } from '../src/modules/settings/settings.service.js';
import { callbackBy } from '../src/modules/leads/leads.promesse.js';
import { textOf } from '../src/modules/content/content.service.js';
import { account } from './annonces.helpers.js';
import { resetDb, staffAgent } from './helpers.js';

/** Défauts graves relevés par la contre-recette du 27/12/2026. */
beforeEach(resetDb);

const financement = { object: 'equipment', amount: 200_000, situation: 'installed' };
const amenagement = { rubric: 'design', city: 'Rabat', details: { surfaceM2: 90, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: [] } };

describe('CVthèque : un profil d’exemple', () => {
  const candidat = async () => {
    const c = await account('salma@example.ma', { accountType: 'candidate', organizationName: undefined });
    await c.a.put('/api/career/profile').set('X-CSRF-Token', c.csrf).send({ headline: 'Assistante', profession: 'dental_assistant', experienceLevel: 'experienced', yearsExperience: 5, city: 'Fès', contractTypes: ['cdi'], skills: [], visibility: 'searchable' }).expect(200);
    return c;
  };

  it('est signalé, ne se débloque pas et ne coûte rien ; un vrai profil se débloque comme avant', async () => {
    const [dr, c] = [await account('dr.amal@example.ma'), await candidat()];
    await db.update(users).set({ isExample: true }).where(eq(users.id, c.id));
    expect((await dr.get('/api/career/candidates')).body.items).toMatchObject([{ id: c.id, isExample: true, hasCv: false }]);
    expect((await dr.get(`/api/career/candidates/${c.id}`)).body.profile).toMatchObject({ isExample: true, hasCv: false });
    const refus = await dr.post(`/api/career/candidates/${c.id}/unlock`);
    expect([refus.status, refus.body.code]).toEqual([400, 'EXAMPLE_PROFILE']);
    expect(await db.select().from(cvUnlocks)).toEqual([]);
    expect(await db.select().from(creditTransactions).where(and(eq(creditTransactions.userId, dr.id), eq(creditTransactions.reason, 'spend')))).toEqual([]);

    await db.update(users).set({ isExample: false }).where(eq(users.id, c.id));
    expect((await dr.get('/api/career/candidates')).body.items).toMatchObject([{ isExample: false }]);
    expect((await dr.post(`/api/career/candidates/${c.id}/unlock`)).body).toMatchObject({ access: 'unlocked', charged: 1 });
  });
});

describe('rappel promis', () => {
  it('l’heure limite de l’équipe n’est jamais après celle donnée au client, dans aucune rubrique essayée', async () => {
    const dr = await account('dr@example.ma');
    await dr.post('/api/finance/requests', financement).expect(201);
    expect((await dr.post('/api/projects', amenagement)).status).toBe(201);
    const heures = await getSetting(db, 'leads.responseHours');
    const lus = await db.select().from(leads);
    expect(lus.map((l) => l.rubric).sort()).toEqual(['design', 'finance']);
    for (const l of lus) expect(l.slaDueAt.getTime(), l.rubric).toBeLessThanOrEqual(callbackBy(l.createdAt, heures).getTime() + 2000);
  });

  it('ranger en « Qualifié » sans appel garde le rappel promis ; un appel noté l’arrête', async () => {
    const dr = await account('dr@example.ma');
    const equipe = await staffAgent('karim@wisal.ma', 'sales');
    const { id } = (await dr.post('/api/finance/requests', financement)).body;
    const promis = async () => (await dr.get(`/api/leads/mine/${id}`)).body.journey.callbackBy as string | null;
    expect(await promis()).not.toBeNull();
    await equipe.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'qualified' }).expect(200);
    expect(await promis()).not.toBeNull();
    expect((await db.select().from(leads))[0]!.firstContactAt).toBeNull();
    await equipe.post(`/api/admin/crm/leads/${id}/activities`, { type: 'call', body: 'Appelé.' }).expect(201);
    expect(await promis()).toBeNull();
  });
});

describe('textes', () => {
  it('aucun n’annonce une réponse à lire, une relecture en cours ou « rien » transmis', () => {
    expect(textOf('projet.action_raison.lire_reponse')).toContain('Demandez-lui le détail');
    for (const cle of ['projet.demarches.en_validation', 'projet.action_raison.demarches_en_validation']) expect(textOf(cle)).not.toMatch(/en cours de validation/);
    for (const cle of ['projet.action_raison.repondre_accord', 'notif.accord_demande.texte']) expect(textOf(cle)).not.toMatch(/ne reçoit rien|rien n’est transmis/);
  });
});
