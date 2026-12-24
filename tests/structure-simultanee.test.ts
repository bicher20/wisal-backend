import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { listings, memberships, organizations, users } from '../src/db/schema.js';
import { updateListingByStaff } from '../src/modules/admin-content/admin-content.service.js';
import { enqueueTuples, orgRef } from '../src/modules/authz/authz.service.js';
import { fga } from '../src/modules/authz/fga.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent, verrouTenu } from './helpers.js';

beforeEach(resetDb);
it('structure changée deux fois en même temps : OpenFGA ne garde que celle de la base (F5)', async () => {
  const boss = await staffAgent('sara@wisal.ma', 'super_admin');
  const ag = await registeredAgent();
  const [u] = await db.select().from(users).where(eq(users.email, ag.user.email as string));
  const orgs = await db.insert(organizations).values(['A', 'B', 'C'].map((n) => ({ name: `Structure ${n}`, type: 'cabinet', city: 'Casablanca' }) as never)).returning();
  await db.insert(memberships).values(orgs.map((o) => ({ userId: u!.id, organizationId: o.id, role: 'owner' }) as never));
  const [a, b, c] = orgs.map((o) => o.id) as [string, string, string];
  const [l] = await db.insert(listings).values({ rubric: 'immo', ownerId: u!.id, organizationId: a, transaction: 'rent', category: 'medical_floor', title: 'Plateau médical', slug: `p-${Date.now()}`, description: 'Plateau lumineux au 2e étage avec ascenseur.', city: 'Casablanca', status: 'draft', details: {} } as never).returning();
  await enqueueTuples(db, { writes: [{ user: orgRef(a), relation: 'organization', object: `listing:${l!.id}` }] });
  await flushOutbox();
  // Les deux lisent A, puis attendent la même ligne
  await verrouTenu(
    (k) => k.query('select 1 from listings where id = $1 for update', [l!.id]),
    () => Promise.all([updateListingByStaff(db, l!.id, {}, b, boss.id), updateListingByStaff(db, l!.id, {}, c, boss.id)]),
    undefined,
    2,
  );
  await flushOutbox();
  const [fin] = await db.select().from(listings).where(eq(listings.id, l!.id));
  const droits = ((await fga().read({ object: `listing:${l!.id}`, relation: 'organization' })).tuples ?? []).map((t) => t.key.user);
  expect(droits).toEqual([orgRef(fin!.organizationId!)]);
});
