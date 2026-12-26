import { and, eq, isNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, memberships, organizationInvitations, organizations, users } from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
import { check, orgRef } from '../src/modules/authz/authz.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent, verrouTenu } from './helpers.js';

/** Invitations dans une structure (A07-7) : 7 jours, usage unique, liées à l'adresse, sans dire si elle a un compte. */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const D = 86_400_000;
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const personne = (email: string) => registeredAgent({ email, accountType: 'candidate', organizationName: undefined });
const jeton = (email: string) => /\/invitation#([A-Za-z0-9_-]+)/.exec([...devOutbox].reverse().find((m) => m.to === email && m.tag === 'organization_invite')!.html)![1]!;
const send = (ag: Ag, method: 'delete' | 'put', url: string, body?: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body ?? {});

async function cabinet() {
  const amal = await registeredAgent();
  const orgId = (await db.select().from(organizations))[0]!.id;
  const url = `/api/account/organizations/${orgId}`;
  const inviter = (email: string, role = 'member', par: Ag = amal) => par.post(`${url}/members`, { email, role });
  const membres = async () => (await db.select().from(memberships).where(eq(memberships.organizationId, orgId))).length;
  return { amal, orgId, url, inviter, membres };
}
const accepter = (ag: Ag, token: string) => ag.post('/api/invitations/accept', { token });

describe('envoi', () => {
  it('même réponse, même e-mail et mêmes traces, compte existant, absent ou désactivé ; personne n’est ajouté', async () => {
    const c = await cabinet();
    await personne('salma@example.ma');
    await personne('off@example.ma');
    await db.update(users).set({ status: 'disabled' }).where(eq(users.email, 'off@example.ma'));
    devOutbox.length = 0;
    const vus = [];
    for (const email of ['salma@example.ma', 'inconnue@example.ma', 'off@example.ma']) {
      const r = await c.inviter(email);
      const m = devOutbox.at(-1)!;
      vus.push([r.status, r.body, m.subject, m.html.replace(/invitation#[\w-]+/g, 'LIEN')]);
      expect(m.to).toBe(email);
    }
    expect(vus[0]![0]).toBe(202);
    expect([vus[1], vus[2]]).toEqual([vus[0], vus[0]]);
    expect(await c.membres()).toBe(1);
    const liste = (await c.amal.get(`${c.url}/invitations`).expect(200)).body.items as Record<string, unknown>[];
    expect(liste.map((i) => Object.keys(i))).toEqual(Array(3).fill(['id', 'email', 'role', 'sentAt', 'expiresAt', 'expired']));
    // Le jeton n'est lisible nulle part en base
    const token = jeton('salma@example.ma');
    expect(JSON.stringify([await db.select().from(organizationInvitations), await db.select().from(emailDeliveries)])).not.toContain(token);
  });

  it('droits : le propriétaire seul invite un administrateur, un membre personne ; déjà membre : 409', async () => {
    const c = await cabinet();
    const karim = await personne('karim@example.ma');
    await c.inviter('KARIM@example.ma', 'admin').expect(202);
    await accepter(karim, jeton('karim@example.ma')).expect(200);
    expect((await c.inviter('x@example.ma', 'admin', karim)).status).toBe(403);
    await c.inviter('x@example.ma', 'member', karim).expect(202);
    expect((await c.inviter('karim@example.ma')).body.code).toBe('ALREADY_MEMBER');
    const nora = await personne('nora@example.ma');
    expect((await c.inviter('y@example.ma', 'member', nora)).status).toBe(403);
    expect((await nora.get(`${c.url}/invitations`)).status).toBe(403);
    expect((await c.inviter('z@example.ma', 'owner')).status).toBe(400);
  });

  it('limites : par structure et par adresse, 429 ; par destinataire, rien n’est dit et rien ne part', async () => {
    const c = await cabinet();
    await setSetting(db, 'organizations.invitationLimits', { perDay: 4, open: 50, perAddress: 2, perRecipient: 2 }, await userId('dr.amal@example.ma'));
    await c.inviter('salma@example.ma').expect(202);
    await c.inviter('salma@example.ma').expect(202);
    expect((await c.inviter('salma@example.ma')).status).toBe(429);
    const nora = await registeredAgent({ email: 'dr.nora@example.ma', organizationName: 'Cabinet Nora' });
    const autre = (await nora.get('/api/auth/me')).body.organizations[0].id as string;
    devOutbox.length = 0;
    const r = await nora.post(`/api/account/organizations/${autre}/members`, { email: 'salma@example.ma', role: 'member' });
    expect([r.status, devOutbox.length]).toEqual([202, 0]);
    expect((await nora.get(`/api/account/organizations/${autre}/invitations`)).body.items).toHaveLength(1);
    await c.inviter('a@example.ma').expect(202);
    await c.inviter('b@example.ma').expect(202);
    expect((await c.inviter('c@example.ma')).status).toBe(429);
  });
});

describe('acceptation', () => {
  it('compte existant : une fois, même en double clic simultané ; droits ouverts ; page du lien sans adresse', async () => {
    const c = await cabinet();
    const salma = await personne('salma@example.ma');
    await c.inviter('salma@example.ma').expect(202);
    const token = jeton('salma@example.ma');
    const vue = (await (await agent()).post('/api/invitations/view', { token }).expect(200)).body;
    expect(vue).toEqual({ organization: 'Cabinet Dentaire Amal', role: 'member', expiresAt: expect.any(String) });
    const r = await Promise.all([accepter(salma, token), accepter(salma, token)]);
    expect(r.map((x) => x.status)).toEqual([200, 200]);
    await flushOutbox();
    expect(await c.membres()).toBe(2);
    expect(await check(await userId('salma@example.ma'), 'can_view', orgRef(c.orgId))).toBe(true);
    expect((await (await agent()).post('/api/invitations/view', { token })).body.code).toBe('INVITATION_INVALID');
    // Retirée ensuite : l'ancien lien ne la fait pas revenir
    await send(c.amal, 'delete', `${c.url}/members/${await userId('salma@example.ma')}`).expect(204);
    expect((await accepter(salma, token)).body.code).toBe('INVITATION_INVALID');
  });

  it('deux clics qui attendent les mêmes verrous : le second voit l’adhésion du premier et réussit aussi', async () => {
    const c = await cabinet();
    const salma = await personne('salma@example.ma');
    await c.inviter('salma@example.ma').expect(202);
    const token = jeton('salma@example.ma');
    const r = await verrouTenu(
      (k) => k.query('select 1 from memberships where organization_id = $1 for update', [c.orgId]),
      () => Promise.all([accepter(salma, token), accepter(salma, token)]),
      undefined,
      2,
    );
    expect(r.map((x) => x.status)).toEqual([200, 200]);
    expect(await c.membres()).toBe(2);
  });

  it('sans compte : inscription et adresse confirmée, puis acceptation ; un autre compte est refusé sans apprendre l’adresse', async () => {
    const c = await cabinet();
    await c.inviter('nouvelle@example.ma').expect(202);
    const token = jeton('nouvelle@example.ma');
    const autre = await personne('autre@example.ma');
    const refus = await accepter(autre, token);
    expect([refus.status, refus.body.code]).toEqual([403, 'INVITATION_OTHER_ADDRESS']);
    expect(JSON.stringify(refus.body)).not.toContain('nouvelle@');
    expect((await (await agent()).post('/api/invitations/accept', { token })).status).toBe(401);
    const nouvelle = await personne('nouvelle@example.ma');
    await accepter(nouvelle, token).expect(200);
    expect(await c.membres()).toBe(2);
  });

  it('expirée, annulée ou renvoyée : l’ancien lien ne vaut plus rien ; renvoyée, 7 nouveaux jours', async () => {
    const c = await cabinet();
    const salma = await personne('salma@example.ma');
    await c.inviter('salma@example.ma').expect(202);
    const premier = jeton('salma@example.ma');
    await db.update(organizationInvitations).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await accepter(salma, premier)).body.code).toBe('INVITATION_INVALID');
    const [i] = (await c.amal.get(`${c.url}/invitations`)).body.items;
    expect(i.expired).toBe(true);
    await c.amal.post(`${c.url}/invitations/${i.id}/resend`).expect(202);
    const second = jeton('salma@example.ma');
    const [row] = await db.select().from(organizationInvitations);
    expect(row).toMatchObject({ id: i.id, sendCount: 2 });
    expect(Math.round((row!.expiresAt.getTime() - Date.now()) / D)).toBe(7);
    expect((await accepter(salma, premier)).body.code).toBe('INVITATION_INVALID');
    await send(c.amal, 'delete', `${c.url}/invitations/${i.id}`).expect(204);
    expect((await accepter(salma, second)).body.code).toBe('INVITATION_INVALID');
    expect((await send(c.amal, 'delete', `${c.url}/invitations/${i.id}`)).status).toBe(404);
    expect(await c.membres()).toBe(1);
  });

  it('auteur parti ou rétrogradé, compte supprimé : ses invitations ne valent plus rien', async () => {
    const c = await cabinet();
    const karim = await personne('karim@example.ma');
    const salma = await personne('salma@example.ma');
    await c.inviter('karim@example.ma', 'admin').expect(202);
    await accepter(karim, jeton('karim@example.ma')).expect(200);
    await c.inviter('salma@example.ma', 'member', karim).expect(202);
    const token = jeton('salma@example.ma');
    const mod = (await staffAgent('nadia@wisal.ma', 'moderator')) as Ag;
    await send(mod, 'put', `/api/admin/accounts/organizations/${c.orgId}/members`, { userId: await userId('karim@example.ma'), role: 'member' }).expect(204);
    expect((await accepter(salma, token)).body.code).toBe('INVITATION_INVALID');
    await c.inviter('salma@example.ma').expect(202);
    await send(karim, 'delete', '/api/account', { password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);
    await send(c.amal, 'delete', '/api/account', { password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);
    expect(await db.select().from(organizationInvitations).where(and(isNull(organizationInvitations.cancelledAt), isNull(organizationInvitations.acceptedAt)))).toEqual([]);
  });
});

it('équipe Wisal : un nouveau membre est invité lui aussi ; un changement de rôle et le premier propriétaire restent directs', async () => {
  const c = await cabinet();
  const salma = await personne('salma@example.ma');
  const id = await userId('salma@example.ma');
  const mod = (await staffAgent('nadia@wisal.ma', 'moderator')) as Ag;
  const url = `/api/admin/accounts/organizations/${c.orgId}`;
  const poser = (role: string) => send(mod, 'put', `${url}/members`, { userId: id, role });
  await poser('member').expect(202);
  expect(await c.membres()).toBe(1);
  expect((await mod.get(url)).body.invitations).toMatchObject([{ email: 'salma@example.ma', role: 'member' }]);
  expect((await poser('owner')).body.code).toBe('INVITE_FIRST');
  await accepter(salma, jeton('salma@example.ma')).expect(200);
  await poser('admin').expect(204);
  await poser('owner').expect(204);
  expect((await db.select().from(memberships).where(and(eq(memberships.organizationId, c.orgId), eq(memberships.userId, id))))[0]!.role).toBe('owner');
  // Structure sans propriétaire : la première personne est posée directement
  await db.delete(memberships).where(eq(memberships.organizationId, c.orgId));
  await poser('owner').expect(204);
  expect(await c.membres()).toBe(1);
});

it('l’équipe renvoie ou annule une invitation : mêmes limites, même discrétion, journalisé', async () => {
  await setSetting(db, 'organizations.invitationLimits', { perDay: 20, open: 50, perAddress: 3, perRecipient: 2 }, null as unknown as string);
  const c = await cabinet();
  const salma = await personne('salma@example.ma');
  await c.inviter('salma@example.ma').expect(202);
  const mod = (await staffAgent('nadia@wisal.ma', 'moderator')) as Ag;
  const [i] = await db.select().from(organizationInvitations);
  const url = `/api/admin/accounts/organizations/${c.orgId}/invitations/${i!.id}`;
  const vieux = jeton('salma@example.ma');
  expect((await c.amal.post(`${url}/resend`)).status).toBe(403);
  const envoyee = await mod.post(`${url}/resend`);
  expect([envoyee.status, envoyee.body]).toEqual([202, { invited: true }]);
  const token = jeton('salma@example.ma');
  expect(token).not.toBe(vieux);
  // Destinataire saturé : même réponse, rien ne part, le dernier lien reste bon
  devOutbox.length = 0;
  const retenue = await mod.post(`${url}/resend`);
  expect([retenue.status, retenue.body, devOutbox.length]).toEqual([202, { invited: true }, 0]);
  // Limite de la structure pour cette adresse
  await setSetting(db, 'organizations.invitationLimits', { perDay: 20, open: 50, perAddress: 1, perRecipient: 2 }, null as unknown as string);
  expect((await mod.post(`${url}/resend`)).status).toBe(429);
  // Invitation d'une autre structure, par ce chemin : introuvable
  expect((await mod.post(url.replace(c.orgId, i!.id) + '/resend')).status).toBe(404);
  await send(mod, 'delete', url).expect(204);
  expect((await accepter(salma, token)).body.code).toBe('INVITATION_INVALID');
  expect((await send(mod, 'delete', url)).status).toBe(404);
  const journal = (await db.execute(sql`select action, meta::text as meta from audit_logs where action like 'organization.invitation%'`)).rows as { action: string; meta: string }[];
  expect(journal.map((j) => j.action)).toContain('organization.invitation_cancelled');
  expect(JSON.stringify(journal)).not.toContain('salma@');
});

it('passage de la nuit : une invitation finie depuis 30 jours est effacée, une récente gardée', async () => {
  const c = await cabinet();
  await c.inviter('vieille@example.ma').expect(202);
  await c.inviter('recente@example.ma').expect(202);
  await db.update(organizationInvitations).set({ expiresAt: new Date(Date.now() - 31 * D) }).where(eq(organizationInvitations.email, 'vieille@example.ma'));
  await purgeExpiredTrash(db);
  expect((await db.select().from(organizationInvitations)).map((i) => i.email)).toEqual(['recente@example.ma']);
  expect((await db.execute(sql`select count(*)::int as n from audit_logs where meta::text like '%vieille@%'`)).rows[0]).toMatchObject({ n: 0 });
});
