import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { leads, leadStages, users } from '../src/db/schema.js';
import { check, PLATFORM } from '../src/modules/authz/authz.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, lastOtpFor, registeredAgent, resetDb, staffAgent, totpCode } from './helpers.js';

beforeEach(resetDb);

describe('équipe Wisal', () => {
  it('invitation → choix du mot de passe → 2FA → accès selon le rôle', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const inv = await admin.post('/api/admin/staff', { email: 'karim@wisal.ma', firstName: 'Karim', lastName: 'Alaoui', phone: '0661000000', relations: ['sales'] });
    expect(inv.status).toBe(201);
    const invitation = devOutbox.at(-1)!;
    expect(invitation.subject).toBe('Invitation à rejoindre l’équipe Wisal');
    // Le bouton mène à une page qui existe : celle du site où choisir son mot de passe ; l'adresse de l'admin est donnée
    const links = [...invitation.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));
    expect(links).toContain(`${env.WEB_URL}/mot-de-passe-oublie?email=karim%40wisal.ma`);
    expect(links).toContain(env.ADMIN_URL);
    expect(invitation.html + invitation.text).not.toContain('/activer');
    await flushOutbox();

    const karim = await agent();
    await karim.post('/api/auth/reset-password', { email: 'karim@wisal.ma', code: lastOtpFor('karim@wisal.ma'), password: 'Commercial2027' }).expect(200);
    const first = await karim.post('/api/auth/login', { email: 'karim@wisal.ma', password: 'Commercial2027' });
    expect(first.body.step).toBe('email_otp');
    await karim.post('/api/auth/login/verify', { code: lastOtpFor('karim@wisal.ma') }).expect(200);
    expect((await karim.get('/api/admin/crm/leads')).body.code).toBe('MFA_REQUIRED');
    const setup = await karim.post('/api/auth/mfa/setup');
    await karim.post('/api/auth/mfa/enable', { code: totpCode(setup.body.secret) }).expect(200);
    expect((await karim.get('/api/admin/crm/leads')).status).toBe(200);
    expect((await karim.get('/api/admin/staff')).status).toBe(403);

    const list = await admin.get('/api/admin/staff');
    expect(list.body.items.find((s: { email: string }) => s.email === 'karim@wisal.ma')).toMatchObject({ relations: ['sales'], mfaEnabled: true });
  });

  it('rôle personnalisé : les membres héritent des droits, retrait immédiat', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const junior = await staffAgent('junior@wisal.ma', 'staff');
    const role = await admin.post('/api/admin/roles', { key: 'moderation-immo', name: 'Modération Immo', relations: ['moderator'] });
    expect(role.status).toBe(201);
    expect((await admin.post('/api/admin/roles', { key: 'pirate', name: 'Pirate', relations: ['super_admin'] })).body.code).toBe('FORBIDDEN_RELATION');

    await admin.a.put(`/api/admin/staff/${junior.id}/access`).set('X-CSRF-Token', admin.csrf).send({ relations: ['staff'], roleIds: [role.body.id] }).expect(204);
    await flushOutbox();
    expect(await check(junior.id, 'can_moderate', PLATFORM)).toBe(true);
    expect((await junior.get('/api/admin/moderation/listings')).status).toBe(200);

    await admin.a.put(`/api/admin/staff/${junior.id}/access`).set('X-CSRF-Token', admin.csrf).send({ relations: ['staff'], roleIds: [] }).expect(204);
    await flushOutbox();
    expect(await check(junior.id, 'can_moderate', PLATFORM)).toBe(false);
  });

  it('un super admin ne peut pas se retirer ses droits ni se désactiver', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const res = await admin.a.put(`/api/admin/staff/${admin.id}/access`).set('X-CSRF-Token', admin.csrf).send({ relations: ['sales'], roleIds: [] });
    expect(res.body.code).toBe('SELF_DEMOTION');
    expect((await admin.post(`/api/admin/users/${admin.id}/status`, { status: 'disabled' })).body.code).toBe('SELF_DISABLE');
  });

  it('réinitialisation de la 2FA (téléphone perdu)', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await admin.post(`/api/admin/staff/${mod.id}/mfa-reset`).expect(204);
    const [u] = await db.select().from(users).where(eq(users.id, mod.id));
    expect(u?.totpEnabledAt).toBeNull();
    expect((await mod.get('/api/admin/organizations')).status).toBe(401);
  });
});

describe('utilisateurs, audit, tableau de bord', () => {
  it('désactiver un compte coupe l’accès ; tout est tracé', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const dr = await registeredAgent();
    const found = await admin.get('/api/admin/users?q=dr.amal');
    expect(found.body.items).toHaveLength(1);
    await admin.post(`/api/admin/users/${found.body.items[0].id}/status`, { status: 'disabled', reason: 'Annonces frauduleuses' }).expect(204);
    expect((await dr.get('/api/auth/me')).status).toBe(401);
    const log = await admin.get(`/api/admin/audit?action=user.disabled`);
    expect(log.body.items[0]).toMatchObject({ targetId: found.body.items[0].id, actor: { email: 'sara@wisal.ma' } });
  });

  it('chiffres de la page d’accueil admin', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await registeredAgent();
    await dr.post('/api/leads', { rubric: 'finance', type: 'demande_financement' });
    await dr.post('/api/account/verification', { professionalNumber: 'ORD-1' });
    const res = await mod.get('/api/admin/overview');
    expect(res.body.leads).toMatchObject({ today: 1, open: 1, unassigned: 1 });
    // admin-21 : une demande close (étape gagnée/perdue) sans responsable ni date de clôture ne compte plus en « Non attribuées »
    const [won] = await db.select().from(leadStages).where(eq(leadStages.kind, 'won')).limit(1);
    const [l] = await db.select().from(leads).limit(1);
    await db.update(leads).set({ stageId: won!.id, closedAt: null }).where(eq(leads.id, l!.id));
    const after = (await mod.get('/api/admin/overview')).body.leads;
    expect(after).toMatchObject({ open: 0, unassigned: 0 });
    expect(after.unassigned).toBeLessThanOrEqual(after.open);
    expect(res.body.toReview).toMatchObject({ practitioners: 1, organizations: 1 });
    expect(res.body.users.total).toBe(1);
    expect((await dr.get('/api/admin/overview')).status).toBe(403);
  });
});
