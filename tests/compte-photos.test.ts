import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, equipCategories, labProfilePhotos, listingPhotos, listings, organizations, productPhotos, products, proPhotos, proProfiles, users } from '../src/db/schema.js';
import { resumeErasures } from '../src/modules/account/account.erasure.js';
import { imageFileKeys, processImage, putImage } from '../src/modules/uploads/images.js';
import { storage } from '../src/shared/storage/storage.js';
import { joinOrg, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Photos publiques d'un compte supprimé : effacées avec lui, fichiers compris (CONF-06, décision du 26/12/2026). */
beforeEach(async () => {
  vi.restoreAllMocks();
  await resetDb();
});
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const supprimer = (ag: Ag) => ag.a.delete('/api/account').set('X-CSRF-Token', ag.csrf).send({ password: ag.user.password, confirm: 'SUPPRIMER' }).expect(204);
const presents = async (key: string) => (await Promise.all(imageFileKeys(key).map((k) => storage.exists('public', k)))).filter(Boolean).length;
async function photo(dossier: string) {
  const key = `${dossier}/${randomUUID()}`;
  await putImage(storage, key, await processImage(await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#cde' } }).jpeg().toBuffer(), undefined, { widths: true }));
  expect(await presents(key)).toBeGreaterThan(2);
  return { storageKey: key, width: 1200, height: 800 };
}
const annonce = async (ownerId: string, over: Partial<typeof listings.$inferInsert> = {}) =>
  (await db.insert(listings).values({ rubric: 'immo', transaction: 'rent', category: 'office', status: 'published', title: 'Local', slug: `local-${randomUUID().slice(0, 8)}`, description: 'd', city: 'Rabat', ownerId, ...over } as typeof listings.$inferInsert).returning())[0]!;
const revente = async (sellerId: string) => {
  const [cat] = await db.select().from(equipCategories).limit(1);
  return (await db.insert(products).values({ name: 'Fauteuil', slug: `fauteuil-${randomUUID().slice(0, 8)}`, categoryId: cat!.id, sellerType: 'practitioner', sellerId, status: 'published', priceMode: 'shown', basePrice: 9000 }).returning())[0]!;
};

/** Un praticien seul dans sa structure : annonce, revente, fiches de laboratoire et de professionnel, une photo chacune. */
async function scene() {
  const ag = await registeredAgent();
  const id = await userId('dr.amal@example.ma');
  const orgId = (await db.select().from(organizations))[0]!.id;
  const [l, r] = [await annonce(id), await revente(id)];
  const [f] = await db.insert(proProfiles).values({ organizationId: orgId, slug: 'atelier', rubrics: ['design'], headline: 'h', status: 'published' }).returning();
  const p = { annonce: await photo('listings'), revente: await photo('products'), labo: await photo('lab'), pro: await photo('pros') };
  await db.insert(listingPhotos).values({ ...p.annonce, listingId: l.id });
  await db.insert(productPhotos).values({ ...p.revente, productId: r.id });
  await db.insert(labProfilePhotos).values({ ...p.labo, organizationId: orgId });
  await db.insert(proPhotos).values({ ...p.pro, profileId: f!.id });
  return { ag, id, orgId, l, r, cles: Object.values(p).map((x) => x.storageKey), p };
}
const restants = async (cles: string[]) => Promise.all(cles.map(presents));
const lignes = async () => (await db.select().from(listingPhotos)).length + (await db.select().from(productPhotos)).length + (await db.select().from(labProfilePhotos)).length + (await db.select().from(proPhotos)).length;

describe('compte supprimé : ses photos publiques', () => {
  it('toutes les tailles effacées du disque ; la revente quitte le site ; les photos des autres restent', async () => {
    const s = await scene();
    await registeredAgent({ email: 'autre@example.ma', organizationName: 'Autre cabinet' });
    const autre = await photo('listings');
    await db.insert(listingPhotos).values({ ...autre, listingId: (await annonce(await userId('autre@example.ma'))).id });
    await supprimer(s.ag);
    expect(await restants(s.cles)).toEqual([0, 0, 0, 0]);
    expect(await lignes()).toBe(1);
    expect(await presents(autre.storageKey)).toBeGreaterThan(2);
    expect((await db.select().from(products).where(eq(products.id, s.r.id)))[0]!.status).toBe('archived');
    expect((await s.ag.a.get('/api/equip/products')).body.items).toEqual([]);
  });

  it('structure qui garde quelqu’un : ses annonces et ses fiches gardent leurs photos', async () => {
    const s = await scene();
    const lina = await registeredAgent({ email: 'lina@example.ma', accountType: 'candidate', organizationName: undefined });
    await joinOrg(s.orgId, 'lina@example.ma', 'member');
    const deLaStructure = await photo('listings');
    const l = await annonce(await userId('lina@example.ma'), { organizationId: s.orgId });
    await db.insert(listingPhotos).values({ ...deLaStructure, listingId: l.id });
    await supprimer(lina);
    expect((await restants([...s.cles, deLaStructure.storageKey])).every((n) => n > 2)).toBe(true);
    expect((await db.select().from(listings).where(eq(listings.id, l.id)))[0]).toMatchObject({ ownerId: s.id, status: 'published' });
  });

  it('annonce en attente entre la personne et sa structure : photos gardées tant que la décision n’est pas prise', async () => {
    const s = await scene();
    await db.update(listings).set({ heldAt: new Date(), heldOrganizationId: s.orgId }).where(eq(listings.id, s.l.id));
    await supprimer(s.ag);
    expect(await restants(s.cles)).toEqual([expect.any(Number), 0, 0, 0]);
    expect(await presents(s.p.annonce.storageKey)).toBeGreaterThan(2);
    await db.update(listings).set({ heldAt: null, heldOrganizationId: null }).where(eq(listings.id, s.l.id));
    expect(await resumeErasures(db)).toMatchObject({ files: 1, accounts: 1, failed: 0 });
    expect(await presents(s.p.annonce.storageKey)).toBe(0);
  });

  it('annonce d’une structure quittée avant la mise en attente : photos gardées, l’équipe peut encore trancher', async () => {
    const s = await scene();
    const lina = await registeredAgent({ email: 'lina@example.ma', accountType: 'candidate', organizationName: undefined });
    const ph = await photo('listings');
    const l = await annonce(await userId('lina@example.ma'), { organizationId: s.orgId, status: 'archived' });
    await db.insert(listingPhotos).values({ ...ph, listingId: l.id });
    await supprimer(lina);
    await resumeErasures(db);
    expect(await presents(ph.storageKey)).toBeGreaterThan(2);
    expect(await resumeErasures(db)).toEqual({ files: 0, accounts: 0, failed: 0 });
  });

  it('annonce et revente dans la corbeille, compte supprimé, puis restaurées par l’équipe : jamais remises en ligne', async () => {
    const s = await scene();
    const chef = await staffAgent('sara@wisal.ma', 'super_admin');
    const { trashEquipProduct, restoreEquipProduct } = await import('../src/modules/admin-content/admin-content.catalog.js');
    const { restoreListing, trashListing } = await import('../src/modules/admin-content/admin-content.service.js');
    await trashEquipProduct(db, s.r.id, 'essai', chef.id);
    await trashListing(db, s.l.id, 'essai', chef.id);
    await supprimer(s.ag);
    expect((await restoreEquipProduct(db, s.r.id, chef.id)).status).toBe('archived');
    expect((await restoreListing(db, s.l.id, chef.id)).status).toBe('archived');
  });

  it('disque en panne pendant la suppression : le compte part, les fichiers sont repris la nuit, une seule fois', async () => {
    const s = await scene();
    const panne = vi.spyOn(storage, 'delete').mockRejectedValue(new Error('disque en lecture seule'));
    await supprimer(s.ag);
    panne.mockRestore();
    expect((await restants(s.cles)).every((n) => n > 2)).toBe(true);
    expect(await resumeErasures(db)).toMatchObject({ files: 4, failed: 0 });
    expect(await restants(s.cles)).toEqual([0, 0, 0, 0]);
    expect(await resumeErasures(db)).toEqual({ files: 0, accounts: 0, failed: 0 });
  });

  it('compte supprimé avant cette règle : repris la nuit ; ancienne liste du journal, sans photos, toujours lue', async () => {
    const s = await scene();
    await db.update(users).set({ deletionRequestedAt: new Date(), status: 'disabled' }).where(eq(users.id, s.id));
    await db.insert(auditLogs).values({ action: 'account.files_pending', targetType: 'user', targetId: s.id, meta: { keys: [] } });
    expect(await resumeErasures(db)).toMatchObject({ files: 4, accounts: 1, failed: 0 });
    expect(await restants(s.cles)).toEqual([0, 0, 0, 0]);
    expect((await db.select().from(products))[0]!.status).toBe('archived');
    expect(await resumeErasures(db)).toEqual({ files: 0, accounts: 0, failed: 0 });
  });
});
