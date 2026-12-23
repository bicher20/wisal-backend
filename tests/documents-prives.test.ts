/**
 * Documents privés (lot B4) : téléchargement d'un fichier absent ou abîmé, PDF piégé borné en mémoire et en temps, images
 * sans perte ni position GPS, quantités, preuve des consultations, fichiers partagés et orphelins.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createDeflate } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { auditLogs, documentAccessLogs, documents, leads, users } from '../src/db/schema.js';
import { scanOrphans } from '../src/modules/automations/automations.ops.js';
import * as docs from '../src/modules/documents/documents.service.js';
import { optimizeDocument } from '../src/modules/documents/optimize.js';
import { storage } from '../src/shared/storage/storage.js';
import { app, registeredAgent, resetDb } from './helpers.js';
import request from 'supertest';

beforeEach(async () => {
  vi.restoreAllMocks();
  await resetDb();
});
const root = path.resolve(env.STORAGE_LOCAL_ROOT);
const OPTS = { compressPdf: true, pdfImageMaxPx: 2500, pdfJpegQuality: 80, optimizeImages: true, compress3d: true };
const fichier = (key: string) => path.join(root, 'private', key);
const png = () => sharp(randomBytes(64 * 64 * 3), { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();

async function compte(over: Record<string, unknown> = {}) {
  const c = await registeredAgent(over);
  const [u] = await db.select().from(users).where(eq(users.email, c.user.email as string));
  return { ...c, id: u!.id };
}
const deposer = async (userId: string, over: Partial<Parameters<typeof docs.storeDocument>[1]> = {}, opts: Parameters<typeof docs.storeDocument>[2] = {}) =>
  docs.storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: await png(), originalName: 'bilan.png', uploadedById: userId, ...over }, opts);
function stl(n = 4000) {
  const b = Buffer.alloc(84 + 50 * n);
  b.writeUInt32LE(n, 80);
  return b;
}

/** PDF valide de quelques centaines de Ko dont un flux d'objets occupe `mo` Mo une fois décompressé. */
async function pdfPiege(mo: number): Promise<Buffer> {
  // Compressé par morceaux : le test lui-même ne doit pas occuper la mémoire qu'il mesure
  const compresseur = createDeflate({ level: 9 });
  const morceaux: Buffer[] = [];
  compresseur.on('data', (m: Buffer) => morceaux.push(m));
  const bloc = Buffer.alloc(1024 * 1024, 0x20);
  await pipeline(
    Readable.from(
      (function* () {
        yield Buffer.from('5 0 (x)', 'latin1');
        for (let i = 0; i < mo; i++) yield bloc;
      })(),
    ),
    compresseur,
  );
  const flux = Buffer.concat(morceaux);
  return Buffer.concat([
    Buffer.from(
      '%PDF-1.5\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>\nendobj\n' +
        `4 0 obj\n<</Type/ObjStm/N 1/First 4/Filter/FlateDecode/Length ${flux.length}>>\nstream\n`,
      'latin1',
    ),
    flux,
    Buffer.from('\nendstream\nendobj\ntrailer\n<</Root 1 0 R/Size 6>>\n%%EOF\n', 'latin1'),
  ]);
}

describe('téléchargement (A04-2)', () => {
  it('fichier absent : 404 propre, aucune consultation journalisée, l’API répond encore', async () => {
    const c = await compte();
    const d = await deposer(c.id);
    await storage.delete('private', d.storageKey);
    const r = await c.a.get(docs.signedLink(d.id, c.id).url);
    expect(r.status).toBe(404);
    expect(r.body.message).toContain('n’est plus disponible');
    expect(r.headers['content-disposition']).toBeUndefined();
    expect(await db.select().from(documentAccessLogs)).toHaveLength(0);
    expect((await request(app).get('/health/live')).status).toBe(200);
  });

  it('empreinte 3D abîmée (Brotli invalide) : erreur propre, aucune consultation journalisée', async () => {
    const c = await compte();
    const d = await deposer(c.id, { contextType: 'lab_order', buffer: stl(), originalName: 'a.stl' }, { limit: 'lab', allow3d: true });
    expect(d.encoding).toBe('br');
    await writeFile(fichier(d.storageKey), Buffer.from('ceci n’est pas du brotli'.repeat(20)));
    const r = await c.a.get(docs.signedLink(d.id, c.id).url);
    expect(r.status).toBe(500);
    expect(r.body.code).toBe('FILE_UNREADABLE');
    expect(await db.select().from(documentAccessLogs)).toHaveLength(0);
    expect((await request(app).get('/health/live')).status).toBe(200);
  });

  it('fichier plus court que prévu : connexion coupée, jamais d’attente sans fin', async () => {
    const c = await compte();
    const d = await deposer(c.id);
    await writeFile(fichier(d.storageKey), 'court');
    await expect(c.a.get(docs.signedLink(d.id, c.id).url).timeout(5000)).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect((await request(app).get('/health/live')).status).toBe(200);
  });

  it('fichier lisible : contenu exact, une consultation', async () => {
    const c = await compte();
    const contenu = await png();
    const d = await deposer(c.id, { buffer: contenu });
    const r = await c.a.get(docs.signedLink(d.id, c.id).url).buffer(true);
    expect(r.status).toBe(200);
    expect((r.body as Buffer).length).toBe(d.sizeBytes);
    expect(await db.select().from(documentAccessLogs)).toHaveLength(1);
  });
});

describe('PDF piégé (A11-1)', () => {
  it('flux de 512 Mo dans un petit fichier : original gardé, API légère et réactive', async () => {
    const piege = await pdfPiege(512);
    expect(piege.length).toBeLessThan(3 * 1024 * 1024);
    const avant = process.memoryUsage.rss();
    let pic = avant;
    let retard = 0;
    let dernier = Date.now();
    const sonde = setInterval(() => {
      pic = Math.max(pic, process.memoryUsage.rss());
      retard = Math.max(retard, Date.now() - dernier - 20);
      dernier = Date.now();
    }, 20);
    const debut = Date.now();
    const [r, sante] = await Promise.all([optimizeDocument(piege, 'pdf', OPTS), new Promise((ok) => setTimeout(ok, 300)).then(() => request(app).get('/health/live'))]);
    clearInterval(sonde);
    expect(r.changed).toBe(false);
    expect(r.data.equals(piege)).toBe(true);
    expect(r.note).toBe('traitement coupé (memoire)');
    expect(sante.status).toBe(200);
    expect((pic - avant) / 1024 / 1024).toBeLessThan(150);
    expect(retard).toBeLessThan(3000);
    expect(Date.now() - debut).toBeLessThan(65_000);
  });

  it('envoi complet : le document piégé est enregistré tel quel et reste téléchargeable', async () => {
    const c = await compte();
    const piege = await pdfPiege(400);
    const d = await deposer(c.id, { buffer: piege, originalName: 'cv.pdf' });
    expect(d).toMatchObject({ sizeBytes: piege.length, mime: 'application/pdf' });
    const r = await c.a.get(docs.signedLink(d.id, c.id).url).buffer(true).parse((res, cb) => {
      const m: Buffer[] = [];
      res.on('data', (x: Buffer) => m.push(x));
      res.on('end', () => cb(null, Buffer.concat(m)));
    });
    expect((r.body as Buffer).equals(piege)).toBe(true);
  });

  it('processus borné : coupé sur la mémoire réelle (tampons compris) et sur la durée, sans les secrets de l’API', async () => {
    const { lancerBorne } = await import('../src/shared/utils/processus-borne.js');
    const node = (code: string, memoireMaxMo: number, delaiMs: number) => lancerBorne(process.execPath, ['--max-old-space-size=64', '-e', code], { memoireMaxMo, delaiMs });
    // Tampons hors du tas JavaScript : --max-old-space-size ne les voit pas
    await expect(node("const t=[];setInterval(()=>t.push(Buffer.alloc(20*1024*1024,1)),100)", 200, 60_000)).rejects.toMatchObject({ motif: 'memoire' });
    await expect(node('for(;;);', 500, 1500)).rejects.toMatchObject({ motif: 'delai' });
    const { stdout } = await node('process.stdout.write(JSON.stringify(Object.keys(process.env)))', 500, 30_000);
    expect(stdout).not.toMatch(/DATABASE_URL|JWT_SECRET|TOKEN_PEPPER|REDIS_URL/);
  });
});

describe('images de documents : sans perte et sans position (A11-6, A11-12)', () => {
  const degrade = () => {
    const b = Buffer.alloc(400 * 300 * 3);
    for (let i = 0; i < 400 * 300; i++) b.set([i % 400 >> 1, (i / 400) | 0 & 255, (i * 7) % 251], i * 3);
    return sharp(b, { raw: { width: 400, height: 300, channels: 3 } });
  };
  const GPS = { IFD0: { Make: 'Telephone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '33/1 35/1 0/1' } };
  const pixels = (b: Buffer) => sharp(b).raw().toBuffer();

  it('PNG de plus de 256 couleurs : pixels strictement identiques', async () => {
    const src = await degrade().png({ compressionLevel: 0 }).toBuffer();
    const r = await optimizeDocument(src, 'png', OPTS);
    expect(r.data.length).toBeLessThan(src.length);
    expect((await pixels(r.data)).equals(await pixels(src))).toBe(true);
  });

  it('PNG 16 bits (scan, radio) : profondeur gardée', async () => {
    const src = await sharp(randomBytes(200 * 200 * 2), { raw: { width: 200, height: 200, channels: 1, depth: 'ushort' } as never }).toColourspace('grey16').png({ compressionLevel: 0 }).toBuffer();
    expect((await sharp(src).metadata()).depth).toBe('ushort');
    expect((await sharp((await optimizeDocument(src, 'png', OPTS)).data).metadata()).depth).toBe('ushort');
  });

  it.each(['png', 'webp'] as const)('%s avec position GPS : EXIF et XMP retirés, pixels identiques', async (ext) => {
    const base = degrade().withExif(GPS).withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>');
    const src = await (ext === 'png' ? base.png({ compressionLevel: 9, adaptiveFiltering: true }) : base.webp({ quality: 90 })).toBuffer();
    expect((await sharp(src).metadata()).exif).toBeDefined();
    const r = await optimizeDocument(src, ext, OPTS);
    const m = await sharp(r.data).metadata();
    expect(m.exif).toBeUndefined();
    expect(m.xmp).toBeUndefined();
    expect((await pixels(r.data)).equals(await pixels(src))).toBe(true);
  });

  it('WebP couché par son EXIF : redressé avant de perdre son orientation', async () => {
    const src = await degrade().withMetadata({ orientation: 6 }).webp({ quality: 90 }).toBuffer();
    const r = await optimizeDocument(src, 'webp', OPTS);
    expect(await sharp(r.data).metadata()).toMatchObject({ width: 300, height: 400 });
    expect((await pixels(r.data)).equals(await sharp(src).rotate().raw().toBuffer())).toBe(true);
  });
});

describe('quantités (A11-9)', () => {
  const ligne = (userId: string, contextType: string, contextId: string, n: number, over: Partial<typeof documents.$inferInsert> = {}) =>
    db.insert(documents).values(Array.from({ length: n }, (_, i) => ({ contextType, contextId, storageKey: `x/${contextId}/${i}-${randomUUID()}.png`, filename: 'p.png', mime: 'image/png', sizeBytes: 10, sha256: randomUUID(), uploadedById: userId, ...over })));

  it.each(['lead', 'data_room', 'project_request'])('%s : la 31e pièce est refusée avec un message clair', async (contextType) => {
    const c = await compte();
    const contextId = randomUUID();
    await ligne(c.id, contextType, contextId, 29, { createdAt: new Date(Date.now() - 2 * 24 * 3600_000) });
    await deposer(c.id, { contextType, contextId });
    await expect(deposer(c.id, { contextType, contextId })).rejects.toMatchObject({ code: 'TOO_MANY_FILES', message: expect.stringContaining('30 pièces maximum') });
    // Un autre dossier n'est pas touché
    await deposer(c.id, { contextType });
  });

  it('demande de financement : la route refuse la 31e pièce, et deux envois simultanés ne dépassent pas 30', async () => {
    const c = await compte();
    const r = await c.post('/api/leads', { rubric: 'finance', type: 'financement', data: {} });
    const [lead] = await db.select().from(leads);
    expect(lead, JSON.stringify(r.body)).toBeDefined();
    await ligne(c.id, 'lead', lead!.id, 29);
    const envoi = async () => c.a.post(`/api/finance/requests/${lead!.id}/documents`).set('X-CSRF-Token', c.csrf).attach('file', await png(), 'piece.png');
    const statuts = (await Promise.all([envoi(), envoi()])).map((x) => x.status).sort();
    expect(statuts).toEqual([201, 400]);
    expect(await db.select().from(documents).where(eq(documents.contextId, lead!.id))).toHaveLength(30);
    // L'envoi refusé ne laisse aucun fichier
    expect(await readdir(fichier(`lead/${lead!.id}`))).toHaveLength(1);
  });

  it('quota par compte, compté en base : trop d’envois en une heure → 429 ; les envois anciens ne comptent pas', async () => {
    const c = await compte();
    await ligne(c.id, 'lab_order', randomUUID(), docs.QUOTA_COMPTE.parHeure);
    await expect(deposer(c.id)).rejects.toMatchObject({ status: 429 });
    await db.update(documents).set({ createdAt: new Date(Date.now() - 2 * 3600_000) });
    await deposer(c.id);
    await db.update(documents).set({ originalBytes: 100 * 1024 * 1024 });
    await expect(deposer(c.id)).rejects.toMatchObject({ status: 429 });
  });
});

describe('retrait et fichiers partagés (A11-14, A11-16)', () => {
  it('pièce téléchargée puis retirée : la consultation reste lisible dans le journal d’audit', async () => {
    const c = await compte();
    const d = await deposer(c.id);
    await docs.logAccess(db, d.id, c.id, '10.1.2.3');
    await docs.deleteDocument(db, d.id, { actorId: c.id });
    const [a] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'document.deleted'), eq(auditLogs.targetId, d.id)));
    expect(a).toMatchObject({ actorId: c.id, meta: { filename: 'bilan.png', uploadedById: c.id, nbConsultations: 1, consultations: [{ userId: c.id, ip: '10.1.2.3' }] } });
    expect(await storage.exists('private', d.storageKey)).toBe(false);
  });

  it('CV retiré : le nom du fichier n’est pas recopié', async () => {
    const c = await compte();
    const d = await deposer(c.id, { contextType: 'career_cv', originalName: 'CV Salma Idrissi.png' }, { limit: 'cv' });
    await docs.deleteDocument(db, d.id);
    expect(JSON.stringify((await db.select().from(auditLogs).where(eq(auditLogs.action, 'document.deleted'))))).not.toContain('Salma');
  });

  it('original supprimé entre le contrôle et l’ajout : le nouveau document garde un fichier', async () => {
    const c = await compte();
    const buffer = await png();
    const premier = await deposer(c.id, { buffer });
    const exists = storage.exists.bind(storage);
    let suppression: Promise<void> | undefined;
    vi.spyOn(storage, 'exists').mockImplementation(async (v, k) => {
      const r = await exists(v, k);
      if (!suppression) {
        suppression = docs.deleteDocument(db, premier.id);
        await new Promise((ok) => setTimeout(ok, 500)); // laisse la suppression aller aussi loin que possible
      }
      return r;
    });
    const second = await deposer(c.id, { buffer });
    await suppression;
    expect(await exists('private', second.storageKey)).toBe(true);
  });
});

describe('fichiers privés orphelins (A11-8)', () => {
  it('ancien, sans ligne : orphelin même sous un compte existant ; avec une ligne, récent ou brouillon du studio : gardé', async () => {
    const c = await compte();
    const vieux = new Date(Date.now() - 20 * 24 * 3600_000);
    const poser = async (key: string, date = vieux) => {
      await mkdir(path.dirname(fichier(key)), { recursive: true });
      await writeFile(fichier(key), 'x');
      await utimes(fichier(key), date, date);
      return key;
    };
    const sansLigne = await poser(`career_cv/${c.id}/${randomUUID()}.pdf`);
    const recent = await poser(`career_cv/${c.id}/${randomUUID()}.pdf`, new Date());
    const studio = await poser(`visuels/brouillons/${c.id}/1.webp`);
    const d = await deposer(c.id, { contextType: 'career_cv', contextId: c.id }, { limit: 'cv' });
    await utimes(fichier(d.storageKey), vieux, vieux);
    const { orphans } = await scanOrphans(db, { graceDays: 7 });
    const trouves = orphans.map((o) => o.rel.split(path.sep).join('/'));
    expect(trouves).toContain(`private/${sansLigne}`);
    for (const k of [recent, studio, d.storageKey]) expect(trouves).not.toContain(`private/${k}`);
    expect((await stat(fichier(sansLigne))).size).toBe(1);
  });
});
