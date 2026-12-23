/**
 * Stockage léger (docs/rubriques/stockage.md) : photos (WebP, métadonnées et GPS retirés, réglages), documents (PDF
 * optimisés et lisibles, PDF signé intact, scans sans GPS, 3D compressée sans perte), limites et messages, dédoublonnage,
 * cycle de vie (orphelins, corbeille, durée des candidatures, temporaires), reprise idempotente, réglages et droits.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import PDFKit from 'pdfkit';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../../src/config/env.js';
import { db } from '../../src/db/client.js';
import { candidateProfiles, contentTrash, documents, jobApplications, listings, mediaAssets, settings, users } from '../../src/db/schema.js';
import { putInTrash } from '../../src/modules/admin-content/admin-content.trash.js';
import { purgeFromTrash } from '../../src/modules/admin-content/admin-content.service.js';
import { deleteDocument, readDocument, signedLink, storeDocument } from '../../src/modules/documents/documents.service.js';
import { optimizeDocument } from '../../src/modules/documents/optimize.js';
import { setSetting } from '../../src/modules/settings/settings.service.js';
import { expireApplications, housekeeping, orphanDocuments, sweepTempFiles } from '../../src/modules/stockage/stockage.lifecycle.js';
import { reprise, stripWebpMetadata } from '../../src/modules/stockage/stockage.reprise.js';
import { processImage } from '../../src/modules/uploads/images.js';
import { storage } from '../../src/shared/storage/storage.js';
import { agent, registeredAgent, resetDb, staffAgent } from '../helpers.js';

beforeEach(resetDb);
const root = path.resolve(env.STORAGE_LOCAL_ROOT);
const D = 24 * 3600_000;
const DOC_OPTS = { compressPdf: true, pdfImageMaxPx: 2500, pdfJpegQuality: 80, optimizeImages: true, compress3d: true };

/** Photo « réaliste » (bruit + dégradés, comme un appareil photo) avec position GPS et appareil dans l'EXIF. */
async function photoWithGps(w = 3000, h = 2000) {
  const noise = await sharp({ create: { width: w, height: h, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).blur(1.2).raw().toBuffer();
  return sharp(noise, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 92 })
    .withExif({ IFD0: { Make: 'Telephone', Model: 'X1', Copyright: 'Salma' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '33/1 35/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '7/1 37/1 0/1' } })
    .toBuffer();
}

/** Morceaux d'un fichier WebP (identifiant → données) ; erreur si la structure est abîmée. */
function morceauxWebp(b: Buffer): Map<string, Buffer> {
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP' || b.readUInt32LE(4) + 8 !== b.length) throw new Error('WebP invalide');
  const out = new Map<string, Buffer>();
  for (let i = 12; i < b.length; ) {
    const taille = b.readUInt32LE(i + 4);
    const fin = i + 8 + taille;
    if (fin > b.length) throw new Error('Morceau WebP tronqué');
    out.set(b.toString('latin1', i, i + 4), b.subarray(i + 8, fin));
    i = fin + (taille % 2);
  }
  return out;
}

/** PDF de CV : texte + photo JPEG intégrée (option). */
function cvPdf(photo?: Buffer): Promise<Buffer> {
  return new Promise((resolve) => {
    const d = new PDFKit({ size: 'A4' });
    const c: Buffer[] = [];
    d.on('data', (x: Buffer) => c.push(x));
    d.on('end', () => resolve(Buffer.concat(c)));
    d.fontSize(20).text('Curriculum vitae Salma Idrissi chirurgienne-dentiste');
    for (let i = 0; i < 30; i++) d.fontSize(10).text(`Experience ${i} : soins conservateurs et prothese a Casablanca.`);
    if (photo) d.image(photo, 400, 40, { width: 120 });
    d.end();
  });
}
const pdfText = (buf: Buffer) => {
  const f = path.join(tmpdir(), `wisal-test-${randomUUID()}.pdf`);
  return writeFile(f, buf).then(() => {
    try {
      return execFileSync('pdftotext', [f, '-']).toString();
    } finally {
      void rm(f, { force: true });
    }
  });
};

async function mkUser() {
  const [u] = await db
    .insert(users)
    .values({ email: `s-${randomUUID().slice(0, 8)}@exemple.ma`, passwordHash: 'x', firstName: 'Salma', lastName: 'Test', phone: '0612345678', accountType: 'practitioner', status: 'active', emailVerifiedAt: new Date(), referralCode: `R${randomUUID().slice(0, 8)}` })
    .returning();
  return u!;
}
async function mkListing(ownerId: string, over: Partial<typeof listings.$inferInsert> = {}) {
  const [l] = await db
    .insert(listings)
    .values({ rubric: 'transfer', transaction: 'cession', category: 'cabinet', title: 'Cabinet à céder', slug: `cab-${randomUUID().slice(0, 8)}`, description: 'Cabinet dentaire équipé, patientèle fidèle, centre-ville, deux fauteuils.', city: 'Rabat', ownerId, ...over })
    .returning();
  return l!;
}
const fileOf = (key: string) => path.join(root, 'private', key);
const exists = (key: string) => storage.exists('private', key);

// ======================================================================= Photos

describe('photos : WebP, métadonnées et GPS retirés, réglages', () => {
  it('réencode en WebP sans EXIF ni GPS, plus grand côté borné, original non conservé', async () => {
    const src = await photoWithGps();
    expect((await sharp(src).metadata()).exif).toBeDefined();
    const img = await processImage(src);
    for (const b of [img.large, img.small]) {
      const m = await sharp(b).metadata();
      expect(m.format).toBe('webp');
      expect(m.exif).toBeUndefined();
      expect(m.xmp).toBeUndefined();
      expect(m.icc).toBeUndefined();
    }
    // Lecture des morceaux du fichier (A11-17) : chercher « GPS » dans des données compressées échouait par hasard
    const temoin = morceauxWebp(await sharp(src).resize(1600).keepExif().withIccProfile('srgb').withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>').webp().toBuffer());
    expect([...temoin.keys()]).toEqual(expect.arrayContaining(['EXIF', 'ICCP', 'XMP ']));
    expect(temoin.get('EXIF')!.includes(Buffer.from('Telephone'))).toBe(true);
    const variantes = (await processImage(src, undefined, { widths: true })).variants.filter((v) => v.format === 'webp').map((v) => v.data);
    expect(variantes.length).toBeGreaterThan(0);
    for (const b of [img.large, img.small, ...variantes]) {
      const m = morceauxWebp(b);
      for (const id of ['EXIF', 'XMP ', 'ICCP']) expect(m.has(id)).toBe(false);
      expect((m.get('VP8X')?.[0] ?? 0) & 0x2c).toBe(0);
    }
    expect(Math.max(img.width, img.height)).toBe(1600);
    expect(img.large.length).toBeLessThan(src.length / 2);
    expect((await sharp(img.small).metadata()).width).toBe(480);
  });

  it('applique les réglages de l’admin (qualité, taille) et la limite de poids, avec un message clair', async () => {
    const boss = await mkUser();
    await setSetting(db, 'storage.images', { quality: 70, thumbQuality: 60, maxPx: 1000 }, boss.id);
    const src = await photoWithGps(2400, 1600);
    const img = await processImage(src);
    expect(img.width).toBe(1000);
    await setSetting(db, 'storage.limits', { imageMb: 1, documentMb: 25, cvMb: 5, labFileMb: 50, videoMb: 80 }, boss.id);
    await expect(processImage(Buffer.concat([src, Buffer.alloc(1024 * 1024)]))).rejects.toMatchObject({ code: 'FILE_TOO_LARGE', message: 'Image trop lourde (1 Mo maximum).' });
  });

  it('retire EXIF/XMP/ICC d’un WebP sans réencodage (pixels identiques)', async () => {
    const plain = await sharp({ create: { width: 500, height: 400, channels: 3, background: '#2a6' } }).webp({ quality: 80 }).toBuffer();
    const withMeta = await sharp(plain).withExif({ IFD3: { GPSLatitudeRef: 'N' } }).withIccProfile('srgb').webp({ quality: 80 }).toBuffer();
    const stripped = stripWebpMetadata(withMeta)!;
    expect(stripped).not.toBeNull();
    const m = await sharp(stripped).metadata();
    expect(m.exif).toBeUndefined();
    expect(m.icc).toBeUndefined();
    const [a, b] = await Promise.all([sharp(withMeta).raw().toBuffer(), sharp(stripped).raw().toBuffer()]);
    expect(a.equals(b)).toBe(true);
    expect(stripWebpMetadata(stripped)).toBeNull(); // idempotent
  });
});

// ======================================================================= Documents

describe('documents : optimisation sans perte de lisibilité', () => {
  it('PDF avec grande photo : nettement plus léger, texte extractible, même nombre de pages', async () => {
    const photo = await sharp(await photoWithGps(3200, 3200)).jpeg({ quality: 95 }).toBuffer();
    const pdf = await cvPdf(photo);
    const r = await optimizeDocument(pdf, 'pdf', DOC_OPTS);
    expect(r.changed).toBe(true);
    expect(r.data.length).toBeLessThan(pdf.length * 0.7);
    expect(await pdfText(r.data)).toContain('Curriculum vitae Salma Idrissi');
    expect((await PDFDocument.load(r.data)).getPageCount()).toBe((await PDFDocument.load(pdf)).getPageCount());
    // Linéarisé (affichage page par page dans le navigateur)
    const f = path.join(tmpdir(), `wisal-test-${randomUUID()}.pdf`);
    await writeFile(f, r.data);
    expect(execFileSync('qpdf', ['--check-linearization', f]).toString()).toMatch(/no linearization errors/i);
    await rm(f, { force: true });
  });

  it('PDF signé ou chiffré : jamais modifié (signature préservée)', async () => {
    const doc = await PDFDocument.load(await cvPdf(await sharp(await photoWithGps(3000, 3000)).jpeg({ quality: 95 }).toBuffer()));
    const sig = doc.context.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', ByteRange: [0, 10, 20, 30] });
    doc.context.register(sig);
    const signed = Buffer.from(await doc.save());
    const r = await optimizeDocument(signed, 'pdf', DOC_OPTS);
    expect(r.changed).toBe(false);
    expect(r.data.equals(signed)).toBe(true);
    expect(r.note).toBe('pdf signé ou chiffré');
  });

  it('PDF invalide : enregistré tel quel (aucune perte)', async () => {
    const bad = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
    const r = await optimizeDocument(bad, 'pdf', DOC_OPTS);
    expect(r.data.equals(bad)).toBe(true);
  });

  it('scan JPEG : orientation appliquée, GPS retiré, réduit ; PNG recompressé sans perte', async () => {
    const scan = await photoWithGps(4000, 3000);
    const r = await optimizeDocument(scan, 'jpg', DOC_OPTS);
    expect(r.changed).toBe(true);
    const m = await sharp(r.data).metadata();
    expect(m.exif).toBeUndefined();
    expect(Math.max(m.width!, m.height!)).toBe(2500);
    const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#fff' } }).png({ compressionLevel: 0 }).toBuffer();
    const p = await optimizeDocument(png, 'png', DOC_OPTS);
    expect(p.data.length).toBeLessThan(png.length);
    const [a, b] = await Promise.all([sharp(png).raw().toBuffer(), sharp(p.data).raw().toBuffer()]);
    expect(a.equals(b)).toBe(true);
  });

  it('empreinte 3D : compressée sans perte au stockage, téléchargée à l’identique (lien signé)', async () => {
    const c = await registeredAgent();
    const [u] = await db.select().from(users).where(eq(users.email, c.user.email as string));
    const n = 4000;
    const stl = Buffer.alloc(84 + 50 * n);
    stl.writeUInt32LE(n, 80);
    for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) stl.writeFloatLE(Math.round(Math.sin(i + k) * 1000) / 100, 84 + 50 * i + 12 + 4 * k);
    const doc = await storeDocument(db, { contextType: 'lab_order', contextId: randomUUID(), buffer: stl, originalName: 'arcade.stl', uploadedById: u!.id }, { limit: 'lab', allow3d: true, allowOffice: false });
    expect(doc.encoding).toBe('br');
    expect(doc.sizeBytes).toBe(stl.length);
    expect(doc.storedBytes!).toBeLessThan(stl.length / 2);
    expect((await readFile(fileOf(doc.storageKey))).length).toBe(doc.storedBytes);
    const link = signedLink(doc.id, u!.id);
    const res = await c.a.get(link.url).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (x: Buffer) => parts.push(x));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    });
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, stl)).toBe(0);
    expect((await readDocument(doc)).equals(stl)).toBe(true);
  });
});

describe('limites de taille et messages', () => {
  it('CV : limite propre (5 Mo par défaut) et message avec la solution ; document courant : 25 Mo', async () => {
    const u = await mkUser();
    const big = Buffer.concat([await cvPdf(), Buffer.alloc(6 * 1024 * 1024)]);
    await expect(storeDocument(db, { contextType: 'career_cv', contextId: u.id, buffer: big, originalName: 'cv.pdf', uploadedById: u.id }, { limit: 'cv' })).rejects.toMatchObject({
      code: 'FILE_TOO_LARGE',
      message: expect.stringContaining('CV trop lourd (5 Mo maximum)'),
    });
    const ok = await storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: big, originalName: 'bilan.pdf', uploadedById: u.id });
    expect(ok.originalBytes).toBe(big.length);
  });

  it('route du CV : le message de la limite réglée arrive au candidat', async () => {
    const c = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined });
    await c.a.put('/api/career/profile').set('X-CSRF-Token', c.csrf).send({ headline: 'Assistante dentaire, 5 ans', profession: 'dental_assistant', experienceLevel: 'experienced', yearsExperience: 5, city: 'Casablanca', contractTypes: ['cdi'], skills: [], visibility: 'searchable' }).expect(200);
    const boss = await mkUser();
    await setSetting(db, 'storage.limits', { imageMb: 10, documentMb: 25, cvMb: 1, labFileMb: 50, videoMb: 80 }, boss.id);
    const res = await c.a.post('/api/career/profile/cv').set('X-CSRF-Token', c.csrf).attach('cv', Buffer.concat([await cvPdf(), Buffer.alloc(1100 * 1024)]), 'CV.pdf');
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('CV trop lourd (1 Mo maximum)');
  });
});

describe('dédoublonnage par empreinte SHA-256', () => {
  it('même fichier renvoyé : un seul fichier sur le disque, effacé seulement avec sa dernière ligne', async () => {
    const u = await mkUser();
    const pdf = await cvPdf(await sharp(await photoWithGps(2000, 2000)).jpeg({ quality: 95 }).toBuffer());
    const a = await storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: pdf, originalName: 'a.pdf', uploadedById: u.id });
    const b = await storeDocument(db, { contextType: 'lead', contextId: randomUUID(), buffer: pdf, originalName: 'b.pdf', uploadedById: u.id });
    expect(b.storageKey).toBe(a.storageKey);
    expect(b.id).not.toBe(a.id);
    expect(b.sha256).toBe(a.sha256);
    await deleteDocument(db, a.id);
    expect(await exists(b.storageKey)).toBe(true);
    await deleteDocument(db, b.id);
    expect(await exists(b.storageKey)).toBe(false);
  });

  it('dédoublonnage désactivable dans les réglages', async () => {
    const u = await mkUser();
    await setSetting(db, 'storage.documents', { ...DOC_OPTS, dedupe: false }, u.id);
    const pdf = await cvPdf();
    const a = await storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: pdf, originalName: 'a.pdf', uploadedById: u.id });
    const b = await storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: pdf, originalName: 'a.pdf', uploadedById: u.id });
    expect(b.storageKey).not.toBe(a.storageKey);
  });
});

// ======================================================================= Cycle de vie

describe('cycle de vie : orphelins, corbeille, candidatures, temporaires', () => {
  it('documents orphelins : contexte disparu → quarantaine (ligne en JSON) ; contexte vivant, récent ou CV cité → gardés', async () => {
    const u = await mkUser();
    const l = await mkListing(u.id);
    const pdf = await cvPdf();
    const gone = await storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: pdf, originalName: 'x.pdf', uploadedById: u.id });
    const live = await storeDocument(db, { contextType: 'data_room', contextId: l.id, buffer: Buffer.concat([pdf, Buffer.from(' ')]), originalName: 'y.pdf', uploadedById: u.id });
    const cv = await storeDocument(db, { contextType: 'career_cv', contextId: u.id, buffer: Buffer.concat([pdf, Buffer.from('  ')]), originalName: 'cv.pdf', uploadedById: u.id });
    const unusedCv = await storeDocument(db, { contextType: 'career_cv', contextId: u.id, buffer: Buffer.concat([pdf, Buffer.from('   ')]), originalName: 'cv2.pdf', uploadedById: u.id });
    await db.insert(candidateProfiles).values({ userId: u.id, headline: 'Assistante', profession: 'dental_assistant', experienceLevel: 'experienced', city: 'Rabat', cvDocumentId: cv.id } as typeof candidateProfiles.$inferInsert);
    const recent = await storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: Buffer.concat([pdf, Buffer.from('    ')]), originalName: 'z.pdf', uploadedById: u.id });
    await db.update(documents).set({ createdAt: new Date(Date.now() - 20 * D) }).where(eq(documents.uploadedById, u.id));
    await db.update(documents).set({ createdAt: new Date() }).where(eq(documents.id, recent.id));
    const found = (await orphanDocuments(db, { graceDays: 7, now: new Date() })).map((d) => d.id).sort();
    expect(found).toEqual([gone.id, unusedCv.id].sort());
    const r = await housekeeping(db, { root, graceDays: 7, quarantine: true, now: new Date() });
    expect(r.orphanDocuments.removed).toBe(2);
    expect(await exists(gone.storageKey)).toBe(false);
    expect(await exists(live.storageKey)).toBe(true);
    expect(await exists(cv.storageKey)).toBe(true);
    const q = JSON.stringify(await readdir(path.join(root, 'quarantaine'), { recursive: true }));
    expect(q).toContain(`${gone.id}.json`);
    expect(q).toContain(gone.storageKey.split('/').pop());
    expect((await db.select().from(documents)).map((d) => d.id).sort()).toEqual([live.id, cv.id, recent.id].sort());
  });

  it('mode rapport : rien n’est supprimé', async () => {
    const u = await mkUser();
    const d = await storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: await cvPdf(), originalName: 'x.pdf', uploadedById: u.id });
    await db.update(documents).set({ createdAt: new Date(Date.now() - 20 * D) });
    const r = await housekeeping(db, { root, graceDays: 7, quarantine: false, now: new Date() });
    expect(r.orphanDocuments).toMatchObject({ count: 1, removed: 0 });
    expect(await exists(d.storageKey)).toBe(true);
  });

  it('corbeille : la purge définitive d’une annonce efface aussi sa data room (lignes et fichiers)', async () => {
    const u = await mkUser();
    const l = await mkListing(u.id);
    const d = await storeDocument(db, { contextType: 'data_room', contextId: l.id, buffer: await cvPdf(), originalName: 'bilan.pdf', uploadedById: u.id });
    const t = await putInTrash(db, { targetType: 'listing', targetId: l.id, rubric: 'transfer', title: l.title, previousStatus: 'published', snapshot: {}, actorId: u.id });
    await purgeFromTrash(db, t.id, null);
    expect(await db.select().from(documents)).toHaveLength(0);
    expect(await exists(d.storageKey)).toBe(false);
    expect(await db.select().from(contentTrash)).toHaveLength(0);
  });

  it('durée des candidatures (09-08) : 24 mois par défaut (21/12/2026), 0 = désactivée ; candidatures anciennes et CV non réutilisés effacés', async () => {
    const owner = await mkUser();
    const cand = await mkUser();
    const job = await mkListing(owner.id, { rubric: 'career', transaction: 'cdi', category: 'dental_assistant' });
    const job2 = await mkListing(owner.id, { rubric: 'career', transaction: 'cdi', category: 'dental_assistant' });
    const pdf = await cvPdf();
    const cvOld = await storeDocument(db, { contextType: 'career_application', contextId: job.id, buffer: pdf, originalName: 'cv.pdf', uploadedById: cand.id });
    const cvRecent = await storeDocument(db, { contextType: 'career_application', contextId: job2.id, buffer: Buffer.concat([pdf, Buffer.from(' ')]), originalName: 'cv.pdf', uploadedById: cand.id });
    await db.insert(jobApplications).values([
      { listingId: job.id, candidateId: cand.id, cvDocumentId: cvOld.id, statusChangedAt: new Date(Date.now() - 800 * D) },
      { listingId: job2.id, candidateId: cand.id, cvDocumentId: cvRecent.id },
    ]);
    // Désactivée par l'équipe (0) : rien n'est effacé
    await setSetting(db, 'storage.retention', { cvApplicationMonths: 0, tempHours: 24, unusedMediaDays: 0 }, owner.id);
    expect(await housekeeping(db, { root, graceDays: 7, quarantine: true, now: new Date() })).toMatchObject({ applications: { applications: 0 } });
    expect(await db.select().from(jobApplications)).toHaveLength(2);
    await db.delete(settings).where(eq(settings.key, 'storage.retention')); // réglage par défaut : 24 mois
    const r = await housekeeping(db, { root, graceDays: 7, quarantine: true, now: new Date() });
    expect(r.applications).toEqual({ applications: 1, documents: 1 });
    expect((await db.select().from(jobApplications)).map((a) => a.cvDocumentId)).toEqual([cvRecent.id]);
    expect(await exists(cvOld.storageKey)).toBe(false);
    expect(await exists(cvRecent.storageKey)).toBe(true);
    expect(await expireApplications(db, 24, new Date())).toEqual({ applications: 0, documents: 0 });
  });

  it('fichiers temporaires abandonnés effacés, fichiers récents ou normaux jamais touchés', async () => {
    const dir = path.join(root, 'private', 'tmp-test');
    await mkdir(dir, { recursive: true });
    const stale = path.join(dir, `a.pdf.tmp-123-${Date.now()}`);
    const fresh = path.join(dir, `b.pdf.tmp-123-${Date.now()}`);
    const normal = path.join(dir, 'c.pdf');
    for (const f of [stale, fresh, normal]) await writeFile(f, 'x');
    const old = new Date(Date.now() - 3 * D);
    await utimes(stale, old, old);
    await utimes(normal, old, old);
    const r = await sweepTempFiles(root, 24, new Date());
    expect(r.count).toBeGreaterThanOrEqual(1);
    expect((await readdir(dir)).sort()).toEqual([path.basename(fresh), 'c.pdf'].sort());
    await rm(dir, { recursive: true, force: true });
  });

  it('médias inutilisés de la médiathèque : jamais par défaut ; après N jours si réglé (même fonction que le bouton)', async () => {
    const u = await mkUser();
    await db.insert(mediaAssets).values({ key: `cms/${randomUUID()}`, kind: 'image', title: 'vieux', alt: '', width: 10, height: 10, bytes: 100, createdById: u.id, createdAt: new Date(Date.now() - 100 * D) } as typeof mediaAssets.$inferInsert);
    await housekeeping(db, { root, graceDays: 7, quarantine: true, now: new Date() });
    expect(await db.select().from(mediaAssets)).toHaveLength(1);
    await setSetting(db, 'storage.retention', { cvApplicationMonths: 0, tempHours: 24, unusedMediaDays: 90 }, u.id);
    const r = await housekeeping(db, { root, graceDays: 7, quarantine: true, now: new Date() });
    expect(r.media.count).toBe(1);
    expect(await db.select().from(mediaAssets)).toHaveLength(0);
  });
});

// ======================================================================= Reprise

describe('reprise des fichiers existants (script idempotent)', () => {
  let rroot = '';
  beforeAll(async () => {
    rroot = await mkdtemp(path.join(tmpdir(), 'wisal-reprise-'));
  });
  afterAll(() => rm(rroot, { recursive: true, force: true }));
  it('réduit les photos trop grandes, régénère les vignettes manquantes, optimise et regroupe les anciens documents ; 2e passage : rien', async () => {
    const before = env.STORAGE_LOCAL_ROOT;
    (env as { STORAGE_LOCAL_ROOT: string }).STORAGE_LOCAL_ROOT = rroot;
    try {
      const u = await mkUser();
      const big = await sharp(await photoWithGps(2400, 1800)).webp({ quality: 80 }).toBuffer();
      await mkdir(path.join(rroot, 'public', 'listings', 'x'), { recursive: true });
      await writeFile(path.join(rroot, 'public', 'listings', 'x', 'p1-lg.webp'), big);
      const ok = (await processImage(await photoWithGps(1200, 900))).large;
      await writeFile(path.join(rroot, 'public', 'listings', 'x', 'p2-lg.webp'), ok);
      // Anciens documents (avant stockage léger) : deux copies du même PDF, non optimisées
      const pdf = await cvPdf(await sharp(await photoWithGps(3000, 3000)).jpeg({ quality: 95 }).toBuffer());
      const sha = (await import('node:crypto')).createHash('sha256').update(pdf).digest('hex');
      for (const k of ['data_room/a/1.pdf', 'data_room/b/2.pdf']) {
        await mkdir(path.dirname(path.join(rroot, 'private', k)), { recursive: true });
        await writeFile(path.join(rroot, 'private', k), pdf);
        await db.insert(documents).values({ contextType: 'data_room', contextId: randomUUID(), storageKey: k, filename: 'bilan.pdf', mime: 'application/pdf', sizeBytes: pdf.length, sha256: sha, uploadedById: u.id });
      }
      const sim = await reprise(db, { root: rroot, apply: false });
      expect(sim.changes).toBeGreaterThan(0);
      expect(await readFile(path.join(rroot, 'public', 'listings', 'x', 'p1-lg.webp'))).toEqual(big); // simulation : rien écrit
      const first = await reprise(db, { root: rroot, apply: true });
      expect(first.images).toMatchObject({ scanned: 2, resized: 1, thumbsRebuilt: 1 });
      expect(first.documents).toMatchObject({ scanned: 2, optimized: 2, deduplicated: 1 });
      // Lu en mémoire : ouvert par son chemin, le fichier reste tenu par le cache de sharp et Windows refuse de l'effacer
      expect((await sharp(await readFile(path.join(rroot, 'public', 'listings', 'x', 'p1-lg.webp'))).metadata()).width).toBe(1600);
      expect(await readdir(path.join(rroot, 'public', 'listings', 'x'))).toEqual(expect.arrayContaining(['p1-sm.webp', 'p2-sm.webp']));
      const docs = await db.select().from(documents);
      expect(new Set(docs.map((d) => d.storageKey)).size).toBe(1);
      expect(docs.every((d) => d.storedBytes! < pdf.length)).toBe(true);
      expect(await pdfText(await readFile(path.join(rroot, 'private', docs[0]!.storageKey)))).toContain('Curriculum vitae');
      const second = await reprise(db, { root: rroot, apply: true });
      expect(second.changes).toBe(0);
    } finally {
      (env as { STORAGE_LOCAL_ROOT: string }).STORAGE_LOCAL_ROOT = before;
    }
  });
});

// ======================================================================= Réglages et droits

describe('réglages du stockage (admin) et droits', () => {
  it('super admin : lecture, modification bornée, mesure de l’espace ; autres comptes : refusés', async () => {
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    const all = (await boss.get('/api/admin/settings')).body;
    expect(all['storage.images']).toEqual({ quality: 80, thumbQuality: 75, maxPx: 1600 });
    expect(all['storage.limits']).toMatchObject({ cvMb: 5, imageMb: 10 });
    expect(all['storage.retention']).toMatchObject({ cvApplicationMonths: 24 });
    expect((await boss.a.put('/api/admin/settings/storage.limits').set('X-CSRF-Token', boss.csrf).send({ value: { imageMb: 50, documentMb: 25, cvMb: 5, labFileMb: 50, videoMb: 80 } })).status).toBe(400);
    expect((await boss.a.put('/api/admin/settings/storage.images').set('X-CSRF-Token', boss.csrf).send({ value: { quality: 82, thumbQuality: 75, maxPx: 2000 } })).status).toBe(200);
    const usage = await boss.get('/api/admin/stockage/usage?refresh=1');
    expect(usage.status).toBe(200);
    expect(usage.body).toMatchObject({ totals: { public: expect.any(Number), private: expect.any(Number) }, documents: { count: 0 } });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/stockage/usage')).status).toBe(403);
    expect((await mod.a.put('/api/admin/settings/storage.images').set('X-CSRF-Token', mod.csrf).send({ value: { quality: 60, thumbQuality: 50, maxPx: 800 } })).status).toBe(403);
    const user = await registeredAgent();
    expect((await user.get('/api/admin/stockage/usage')).status).toBe(403);
    expect((await (await agent()).get('/api/admin/stockage/usage')).status).toBe(401);
    // Limites publiques (le site affiche les mêmes que l'API)
    const pub = await (await agent()).get('/api/uploads/limits');
    expect(pub.status).toBe(200);
    expect(pub.body).toEqual({ imageMb: 10, documentMb: 25, cvMb: 5, labFileMb: 50, videoMb: 80 });
  });
});
