import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { listings, users } from '../src/db/schema.js';
import { env } from '../src/config/env.js';
import { runListingLifecycle } from '../src/modules/listings/listings.service.js';
import { endStalePromotions } from '../src/modules/promotions/promotions.service.js';
import { listingTags, revalidationRequests } from '../src/shared/revalidate.js';
import request from 'supertest';
import { app, registeredAgent, resetDb, staffAgent } from './helpers.js';

/**
 * #41 : une mise en avant mise en pause / arrêtée / supprimée, ou une annonce retirée / expirée / archivée,
 * déclenche la revalidation immédiate du cache du site (même mécanisme que le CMS).
 */
const saved = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
const configure = () => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
};
const requested = () => revalidationRequests.flat();

beforeEach(async () => {
  await resetDb();
  revalidationRequests.length = 0;
  configure();
});
afterEach(() => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = saved.u;
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = saved.t;
});

let n = 0;
async function makeListing(ownerId: string, over: Partial<typeof listings.$inferInsert> = {}) {
  n += 1;
  const [l] = await db
    .insert(listings)
    .values({
      rubric: 'immo',
      transaction: 'rent',
      category: 'medical_floor',
      status: 'published',
      title: `Local ${n}`,
      slug: `local-reval-${n}`,
      description: 'Local pour cabinet dentaire, test.',
      city: 'Casablanca',
      price: 10000,
      priceUnit: 'month',
      ownerId,
      publishedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 24 * 3600_000),
      ...over,
    })
    .returning();
  return l!;
}

async function owner() {
  const ag = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: `p${Date.now()}${n}@example.ma` });
  const [u] = await db.select().from(users).where(eq(users.email, ag.user.email as string));
  return { ag, u: u! };
}

describe('étiquettes de cache des annonces', () => {
  it('recherche de la rubrique (avec l’encart À la une), fiche et plan du site ; rien pour une rubrique sans pages', () => {
    expect(listingTags([{ rubric: 'immo', slug: 'local-a' }])).toEqual(['immo-listings', 'immo-listing-local-a', 'sitemap']);
    expect(listingTags([{ rubric: 'transfer', slug: 'cab' }, { rubric: 'career', slug: 'job' }])).toEqual(['transfer-listings', 'transfer-listing-cab', 'career-jobs', 'career-job-job', 'sitemap']);
    expect(listingTags([{ rubric: 'finance', slug: 'x' }])).toEqual([]);
  });
});

describe('revalidation immédiate du site', () => {
  it('mise en avant : création, pause, arrêt et suppression', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { u } = await owner();
    const l = await makeListing(u.id);
    const end = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const p = (await sales.post('/api/admin/promotions', { listingId: l.id, kind: 'sponsored', priority: 3, endsAt: end })).body;
    expect(requested()).toContain('immo-listings');
    revalidationRequests.length = 0;
    await sales.a.patch(`/api/admin/promotions/${p.id}`).set('X-CSRF-Token', sales.csrf).send({ status: 'paused' }).expect(200);
    expect(requested()).toEqual(expect.arrayContaining(['immo-listings', `immo-listing-${l.slug}`]));
    revalidationRequests.length = 0;
    await sales.a.patch(`/api/admin/promotions/${p.id}`).set('X-CSRF-Token', sales.csrf).send({ status: 'ended' }).expect(200);
    expect(requested()).toContain('immo-listings');
    revalidationRequests.length = 0;
    await sales.a.delete(`/api/admin/promotions/${p.id}`).set('X-CSRF-Token', sales.csrf).expect(204);
    expect(requested()).toContain('immo-listings');
  });

  it('fin automatique d’une mise en avant (annonce plus en ligne) et expiration des annonces', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const { u } = await owner();
    const l = await makeListing(u.id);
    const end = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    await sales.post('/api/admin/promotions', { listingId: l.id, kind: 'editorial', priority: 3, endsAt: end }).expect(201);
    await db.update(listings).set({ status: 'archived' }).where(eq(listings.id, l.id));
    revalidationRequests.length = 0;
    expect(await endStalePromotions(db)).toMatchObject({ unavailable: 1 });
    expect(requested()).toContain(`immo-listing-${l.slug}`);

    const old = await makeListing(u.id, { rubric: 'transfer', slug: 'cabinet-expire', expiresAt: new Date(Date.now() - 1000) });
    revalidationRequests.length = 0;
    await runListingLifecycle(db);
    expect(requested()).toEqual(expect.arrayContaining(['transfer-listings', `transfer-listing-${old.slug}`]));
  });

  it('annonce retirée par son annonceur ; brouillon archivé : rien à revalider', async () => {
    const { ag, u } = await owner();
    const l = await makeListing(u.id);
    await ag.post(`/api/immo/my-listings/${l.id}/archive`, {}).expect(200);
    expect(requested()).toEqual(expect.arrayContaining(['immo-listings', `immo-listing-${l.slug}`, 'sitemap']));
    const draft = await makeListing(u.id, { status: 'draft' });
    revalidationRequests.length = 0;
    await ag.post(`/api/immo/my-listings/${draft.id}/archive`, {}).expect(200);
    expect(requested()).toEqual([]);
  });

  it('sans SITE_REVALIDATE_URL / REVALIDATE_TOKEN : rien n’est demandé', async () => {
    (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = undefined;
    const { ag, u } = await owner();
    const l = await makeListing(u.id);
    await ag.post(`/api/immo/my-listings/${l.id}/archive`, {}).expect(200);
    expect(requested()).toEqual([]);
  });
});

describe('sonde d’existence du proxy du site (#42)', () => {
  it('répond 200 / 404 comme le détail public, sans compter de vue', async () => {
    const { u } = await owner();
    const l = await makeListing(u.id);
    await request(app).get(`/api/immo/listings/${l.slug}`).set('X-Wisal-Probe', '1').expect(200);
    await request(app).get('/api/immo/listings/inconnue').set('X-Wisal-Probe', '1').expect(404);
    expect((await db.select().from(listings).where(eq(listings.id, l.id)))[0]!.viewsCount).toBe(0);
    await request(app).get(`/api/immo/listings/${l.slug}`).expect(200);
    expect((await db.select().from(listings).where(eq(listings.id, l.id)))[0]!.viewsCount).toBe(1);
  });
});
