import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { type DbOrTx, db } from '../src/db/client.js';
import { memberships, organizations, sessions, users } from '../src/db/schema.js';
import { setMember } from '../src/modules/admin-content/admin-accounts.service.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { forgetDevices } from '../src/modules/auth/devices.service.js';
import { revokeAllSessions, rotateSession } from '../src/modules/auth/session.service.js';
import { check, orgRef } from '../src/modules/authz/authz.service.js';
import { lockMembers } from '../src/modules/organizations/organizations.members.js';
import { acceptInvitation } from '../src/modules/organizations/organizations.invitations.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, lastOtpFor, login, registeredAgent, resetDb, staffAgent, totpCode } from './helpers.js';
import { during } from './simultane.js';

/**
 * Une connexion ou un départ commencés avant un changement ne passent pas après lui : ancien mot de passe, compte désactivé,
 * structure qui gagne un membre. La première opération n'est pas encore validée quand la seconde arrive.
 */
beforeEach(resetDb);

const EMAIL = 'dr.amal@example.ma';
const ANCIEN = 'MotDePasse2026';
const NOUVEAU = 'NouveauMotDePasse2027';
const idDe = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const ouvertes = (userId: string) => db.select().from(sessions).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
/** Mot de passe changé, comme « mot de passe oublié » le fait. */
const reinitialiser = (userId: string) => async (tx: DbOrTx) => {
  await tx.update(users).set({ passwordHash: await hashPassword(NOUVEAU) }).where(eq(users.id, userId));
  await revokeAllSessions(tx, userId);
  await forgetDevices(tx, userId);
};

describe('connexion pendant un changement d’accès', () => {
  it('ancien mot de passe vérifié juste avant sa réinitialisation : aucune session', async () => {
    const ag = await registeredAgent();
    const id = await idDe(EMAIL);
    const res = await during(reinitialiser(id), () => ag.post('/api/auth/login', { email: EMAIL, password: ANCIEN }).then((r) => r));
    expect(res.status).toBe(401);
    expect(await ouvertes(id)).toHaveLength(0);
    expect((await login(await agent(), EMAIL, NOUVEAU)).status).toBe(200);
  });

  it('étape du code commencée avec l’ancien mot de passe : refusée après sa réinitialisation, par e-mail comme par application', async () => {
    await registeredAgent();
    const id = await idDe(EMAIL);
    const ag = await agent();
    expect((await ag.post('/api/auth/login', { email: EMAIL, password: ANCIEN })).body.step).toBe('email_otp');
    const code = lastOtpFor(EMAIL);
    await db.transaction(reinitialiser(id));
    expect((await ag.post('/api/auth/login/verify', { code })).status).toBe(401);

    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const autre = await agent();
    expect((await autre.post('/api/auth/login', { email: 'sara@wisal.ma', password: ANCIEN })).body.step).toBe('totp');
    await db.transaction(reinitialiser(boss.id));
    expect((await autre.post('/api/auth/login/verify', { code: totpCode(boss.totpSecret, 1) })).status).toBe(401);
    expect(await ouvertes(boss.id)).toHaveLength(0);
  });

  it('compte désactivé pendant la connexion : pas de session prête à revivre à la réactivation', async () => {
    const ag = await registeredAgent();
    const id = await idDe(EMAIL);
    const res = await during(
      async (tx) => {
        await tx.update(users).set({ status: 'disabled' }).where(eq(users.id, id));
        await revokeAllSessions(tx, id);
      },
      () => ag.post('/api/auth/login', { email: EMAIL, password: ANCIEN }).then((r) => r),
    );
    expect(res.status).toBe(401);
    expect(await ouvertes(id)).toHaveLength(0);
  });

  it('mot de passe changé pendant que la même session se renouvelle dans un autre onglet : la personne reste connectée', async () => {
    const ag = await registeredAgent();
    const id = await idDe(EMAIL);
    const cookie = (nom: string) => ag.a.jar.getCookie(nom, { domain: '127.0.0.1', path: '/api/auth', secure: false, script: false } as never)!.value;
    let neuf = '';
    const res = await during(
      async (tx) => void (neuf = (await rotateSession(tx as typeof db, cookie('wisal_rt'), {})).accessToken),
      () => ag.post('/api/account/password', { currentPassword: ANCIEN, newPassword: NOUVEAU }).then((r) => r),
    );
    expect(res.status).toBe(204);
    expect(await ouvertes(id)).toHaveLength(1);
    expect((await (await agent()).get('/api/auth/me').set('Cookie', `wisal_at=${neuf}`)).status).toBe(200);
  });

  it('mot de passe changé avec l’ancien, juste avant une réinitialisation : c’est la réinitialisation qui reste', async () => {
    const ag = await registeredAgent();
    const id = await idDe(EMAIL);
    const res = await during(reinitialiser(id), () => ag.post('/api/account/password', { currentPassword: ANCIEN, newPassword: 'ChoixDuVoleur2027' }).then((r) => r));
    expect(res.status).toBe(400);
    expect((await login(await agent(), EMAIL, NOUVEAU)).status).toBe(200);
  });

  it('adresse changée par l’équipe : un code reçu à l’ancienne adresse ne sert plus, ses appareils non plus', async () => {
    const ag = await registeredAgent();
    const id = await idDe(EMAIL);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    await ag.post('/api/auth/forgot-password', { email: EMAIL }).expect(202);
    const code = lastOtpFor(EMAIL);
    await mod.a.patch(`/api/admin/accounts/users/${id}`).set('X-CSRF-Token', mod.csrf).send({ email: 'amal.nouvelle@example.ma' }).expect(200);
    expect((await (await agent()).post('/api/auth/reset-password', { email: 'amal.nouvelle@example.ma', code, password: 'ChoixDuVoleur2027' })).status).toBe(400);
    expect((await ag.post('/api/auth/login', { email: 'amal.nouvelle@example.ma', password: ANCIEN })).body.step).toBe('email_otp');
  });
});

it('inscription envoyée deux fois en même temps : même réponse deux fois, un seul compte', async () => {
  const ag = await agent();
  const corps = { email: 'double@example.ma', password: ANCIEN, firstName: 'Lina', lastName: 'Bennani', phone: '0612345678', accountType: 'candidate' };
  const r = await Promise.all([1, 2, 3].map(() => ag.post('/api/auth/register', corps)));
  expect(r.map((x) => x.status)).toEqual([202, 202, 202]);
  expect(await db.select().from(users)).toHaveLength(1);
});

describe('liste des membres lue avant l’attente du verrou', () => {
  async function cabinet() {
    const amal = await registeredAgent();
    const orgId = (await db.select().from(organizations))[0]!.id;
    const karim = await registeredAgent({ email: 'karim@example.ma', accountType: 'candidate', organizationName: undefined });
    const karimId = await idDe('karim@example.ma');
    await amal.post(`/api/account/organizations/${orgId}/members`, { email: 'karim@example.ma', role: 'member' }).expect(202);
    const jeton = /\/invitation#([A-Za-z0-9_-]+)/.exec([...devOutbox].reverse().find((m) => m.tag === 'organization_invite')!.html)![1]!;
    return { amal, karim, karimId, orgId, accepter: (tx: DbOrTx) => acceptInvitation(tx as typeof db, karimId, jeton) };
  }
  const roles = async (orgId: string) => (await db.select().from(memberships).where(eq(memberships.organizationId, orgId))).map((m) => m.role).sort();

  it('recruteur nommé pendant qu’il accepte l’invitation : accepté', async () => {
    const c = await cabinet();
    const res = await during(c.accepter, () => c.amal.post(`/api/career/organizations/${c.orgId}/recruiters`, { userId: c.karimId }).then((r) => r));
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    await flushOutbox();
    expect(await check(c.karimId, 'recruiter', orgRef(c.orgId))).toBe(true);
  });

  it('propriétaire qui supprime son compte pendant qu’un membre arrive : la structure ne reste pas sans propriétaire', async () => {
    const c = await cabinet();
    const res = await during(c.accepter, () => c.amal.a.delete('/api/account').set('X-CSRF-Token', c.amal.csrf).send({ password: ANCIEN, confirm: 'SUPPRIMER' }).then((r) => r));
    expect([res.status, res.body.code]).toEqual([409, 'TRANSFER_OWNERSHIP']);
    expect((await db.select().from(users).where(eq(users.email, EMAIL)))[0]?.status).toBe('active');
  });

  it('structure sans membre, deux premiers propriétaires désignés en même temps : un seul propriétaire, droits identiques', async () => {
    const c = await cabinet();
    await db.delete(memberships).where(eq(memberships.organizationId, c.orgId));
    const amalId = await idDe(EMAIL);
    await during(
      (tx) => lockMembers(tx, c.orgId).then(() => tx.insert(memberships).values({ userId: amalId, organizationId: c.orgId, role: 'owner' })),
      () => setMember(db, c.orgId, { userId: c.karimId, role: 'owner' }, amalId),
    );
    expect(await roles(c.orgId)).toEqual(['admin', 'owner']);
  });
});
