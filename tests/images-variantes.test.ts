/**
 * L-IMG-VARIANTES (22/12/2026) : variantes de largeur 480/960/1600 en WebP + AVIF pour les photos d'annonces et la
 * médiathèque, champ additif `variants`, suppression complète, reprise idempotente des photos déjà stockées.
 */
import { rm } from 'node:fs/promises';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { listingPhotos, listings, mediaAssets } from '../src/db/schema.js';
import { imageFileKeys, processImage, publicVariants, variantFileKeys, VARIANT_WIDTHS } from '../src/modules/uploads/images.js';
import { repriseVariantes } from '../src/modules/uploads/variantes.reprise.js';
import { storage } from '../src/shared/storage/storage.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table media_assets`);
});
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

/** Photo de test avec EXIF (copyright) : les variantes ne doivent jamais le recopier. */
const jpeg = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 120, g: 160, b: 190 } } })
    .withExif({ IFD0: { Copyright: 'test-exif' } })
    .jpeg()
    .toBuffer();
const OPTS = { quality: 80, thumbQuality: 75, maxPx: 1600, maxBytes: 10 * 1024 * 1024 };

async function read(key: string) {
  const chunks: Buffer[] = [];
  for await (const c of await storage.get('public', key)) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}
const keyOf = (url: string) => new URL(url).pathname.replace('/media/', '');

const listing = {
  transaction: 'rent',
  category: 'medical_floor',
  title: 'Plateau médical de 120 m² idéal cabinet dentaire',
  description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
  city: 'Casablanca',
  district: 'Maârif',
  addressPrivate: '12 rue Exemple',
  lat: 33.58712,
  lng: -7.63241,
  locationConfirmed: true,
  price: 18000,
  priceUnit: 'month',
  surfaceM2: 120,
  details: { floor: 2, elevator: true, roomsPossible: 3, waterAndDrainage: true, parking: false },
};

describe('encodage des variantes', () => {
  it('paysage 4000 × 3000 : 480 et 960 en WebP + AVIF, AVIF de la grande taille, sans agrandissement ni EXIF', async () => {
    const img = await processImage(await jpeg(4000, 3000), OPTS, { widths: true });
    expect(img.width).toBe(1600);
    // 1600 = largeur de la grande taille : pas de doublon, la grande taille sert de variante 1600
    expect(img.variantInfo).toEqual({ widths: [480, 960], avif: true });
    expect(img.variants.map((v) => v.file).sort()).toEqual(['-lg.avif', '-w480.avif', '-w480.webp', '-w960.avif', '-w960.webp']);
    for (const v of img.variants) {
      const m = await sharp(v.data).metadata();
      expect(m.width).toBe(v.w);
      expect(m.height).toBe(v.h);
      expect(Math.abs(v.w / v.h - 4 / 3)).toBeLessThan(0.01);
      expect(m.format).toBe(v.format === 'webp' ? 'webp' : 'heif');
      expect(m.exif).toBeUndefined();
      expect(m.xmp).toBeUndefined();
    }
    expect((await sharp(img.large).metadata()).exif).toBeUndefined();
    // Vignette et grande taille inchangées
    expect(await sharp(img.small).metadata()).toMatchObject({ width: 480, height: 360, format: 'webp' });
  });

  it('grande taille plus large que 1600 (réglage maxPx) : variante 1600 écrite ; image étroite : aucune largeur au-dessus', async () => {
    const wide = await processImage(await jpeg(3000, 1500), { ...OPTS, maxPx: 2400 }, { widths: true });
    expect(wide.width).toBe(2400);
    expect(wide.variantInfo.widths).toEqual([...VARIANT_WIDTHS]);
    const narrow = await processImage(await jpeg(700, 900), OPTS, { widths: true });
    expect(narrow.width).toBe(700);
    expect(narrow.variantInfo.widths).toEqual([480]);
  });

  it('sans `widths` (autres rubriques) : comportement antérieur, aucune variante', async () => {
    const img = await processImage(await jpeg(1200, 900), OPTS);
    expect(img.variants).toEqual([]);
  });

  it('adresses publiques : de la plus petite à la plus grande, AVIF avant WebP, photo antérieure → liste vide', () => {
    const url = (k: string) => `https://m.test/${k}`;
    expect(publicVariants('a/b', null, 1600, url)).toEqual([]);
    expect(publicVariants('a/b', { widths: [480, 960], avif: true }, 1600, url, '?v=2')).toEqual([
      { w: 480, url: 'https://m.test/a/b-w480.avif?v=2', type: 'image/avif' },
      { w: 480, url: 'https://m.test/a/b-w480.webp?v=2', type: 'image/webp' },
      { w: 960, url: 'https://m.test/a/b-w960.avif?v=2', type: 'image/avif' },
      { w: 960, url: 'https://m.test/a/b-w960.webp?v=2', type: 'image/webp' },
      { w: 1600, url: 'https://m.test/a/b-lg.avif?v=2', type: 'image/avif' },
      { w: 1600, url: 'https://m.test/a/b-lg.webp?v=2', type: 'image/webp' },
    ]);
    expect(imageFileKeys('k')).toEqual(expect.arrayContaining(['k-lg.webp', 'k-sm.webp', 'k-lg.avif', 'k-w480.webp', 'k-w960.avif', 'k-w1600.webp', 'k-w1600.avif']));
    expect(variantFileKeys('k')).not.toContain('k-lg.webp');
    expect(variantFileKeys('k')).not.toContain('k-sm.webp');
  });
});

describe('photos d’annonces', () => {
  it('envoi : fichiers écrits, `variants` additif dans la fiche et la carte, champs existants inchangés ; suppression : tout est effacé', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const created = await owner.post('/api/immo/my-listings', listing);
    await owner.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(4000, 3000), 'grand.jpg').expect(201);
    const [row] = await db.select().from(listings);
    const detail = await owner.a.get(`/api/immo/listings/${row!.slug}`).expect(200);
    const photo = detail.body.photos[0];
    // Rétrocompatibilité : mêmes champs qu'avant, mêmes adresses
    expect(photo).toMatchObject({ id: expect.any(String), width: 1600, height: 1200 });
    expect(photo.large).toMatch(/-lg\.webp$/);
    expect(photo.small).toMatch(/-sm\.webp$/);
    expect(photo.variants.map((v: { w: number; type: string }) => `${v.w}:${v.type}`)).toEqual(['480:image/avif', '480:image/webp', '960:image/avif', '960:image/webp', '1600:image/avif', '1600:image/webp']);
    expect(photo.variants.at(-1).url).toBe(photo.large);
    for (const v of photo.variants as { w: number; url: string }[]) {
      const m = await sharp(await read(keyOf(v.url))).metadata();
      expect(m.width).toBe(v.w);
      expect(m.exif).toBeUndefined();
    }

    const [p] = await db.select().from(listingPhotos);
    expect(p!.variants).toEqual({ widths: [480, 960], avif: true });
    await owner.a.delete(`/api/immo/my-listings/${created.body.id}/photos/${p!.id}`).set('X-CSRF-Token', owner.csrf).expect(204);
    for (const k of imageFileKeys(p!.storageKey)) expect(await storage.exists('public', k)).toBe(false);
  });

  it('photo antérieure (sans variantes) : réponse identique à avant + `variants: []`, carte avec `photoVariants: []`', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const created = await owner.post('/api/immo/my-listings', listing);
    await owner.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(1200, 900), 'p.jpg').expect(201);
    await owner.post(`/api/immo/my-listings/${created.body.id}/submit`).expect(200);
    await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'approve' }).expect(200);

    const withVariants = await owner.a.get('/api/immo/listings?city=Casablanca').expect(200);
    const card = withVariants.body.items[0];
    expect(card.photo).toMatch(/-sm\.webp$/);
    expect(card.photoVariants.length).toBeGreaterThan(0);

    await db.update(listingPhotos).set({ variants: null });
    const old = await owner.a.get('/api/immo/listings?city=Casablanca').expect(200);
    expect(old.body.items[0].photo).toBe(card.photo);
    expect(old.body.items[0].photoVariants).toEqual([]);
    const detail = await owner.a.get(`/api/immo/listings/${created.body.slug}`).expect(200);
    expect(Object.keys(detail.body.photos[0]).sort()).toEqual(['height', 'id', 'large', 'small', 'variants', 'width']);
    expect(detail.body.photos[0].variants).toEqual([]);
  });
});

describe('médiathèque', () => {
  const send = (ed: Awaited<ReturnType<typeof staffAgent>>, url: string, file: Buffer) => ed.a.post(url).set('X-CSRF-Token', ed.csrf).attach('file', file, 'photo.jpg');

  it('envoi, remplacement par une image plus étroite (anciennes variantes retirées), suppression complète', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const up = await send(ed, '/api/admin/mediatheque', await jpeg(2000, 1500)).expect(201);
    expect(up.body.large).toMatch(/-lg\.webp\?v=1$/);
    expect(up.body.variants.map((v: { w: number }) => v.w)).toEqual([480, 480, 960, 960, 1600, 1600]);
    expect(up.body.variants[0].url).toMatch(/-w480\.avif\?v=1$/);
    expect(await storage.exists('public', `${up.body.key}-w960.webp`)).toBe(true);

    const rep = await send(ed, `/api/admin/mediatheque/${up.body.id}/replace`, await jpeg(800, 600)).expect(200);
    expect(rep.body.variants.map((v: { w: number }) => v.w)).toEqual([480, 480, 800, 800]);
    expect(rep.body.variants[0].url).toMatch(/\?v=2$/);
    expect(await storage.exists('public', `${up.body.key}-w960.webp`)).toBe(false);

    await ed.a.delete(`/api/admin/mediatheque/${up.body.id}`).set('X-CSRF-Token', ed.csrf).expect(204);
    for (const k of imageFileKeys(up.body.key)) expect(await storage.exists('public', k)).toBe(false);
  });
});

describe('reprise des photos déjà stockées (scripts/images-variantes.ts)', () => {
  it('simulation sans écriture, puis application, puis second passage sans effet', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const created = await owner.post('/api/immo/my-listings', listing);
    await owner.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(4000, 3000), 'grand.jpg').expect(201);
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const media = await send2(ed, await jpeg(1200, 900));
    // État « avant le lot » : seulement -lg et -sm, colonne vide
    const [p] = await db.select().from(listingPhotos);
    for (const k of [...variantFileKeys(p!.storageKey), ...variantFileKeys(media.key)]) await storage.delete('public', k);
    await db.update(listingPhotos).set({ variants: null });
    await db.update(mediaAssets).set({ variants: null });
    const lgBefore = await read(`${p!.storageKey}-lg.webp`);

    const dry = await repriseVariantes(db, storage, { apply: false });
    expect(dry.listingPhotos).toMatchObject({ pending: 1, done: 1, missing: 0, failed: 0 });
    expect(dry.media).toMatchObject({ pending: 1, done: 1 });
    expect(await storage.exists('public', `${p!.storageKey}-w480.webp`)).toBe(false);
    expect((await db.select().from(listingPhotos))[0]!.variants).toBeNull();

    const run = await repriseVariantes(db, storage, { apply: true });
    expect(run.listingPhotos.done).toBe(1);
    expect(run.bytesWritten).toBeGreaterThan(0);
    expect((await db.select().from(listingPhotos))[0]!.variants).toEqual({ widths: [480, 960], avif: true });
    expect((await db.select().from(mediaAssets).where(eq(mediaAssets.key, media.key)))[0]!.variants).toEqual({ widths: [480, 960], avif: true });
    const m = await sharp(await read(`${p!.storageKey}-w960.webp`)).metadata();
    expect(m).toMatchObject({ width: 960, height: 720 });
    expect(m.exif).toBeUndefined();
    // Grande taille jamais touchée
    expect((await read(`${p!.storageKey}-lg.webp`)).equals(lgBefore)).toBe(true);

    const again = await repriseVariantes(db, storage, { apply: true });
    expect(again.listingPhotos).toMatchObject({ pending: 0, done: 0 });
    expect(again.media).toMatchObject({ pending: 0, done: 0 });
  });

  it('fichier -lg absent : compté « manquant », ligne laissée à null', async () => {
    const owner = await registeredAgent({ accountType: 'owner', organizationName: undefined, email: 'p@example.ma' });
    const created = await owner.post('/api/immo/my-listings', listing);
    await owner.a.post(`/api/immo/my-listings/${created.body.id}/photos`).set('X-CSRF-Token', owner.csrf).attach('photos', await jpeg(1200, 900), 'p.jpg').expect(201);
    const [p] = await db.select().from(listingPhotos);
    await db.update(listingPhotos).set({ variants: null });
    await storage.delete('public', `${p!.storageKey}-lg.webp`);
    const r = await repriseVariantes(db, storage, { apply: true });
    expect(r.listingPhotos).toMatchObject({ pending: 1, done: 0, missing: 1 });
    expect((await db.select().from(listingPhotos))[0]!.variants).toBeNull();
  });
});

async function send2(ed: Awaited<ReturnType<typeof staffAgent>>, file: Buffer) {
  const r = await ed.a.post('/api/admin/mediatheque').set('X-CSRF-Token', ed.csrf).attach('file', file, 'm.jpg').expect(201);
  return r.body as { id: string; key: string };
}
