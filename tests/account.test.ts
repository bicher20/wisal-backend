import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { listings, memberships, users } from '../src/db/schema.js';
import { check, orgRef } from '../src/modules/authz/authz.service.js';
import { agent, flushOutbox, login, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

describe('profil et mot de passe', () => {
  it('met à jour le profil (téléphone normalisé)', async () => {
    const dr = await registeredAgent();
    const res = await dr.a.patch('/api/account/profile').set('X-CSRF-Token', dr.csrf).send({ phone: '0712345678', firstName: 'Amale' });
    expect(res.body).toMatchObject({ phone: '+212712345678', firstName: 'Amale', lastName: 'Bennani' });
  });

  it('changer de mot de passe révoque les autres sessions', async () => {
    const dr = await registeredAgent();
    const other = await agent();
    expect((await login(other, 'dr.amal@example.ma', 'MotDePasse2026')).status).toBe(200);
    expect((await dr.post('/api/account/password', { currentPassword: 'faux', newPassword: 'Nouveau2027mdp' })).body.code).toBe('INVALID_PASSWORD');
    await dr.post('/api/account/password', { currentPassword: 'MotDePasse2026', newPassword: 'Nouveau2027mdp' }).expect(204);
    expect((await dr.get('/api/auth/me')).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(401);
    expect((await dr.get('/api/account/sessions')).body.items).toHaveLength(1);
  });
});

describe('structures et membres', () => {
  it('un praticien gère plusieurs cabinets et ajoute un membre', async () => {
    const dr = await registeredAgent();
    const assistant = await registeredAgent({ email: 'assistante@example.ma', accountType: 'candidate', organizationName: undefined });
    const second = await dr.post('/api/account/organizations', { type: 'cabinet', name: 'Cabinet Amal — Anfa', city: 'Casablanca' });
    expect(second.status).toBe(201);
    expect((await dr.post('/api/account/organizations', { type: 'agency', name: 'Agence' })).status).toBe(403);
    expect((await dr.get('/api/auth/me')).body.organizations).toHaveLength(2);

    const unknown = await dr.post(`/api/account/organizations/${second.body.id}/members`, { email: 'inconnu@example.ma', role: 'member' });
    expect(unknown.body.code).toBe('USER_NOT_FOUND');
    await dr.post(`/api/account/organizations/${second.body.id}/members`, { email: 'assistante@example.ma', role: 'member' }).expect(201);
    await flushOutbox();
    const [a] = await db.select().from(users).where(eq(users.email, 'assistante@example.ma'));
    expect(await check(a!.id, 'can_view', orgRef(second.body.id))).toBe(true);
    expect(await check(a!.id, 'can_manage', orgRef(second.body.id))).toBe(false);
    // Un simple membre ne gère pas la structure
    expect((await assistant.a.patch(`/api/account/organizations/${second.body.id}`).set('X-CSRF-Token', assistant.csrf).send({ name: 'Piraté' })).status).toBe(403);

    await dr.a.delete(`/api/account/organizations/${second.body.id}/members/${a!.id}`).set('X-CSRF-Token', dr.csrf).expect(204);
    await flushOutbox();
    expect(await check(a!.id, 'can_view', orgRef(second.body.id))).toBe(false);
  });
});

describe('vérification praticien', () => {
  it('demande, décision de l’équipe, badge sur le profil', async () => {
    const dr = await registeredAgent();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await dr.post('/api/account/verification', { professionalNumber: 'ORD-12345' }).expect(202);
    const queue = await mod.get('/api/admin/verifications');
    expect(queue.body.items[0]).toMatchObject({ professionalNumber: 'ORD-12345' });
    await mod.post(`/api/admin/verifications/${queue.body.items[0].id}`, { decision: 'approve' }).expect(204);
    expect((await dr.get('/api/auth/me')).body.professionalVerification).toBe('approved');
  });
});

describe('protection des données', () => {
  it('export complet sans secrets', async () => {
    const dr = await registeredAgent();
    const res = await dr.get('/api/account/export');
    expect(res.headers['content-disposition']).toContain('mes-donnees-wisal.json');
    expect(res.body.profile.email).toBe('dr.amal@example.ma');
    expect(res.body.profile).not.toHaveProperty('passwordHash');
    expect(res.body.credits.balance).toBe(5);
  });

  it('suppression : anonymisation, annonces archivées, accès coupé, email réutilisable', async () => {
    const owner = await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    await owner.post('/api/immo/my-listings', {
      transaction: 'rent', category: 'bare_premises', title: 'Local nu 60 m² proche tramway', description: 'Local au rez-de-chaussée, vitrine, idéal pour un cabinet dentaire avec deux salles de soins.', city: 'Rabat', surfaceM2: 60,
    });
    expect((await owner.a.delete('/api/account').set('X-CSRF-Token', owner.csrf).send({ password: 'MotDePasse2026' })).status).toBe(400);
    await owner.a.delete('/api/account').set('X-CSRF-Token', owner.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);
    expect((await owner.get('/api/auth/me')).status).toBe(401);
    const [u] = await db.select().from(users).where(eq(users.firstName, 'Compte'));
    expect(u).toMatchObject({ lastName: 'supprimé', status: 'disabled', phone: '' });
    expect(u?.email).toMatch(/@wisal\.invalid$/);
    const [l] = await db.select().from(listings);
    expect(l?.status).toBe('archived');
    // L'adresse peut servir à un nouveau compte
    await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
  });

  it('refuse la suppression si d’autres membres dépendent de la structure', async () => {
    const dr = await registeredAgent();
    await registeredAgent({ email: 'assistante@example.ma', accountType: 'candidate', organizationName: undefined });
    const [m] = await db.select().from(memberships);
    await dr.post(`/api/account/organizations/${m!.organizationId}/members`, { email: 'assistante@example.ma', role: 'member' }).expect(201);
    const res = await dr.a.delete('/api/account').set('X-CSRF-Token', dr.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' });
    expect(res.body.code).toBe('TRANSFER_OWNERSHIP');
  });
});
