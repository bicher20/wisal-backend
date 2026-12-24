/** Reprise du stockage (A11-15) : fichiers et base toujours d'accord, même après une interruption. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { documents, mediaAssets } from '../../src/db/schema.js';
import { reprise } from '../../src/modules/stockage/stockage.reprise.js';
import { encodeVariants, putImage } from '../../src/modules/uploads/images.js';
import { LocalStorageDriver } from '../../src/shared/storage/storage.js';
import { resetDb } from '../helpers.js';

let racine = '';
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table media_assets`);
  racine = await mkdtemp(path.join(tmpdir(), 'wisal-reprise-b4-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(racine, { recursive: true, force: true });
});
const image = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } });

it('photo réduite : largeur, variantes et version en base égales aux fichiers, même après une interruption', async () => {
  const store = new LocalStorageDriver(racine);
  const key = `cms/${randomUUID()}`;
  const avant = await encodeVariants(sharp(await image(2400, 1800).png().toBuffer()), { quality: 80, thumbQuality: 75, maxPx: 2400 }, { widths: true });
  await putImage(store, key, avant);
  await db.insert(mediaAssets).values({ key, kind: 'image', width: 2400, height: 1800, bytes: avant.large.length, variants: avant.variantInfo });
  // Interruption juste après l'écriture de la grande taille
  const put = LocalStorageDriver.prototype.put;
  let n = 0;
  vi.spyOn(LocalStorageDriver.prototype, 'put').mockImplementation(function (this: LocalStorageDriver, ...a) {
    if (++n > 1) throw new Error('arrêt');
    return put.apply(this, a);
  });
  await reprise(db, { root: racine, apply: true });
  vi.restoreAllMocks();
  await reprise(db, { root: racine, apply: true });
  const [m] = await db.select().from(mediaAssets).where(eq(mediaAssets.key, key));
  const lg = await sharp(await readFile(path.join(racine, 'public', `${key}-lg.webp`))).metadata();
  expect({ width: m!.width, height: m!.height }).toEqual({ width: lg.width, height: lg.height });
  expect(lg.width).toBe(1600);
  expect(m!.version).toBe(2);
  expect(m!.variants!.widths).toEqual([480, 960]);
  const fichiers = (await readdir(path.join(racine, 'public', 'cms'))).map((f) => f.slice(key.length - 4)).sort();
  expect(fichiers).toEqual(['-lg.avif', '-lg.webp', '-sm.webp', '-w480.avif', '-w480.webp', '-w960.avif', '-w960.webp']);
  expect((await reprise(db, { root: racine, apply: true })).changes).toBe(0);
});

it('document : interruption entre le fichier et la base, puis reprise → taille enregistrée = taille réelle', async () => {
  const contenu = await image(400, 300).png({ compressionLevel: 0 }).toBuffer();
  const cle = `data_room/${randomUUID()}/${randomUUID()}.png`;
  await mkdir(path.dirname(path.join(racine, 'private', cle)), { recursive: true });
  await writeFile(path.join(racine, 'private', cle), contenu);
  await db.insert(documents).values({ contextType: 'data_room', contextId: randomUUID(), storageKey: cle, filename: 'plan.png', mime: 'image/png', sizeBytes: contenu.length, sha256: createHash('sha256').update(contenu).digest('hex'), uploadedById: randomUUID() });
  const put = LocalStorageDriver.prototype.put;
  vi.spyOn(LocalStorageDriver.prototype, 'put').mockImplementation(async function (this: LocalStorageDriver, ...a) {
    await put.apply(this, a);
    throw new Error('arrêt');
  });
  await expect(reprise(db, { root: racine, apply: true })).rejects.toThrow('arrêt');
  vi.restoreAllMocks();
  const verifier = async () => {
    const [d] = await db.select().from(documents);
    expect((await stat(path.join(racine, 'private', d!.storageKey))).size).toBe(d!.sizeBytes);
    return d!;
  };
  await verifier();
  await reprise(db, { root: racine, apply: true });
  const d = await verifier();
  expect(d.storedBytes).toBe(d.sizeBytes);
  expect(d.sizeBytes).toBeLessThan(contenu.length);
});
