import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, type DbOrTx } from '../src/db/client.js';
import { memberships, organizations, staffGrants, staffRoleMembers, staffRoles, users } from '../src/db/schema.js';
import { check, enqueueTuples, orgRef, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * Deux changements de droits en même temps (contrôle B3, E7) : une première connexion a modifié la ligne sans avoir encore
 * validé, une seconde demande arrive. La seconde doit partir du nouvel état, sinon un droit reste ouvert dans OpenFGA.
 */
beforeEach(resetDb);

const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;

/** `first` reste non validée jusqu'à ce que `second` attende un verrou (seconde connexion), puis les deux se terminent. */
async function during<T>(first: (tx: DbOrTx) => Promise<unknown>, second: () => PromiseLike<T>): Promise<T> {
  let result: Promise<T> | undefined;
  await db.transaction(async (tx) => {
    await first(tx);
    result = Promise.resolve(second());
    for (let i = 0; i < 400; i++) {
      const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      if (rows[0]!.n > 0) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('la seconde demande n’a jamais attendu la première');
  });
  return result!;
}

async function cabinet() {
  const amal = await registeredAgent();
  await registeredAgent({ email: 'karim@example.ma', accountType: 'candidate', organizationName: undefined });
  const karim = await userId('karim@example.ma');
  const orgId = (await db.select().from(organizations))[0]!.id;
  await amal.post(`/api/account/organizations/${orgId}/members`, { email: 'karim@example.ma', role: 'member' }).expect(201);
  const mod = await staffAgent('nadia@wisal.ma', 'moderator');
  /** Promotion de Karim comme administrateur, faite par quelqu'un d'autre au même moment. */
  const promote = async (tx: DbOrTx) => {
    await tx.update(memberships).set({ role: 'admin' }).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, karim)));
    await enqueueTuples(tx, { deletes: [{ user: userRef(karim), relation: 'member', object: orgRef(orgId) }], writes: [{ user: userRef(karim), relation: 'admin', object: orgRef(orgId) }] });
  };
  const url = { client: `/api/account/organizations/${orgId}/members/${karim}`, staff: `/api/admin/accounts/organizations/${orgId}/members` };
  return { amal, mod, karim, orgId, promote, url };
}

describe('membre d’une structure promu pendant son retrait', () => {
  it.each(['client', 'staff'] as const)('retrait par %s : plus aucun droit sur la structure', async (who) => {
    const c = await cabinet();
    const [ag, path] = who === 'client' ? [c.amal, c.url.client] : [c.mod, `${c.url.staff}/${c.karim}`];
    const res = await during(c.promote, () => ag.a.delete(path).set('X-CSRF-Token', ag.csrf).then((r) => r));
    expect(res.status).toBe(204);
    await flushOutbox();
    expect(await db.select().from(memberships).where(eq(memberships.userId, c.karim))).toHaveLength(0);
    expect(await check(c.karim, 'can_view', orgRef(c.orgId))).toBe(false);
  });

  it('retiré pendant un changement de rôle par l’équipe : la base et les droits disent la même chose', async () => {
    const c = await cabinet();
    const remove = async (tx: DbOrTx) => {
      await tx.delete(memberships).where(and(eq(memberships.organizationId, c.orgId), eq(memberships.userId, c.karim)));
      await enqueueTuples(tx, { deletes: [{ user: userRef(c.karim), relation: 'member', object: orgRef(c.orgId) }] });
    };
    const res = await during(remove, () => c.mod.a.put(c.url.staff).set('X-CSRF-Token', c.mod.csrf).send({ userId: c.karim, role: 'admin' }).then((r) => r));
    expect(res.status).toBe(204);
    await flushOutbox();
    const [m] = await db.select().from(memberships).where(eq(memberships.userId, c.karim));
    expect(await check(c.karim, 'admin', orgRef(c.orgId))).toBe(m?.role === 'admin');
  });
});

describe('rôles et accès de l’équipe modifiés en même temps', () => {
  it('rôle personnalisé : un droit ajouté au même moment puis retiré ne reste pas ouvert', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const junior = await staffAgent('junior@wisal.ma', 'staff');
    const input = { key: 'moderation-immo', name: 'Modération Immo', relations: ['moderator'] };
    const role = (await admin.post('/api/admin/roles', input)).body as { id: string };
    await admin.a.put(`/api/admin/staff/${junior.id}/access`).set('X-CSRF-Token', admin.csrf).send({ relations: ['staff'], roleIds: [role.id] }).expect(204);
    const addSales = async (tx: DbOrTx) => {
      await tx.update(staffRoles).set({ relations: ['moderator', 'sales'] }).where(eq(staffRoles.id, role.id));
      await enqueueTuples(tx, { writes: [{ user: `role:${role.id}#assignee`, relation: 'sales', object: PLATFORM }] });
    };
    const res = await during(addSales, () => admin.a.put(`/api/admin/roles/${role.id}`).set('X-CSRF-Token', admin.csrf).send(input).then((r) => r));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.relations).toEqual(['moderator']);
    await flushOutbox();
    expect(await check(junior.id, 'can_moderate', PLATFORM)).toBe(true);
    expect(await check(junior.id, 'can_manage_leads', PLATFORM)).toBe(false);
  });

  it('accès d’un membre de l’équipe : même règle', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const junior = await staffAgent('junior@wisal.ma', 'staff');
    // Même chemin que l'application : la fiche de la personne est verrouillée par toute modification de ses accès
    const addSales = async (tx: DbOrTx) => {
      await tx.select().from(users).where(eq(users.id, junior.id)).for('update');
      await tx.insert(staffGrants).values({ userId: junior.id, relation: 'sales' });
      await enqueueTuples(tx, { writes: [{ user: userRef(junior.id), relation: 'sales', object: PLATFORM }] });
    };
    const res = await during(addSales, () => admin.a.put(`/api/admin/staff/${junior.id}/access`).set('X-CSRF-Token', admin.csrf).send({ relations: ['staff', 'editor'], roleIds: [] }).then((r) => r));
    expect(res.status).toBe(204);
    await flushOutbox();
    expect((await db.select().from(staffGrants).where(eq(staffGrants.userId, junior.id))).map((g) => g.relation).sort()).toEqual(['editor', 'staff']);
    expect(await db.select().from(staffRoleMembers)).toHaveLength(0);
    expect(await check(junior.id, 'can_manage_leads', PLATFORM)).toBe(false);
  });
});
