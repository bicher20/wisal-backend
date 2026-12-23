import { eq } from 'drizzle-orm';
import { rm } from 'node:fs/promises';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { equipCategories, listings, organizations, productPhotos, products } from '../src/db/schema.js';
import { revalidationRequests } from '../src/shared/revalidate.js';
import { account, DAY, makeListing, reload } from './annonces.helpers.js';
import { resetDb, staffAgent } from './helpers.js';

/** Modération : tout contenu modifié par l'annonceur est relu avant d'être (re)mis en ligne. */
const saved = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
const setSite = (u?: string, t?: string) => Object.assign(env, { SITE_REVALIDATE_URL: u, REVALIDATE_TOKEN: t });
beforeEach(async () => {
  await resetDb();
  revalidationRequests.length = 0;
  setSite('http://site.test/api/revalidate', 'r'.repeat(40));
});
afterAll(async () => {
  setSite(saved.u, saved.t);
  await rm('./storage-test', { recursive: true, force: true });
});
const requested = () => revalidationRequests.flat();
const owner = () => account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });

describe('photos ajoutées par l’annonceur (A01-4)', () => {
  it.each(['immo', 'transfer'] as const)('%s : annonce en ligne renvoyée en vérification ; suppression et ordre : revalidation seule', async (rubric) => {
    const o = rubric === 'immo' ? await owner() : await account('cedant@example.ma');
    const l = await makeListing(o.id, { rubric });
    const up = await o.photo(`/api/${rubric}/my-listings/${l.id}/photos`);
    expect(up.status).toBe(201);
    expect(up.body.status).toBe('pending_review');
    expect((await reload(l.id)).status).toBe('pending_review');
    expect(requested()).toContain(`${rubric}-listing-${l.slug}`);

    await db.update(listings).set({ status: 'published' }).where(eq(listings.id, l.id));
    revalidationRequests.length = 0;
    const photoId = up.body.items[0].id as string;
    await o.post(`/api/${rubric}/my-listings/${l.id}/photos/order`, { ids: [photoId] }).expect(204);
    expect(requested()).toContain(`${rubric}-listing-${l.slug}`);
    revalidationRequests.length = 0;
    expect((await o.send('delete', `/api/${rubric}/my-listings/${l.id}/photos/${photoId}`)).status).toBe(204);
    expect(requested()).toContain(`${rubric}-listing-${l.slug}`);
    expect((await reload(l.id)).status).toBe('published');
  });

  it('structure approuvée, équipe Wisal et brouillon : statut inchangé', async () => {
    const o = await account('agence@example.ma', { accountType: 'agency', organizationName: 'Agence Atlas' });
    const [org] = await db.update(organizations).set({ verificationStatus: 'approved' }).returning();
    const trusted = await makeListing(o.id, { organizationId: org!.id });
    expect((await o.photo(`/api/immo/my-listings/${trusted.id}/photos`)).body.status).toBe('published');
    expect(requested()).toContain(`immo-listing-${trusted.slug}`);
    const draft = await makeListing(o.id, { status: 'draft' });
    expect((await o.photo(`/api/immo/my-listings/${draft.id}/photos`)).body.status).toBe('draft');

    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const other = await makeListing(o.id);
    const { jpeg } = await import('./annonces.helpers.js');
    await mod.a.post(`/api/admin/content/listings/${other.id}/photos`).set('X-CSRF-Token', mod.csrf).attach('photos', await jpeg(), 'p.jpg').expect(201);
    expect((await reload(other.id)).status).toBe('published');
  });

  it('annonce expirée : la photo ajoutée est vérifiée avant toute prolongation', async () => {
    const o = await owner();
    const l = await makeListing(o.id, { status: 'expired', expiresAt: new Date(Date.now() - DAY) });
    expect((await o.photo(`/api/immo/my-listings/${l.id}/photos`)).body.status).toBe('pending_review');
    expect((await o.post(`/api/immo/my-listings/${l.id}/renew`)).status).toBe(409);
  });
});

describe('photos d’une revente (A02-11)', () => {
  it('ajout ou suppression sur une revente publiée : en vérification, sans le badge', async () => {
    const o = await account('praticien@example.ma');
    const [cat] = await db.select().from(equipCategories).limit(1);
    const [p] = await db.insert(products).values({ name: 'Autoclave B', slug: 'autoclave-b-test', categoryId: cat!.id, sellerType: 'practitioner', sellerId: o.id, status: 'published', verifiedByWisal: true, priceMode: 'shown', basePrice: 9000 }).returning();
    const state = async () => (await db.select({ status: products.status, v: products.verifiedByWisal }).from(products).where(eq(products.id, p!.id)))[0];
    const up = await o.photo(`/api/equip/my-resales/${p!.id}/photos`);
    expect(up.status).toBe(201);
    expect(up.body.status).toBe('pending_review');
    expect(await state()).toEqual({ status: 'pending_review', v: false });
    await db.update(products).set({ status: 'published', verifiedByWisal: true });
    const [ph] = await db.select().from(productPhotos);
    expect((await o.send('delete', `/api/equip/my-resales/${p!.id}/photos/${ph!.id}`)).status).toBe(204);
    expect(await state()).toEqual({ status: 'pending_review', v: false });
    // Brouillon : rien ne change
    await db.update(products).set({ status: 'draft' });
    expect((await o.photo(`/api/equip/my-resales/${p!.id}/photos`)).body.status).toBe('draft');
  });
});

describe('annonce expirée puis modifiée (A01-3, A15-7)', () => {
  const NEW = { title: 'Nouveau titre jamais relu par l’équipe' };
  it.each(['immo', 'transfer', 'career'] as const)('%s : repasse en vérification, prolongation refusée ; non modifiée : prolongée', async (rubric) => {
    const o = await account('o@example.ma');
    const base = rubric === 'career' ? '/api/career/my-jobs' : `/api/${rubric}/my-listings`;
    const expired = { rubric, status: 'expired' as const, expiresAt: new Date(Date.now() - DAY) };
    const l = await makeListing(o.id, expired);
    const patched = await o.send('patch', `${base}/${l.id}`, NEW);
    expect(patched.body.status).toBe('pending_review');
    expect((await o.post(`${base}/${l.id}/renew`)).status).toBe(409);
    expect((await reload(l.id)).status).toBe('pending_review');
    const same = await makeListing(o.id, expired);
    expect((await o.post(`${base}/${same.id}/renew`)).status).toBe(200);
    expect((await reload(same.id)).status).toBe('published');
  });

  it('prolongation avec une annonce lue avant sa mise en vérification ou son retrait : 409, statut inchangé', async () => {
    const { renewListing } = await import('../src/modules/listings/listings.service.js');
    const o = await owner();
    for (const status of ['pending_review', 'archived'] as const) {
      const old = await makeListing(o.id);
      await db.update(listings).set({ status }).where(eq(listings.id, old.id));
      await expect(renewListing(db, old, o.id)).rejects.toMatchObject({ status: 409, code: 'INVALID_STATUS' });
      expect((await reload(old.id)).status).toBe(status);
    }
  });

  it('modification envoyée pendant l’approbation : relue elle aussi', async () => {
    const { updateListing } = await import('../src/modules/listings/listings.service.js');
    const o = await owner();
    const old = await makeListing(o.id, { status: 'pending_review' });
    await db.update(listings).set({ status: 'published' }).where(eq(listings.id, old.id));
    expect((await updateListing(db, old, NEW, o.id)).status).toBe('pending_review');
  });
});

describe('décision sur la version affichée (A01-10)', () => {
  it('annonce ou photos modifiées depuis la lecture : 409, toujours en attente ; version à jour ou absente : acceptée', async () => {
    const o = await owner();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const l = await makeListing(o.id, { status: 'pending_review' });
    const read = async () => (await mod.get('/api/admin/moderation/listings')).body.items.find((i: { id: string }) => i.id === l.id).updatedAt as string;
    const decide = (updatedAt?: string) => mod.post(`/api/admin/moderation/listings/${l.id}/decision`, { decision: 'approve', ...(updatedAt ? { updatedAt } : {}) });
    const seen = await read();
    await o.send('patch', `/api/immo/my-listings/${l.id}`, { title: 'Un autre titre pour cette annonce' }).expect(200);
    const stale = await decide(seen);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('LISTING_CHANGED');
    expect((await reload(l.id)).status).toBe('pending_review');
    const seen2 = await read();
    await o.photo(`/api/immo/my-listings/${l.id}/photos`);
    expect((await decide(seen2)).status).toBe(409);
    expect((await decide(await read())).status).toBe(200);
    // Ancien admin : sans version
    await db.update(listings).set({ status: 'pending_review' }).where(eq(listings.id, l.id));
    expect((await decide()).status).toBe(200);
  });
});

describe('adresse d’une cession (A01-9)', () => {
  it('titre ou ville corrigés : nouvelle adresse sans l’ancien nom, ancienne et nouvelle revalidées ; Immo inchangé', async () => {
    const o = await account('cedant@example.ma');
    const l = await makeListing(o.id, { rubric: 'transfer', title: 'Cabinet Dr Secret à céder', slug: 'cabinet-dr-secret-a-ceder-abc234' });
    const res = await o.send('patch', `/api/transfer/my-listings/${l.id}`, { title: 'Cabinet d’omnipratique à céder' });
    expect(res.status).toBe(200);
    const u = await reload(l.id);
    expect(u.slug).toMatch(/^cabinet-domnipratique-a-ceder-casablanca-[a-z2-9]{6}$/);
    expect(res.body.slug).toBe(u.slug);
    expect(requested()).toEqual(expect.arrayContaining([`transfer-listing-${l.slug}`, `transfer-listing-${u.slug}`]));
    // Sans changement de titre ni de ville : même adresse
    await o.send('patch', `/api/transfer/my-listings/${l.id}`, { title: u.title, details: { chairs: 4 } }).expect(200);
    expect((await reload(l.id)).slug).toBe(u.slug);
    const immo = await makeListing(o.id);
    await o.send('patch', `/api/immo/my-listings/${immo.id}`, { title: 'Un autre titre pour ce local' }).expect(200);
    expect((await reload(immo.id)).slug).toBe(immo.slug);
  });
});

describe('date de modification (A08-5)', () => {
  it('une visite ou un contact n’est pas une modification', async () => {
    const o = await owner();
    const v = await account('visiteur@example.ma');
    const at = new Date('2026-01-01T10:00:00Z');
    const l = await makeListing(o.id);
    await db.update(listings).set({ updatedAt: at }).where(eq(listings.id, l.id));
    await v.get(`/api/immo/listings/${l.slug}`).expect(200);
    await v.post(`/api/immo/listings/${l.id}/contact`, { message: 'Bonjour, ce local est-il disponible ?' }).expect(201);
    expect(await reload(l.id)).toMatchObject({ viewsCount: 1, contactsCount: 1, updatedAt: at });
  });
});

describe('photo de revente jamais visible avant vérification (A02-11)', () => {
  it('ajout : la photo n’est enregistrée qu’avec le passage en vérification', async () => {
    const o = await account('praticien@example.ma');
    const [cat] = await db.select().from(equipCategories).limit(1);
    const [p] = await db.insert(products).values({ name: 'Autoclave B', slug: 'autoclave-b-test', categoryId: cat!.id, sellerType: 'practitioner', sellerId: o.id, status: 'published', verifiedByWisal: true, priceMode: 'shown', basePrice: 9000 }).returning();
    let up!: Promise<{ status: number; body: { status: string } }>;
    // Le passage en vérification attend (produit verrouillé) : la photo ne doit pas être déjà visible
    await db.transaction(async (tx) => {
      await tx.select().from(products).where(eq(products.id, p!.id)).for('no key update');
      up = Promise.resolve(o.photo(`/api/equip/my-resales/${p!.id}/photos`));
      await new Promise((r) => setTimeout(r, 3000));
      expect(await db.select().from(productPhotos)).toHaveLength(0);
    });
    const res = await up;
    expect([res.status, res.body.status]).toEqual([201, 'pending_review']);
    expect(await db.select().from(productPhotos)).toHaveLength(1);
  });
});

describe('adresse d’une cession corrigée par l’équipe (A01-9)', () => {
  it('titre corrigé : nouvelle adresse sans l’ancien nom, ancienne et nouvelle revalidées ; Immo et autre champ : inchangée', async () => {
    const o = await account('cedant@example.ma');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const patch = (id: string, body: object) => mod.a.patch(`/api/admin/content/listings/${id}`).set('X-CSRF-Token', mod.csrf).send({ data: body }).expect(200);
    const l = await makeListing(o.id, { rubric: 'transfer', title: 'Cabinet Dr Secret à céder', slug: 'cabinet-dr-secret-a-ceder-abc234' });
    await patch(l.id, { title: 'Cabinet d’omnipratique à céder' });
    const u = await reload(l.id);
    expect(u.slug).toMatch(/^cabinet-domnipratique-a-ceder-casablanca-[a-z2-9]{6}$/);
    expect(requested()).toEqual(expect.arrayContaining([`transfer-listing-${l.slug}`, `transfer-listing-${u.slug}`]));
    await patch(l.id, { price: 900_000 });
    expect((await reload(l.id)).slug).toBe(u.slug);
    const immo = await makeListing(o.id);
    await patch(immo.id, { title: 'Un autre titre pour ce local' });
    expect((await reload(immo.id)).slug).toBe(immo.slug);
  });
});
