import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { contentTrash, listingPromotions, listings, organizations } from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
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
