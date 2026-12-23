import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { contentTrash, listingPromotions, listings, organizations } from '../src/db/schema.js';
import { purgeExpiredTrash, restoreListing } from '../src/modules/admin-content/admin-content.service.js';
import { endStalePromotions } from '../src/modules/promotions/promotions.service.js';
import { account, DAY, makeListing, reload } from './annonces.helpers.js';
import { resetDb, staffAgent } from './helpers.js';

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table content_trash`);
});

describe('« À la une » pendant une vérification (A15-5)', () => {
  it('annonce en vérification : la mise en avant achetée continue après l’approbation ; retirée ou refusée : terminée', async () => {
    const o = await account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });
    const promote = async (over: Partial<typeof listings.$inferInsert>) => {
      const l = await makeListing(o.id, over);
      const [p] = await db.insert(listingPromotions).values({ listingId: l.id, kind: 'sponsored', priority: 5, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 5 * DAY) }).returning();
      return { l, status: async () => (await db.select().from(listingPromotions).where(eq(listingPromotions.id, p!.id)))[0]!.status };
    };
    const review = await promote({ status: 'pending_review' });
    const reviewLong = await promote({ status: 'pending_review', expiresAt: new Date(Date.now() - DAY) });
    const archived = await promote({ status: 'archived' });
    const rejected = await promote({ status: 'rejected' });
    const expired = await promote({ expiresAt: new Date(Date.now() - DAY) });
    expect(await endStalePromotions(db)).toEqual({ expired: 0, unavailable: 3 });
    expect(await review.status()).toBe('active');
    expect(await reviewLong.status()).toBe('active');
    for (const x of [archived, rejected, expired]) expect(await x.status()).toBe('ended');
    // En vérification : pas affichée ; approuvée : de nouveau à la une
    expect((await o.get('/api/immo/listings')).body.featured).toHaveLength(0);
    await db.update(listings).set({ status: 'published' }).where(eq(listings.id, review.l.id));
    expect((await o.get('/api/immo/listings')).body.featured).toHaveLength(1);
  });
});

describe('corbeille de l’équipe (A01-5)', () => {
  it('l’annonceur, même vérifié, ne republie pas une annonce mise à la corbeille', async () => {
    const o = await account('agence@example.ma', { accountType: 'agency', organizationName: 'Agence Atlas' });
    const [org] = await db.update(organizations).set({ verificationStatus: 'approved' }).returning();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await makeListing(o.id, { organizationId: org!.id });
    await mod.a.delete(`/api/admin/content/listings/${l.id}`).set('X-CSRF-Token', mod.csrf).send({ reason: 'Annonce trompeuse' }).expect(200);
    const res = await o.post(`/api/immo/my-listings/${l.id}/republish`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('IN_TRASH');
    expect((await reload(l.id)).status).toBe('archived');
  });

  it('purge : une annonce de nouveau en ligne n’est jamais supprimée ; une annonce archivée l’est', async () => {
    const o = await account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });
    const live = await makeListing(o.id);
    const gone = await makeListing(o.id, { status: 'archived' });
    for (const l of [live, gone]) await db.insert(contentTrash).values({ targetType: 'listing', targetId: l.id, rubric: 'immo', title: l.title, previousStatus: 'published', snapshot: {}, deletedById: o.id, purgeAfter: new Date(Date.now() - DAY) });
    expect(await purgeExpiredTrash(db)).toEqual({ purged: 1, kept: 1 });
    expect((await reload(live.id)).status).toBe('published');
    expect(await reload(gone.id)).toBeUndefined();
  });

  it('annonce restaurée (archivée) pendant la purge : conservée', async () => {
    const o = await account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });
    const l = await makeListing(o.id, { status: 'archived' });
    await db.insert(contentTrash).values({ targetType: 'listing', targetId: l.id, rubric: 'immo', title: l.title, previousStatus: 'archived', snapshot: {}, deletedById: o.id, purgeAfter: new Date(Date.now() - DAY) });
    let purge!: ReturnType<typeof purgeExpiredTrash>;
    await db.transaction(async (tx) => {
      await tx.select().from(listings).where(eq(listings.id, l.id)).for('update');
      purge = purgeExpiredTrash(db);
      await new Promise((r) => setTimeout(r, 1500));
      await tx.delete(contentTrash);
    });
    expect(await purge).toEqual({ purged: 0, kept: 1 });
    expect((await reload(l.id)).status).toBe('archived');
  });
});

describe('purge et restauration simultanées (A01-5)', () => {
  it('la restauration attend la purge sans la bloquer, puis aboutit si l’annonce a été gardée', async () => {
    const o = await account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });
    const l = await makeListing(o.id, { status: 'archived' });
    await db.insert(contentTrash).values({ targetType: 'listing', targetId: l.id, rubric: 'immo', title: l.title, previousStatus: 'published', snapshot: {}, deletedById: o.id, purgeAfter: new Date(Date.now() + DAY) });
    let restored!: Promise<unknown>;
    // Même ordre que purgeListing : annonce, puis corbeille
    await db.transaction(async (tx) => {
      await tx.select().from(listings).where(eq(listings.id, l.id)).for('update');
      restored = restoreListing(db, l.id, o.id).catch((e: unknown) => e);
      await new Promise((r) => setTimeout(r, 1500));
      await tx.execute(sql`set local lock_timeout = '2s'`);
      expect(await tx.select().from(contentTrash).for('update')).toHaveLength(1);
    });
    expect(await restored).toMatchObject({ status: 'published' });
    expect(await db.select().from(contentTrash)).toHaveLength(0);
  });
});
