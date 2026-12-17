import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, organizations, outbox, users } from '../src/db/schema.js';
import { check, enqueueTuples, orgRef, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { flushOutbox, registeredAgent, resetDb } from './helpers.js';

beforeEach(resetDb);

async function makeModerator(email: string) {
  const [u] = await db.select().from(users).where(eq(users.email, email));
  await db.update(users).set({ kind: 'staff' }).where(eq(users.id, u!.id));
  await enqueueTuples(db, { writes: [{ user: userRef(u!.id), relation: 'moderator', object: PLATFORM }] });
  await flushOutbox();
  return u!;
}

describe('droits OpenFGA via l’outbox', () => {
  it('le propriétaire d’un cabinet peut le gérer une fois l’outbox traitée', async () => {
    await registeredAgent();
    const [u] = await db.select().from(users);
    const [org] = await db.select().from(organizations);
    expect(await check(u!.id, 'can_manage', orgRef(org!.id))).toBe(false); // pas encore appliqué
    await flushOutbox();
    expect(await check(u!.id, 'can_manage', orgRef(org!.id))).toBe(true);
    expect(await check(u!.id, 'can_verify', orgRef(org!.id))).toBe(false);
    const pending = await db.select().from(outbox).where(eq(outbox.status, 'pending'));
    expect(pending).toHaveLength(0);
  });
});

describe('vérification des structures par l’équipe Wisal', () => {
  it('refuse un utilisateur qui n’est pas modérateur', async () => {
    const { get } = await registeredAgent();
    await flushOutbox();
    expect((await get('/api/admin/organizations')).status).toBe(403);
  });

  it('un modérateur approuve, une seconde décision est refusée, tout est tracé', async () => {
    await registeredAgent({ email: 'agence@example.ma', accountType: 'agency', organizationName: 'Agence Atlas' });
    const mod = await registeredAgent({ email: 'nadia@wisal.ma', accountType: 'candidate', organizationName: undefined });
    const modUser = await makeModerator('nadia@wisal.ma');

    const list = await mod.get('/api/admin/organizations?status=pending');
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    const orgId = list.body.items[0].id;

    const ok = await mod.post(`/api/admin/organizations/${orgId}/decision`, { decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(ok.body.verificationStatus).toBe('approved');
    expect(ok.body.verifiedById).toBe(modUser.id);

    const again = await mod.post(`/api/admin/organizations/${orgId}/decision`, { decision: 'reject', reason: 'Doublon' });
    expect(again.status).toBe(409);

    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'organization.approved'));
    expect(log?.actorId).toBe(modUser.id);
  });

  it('valide les paramètres (identifiant invalide)', async () => {
    const mod = await registeredAgent({ email: 'nadia@wisal.ma', accountType: 'candidate', organizationName: undefined });
    await makeModerator('nadia@wisal.ma');
    const res = await mod.post('/api/admin/organizations/pas-un-uuid/decision', { decision: 'approve' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  });
});
