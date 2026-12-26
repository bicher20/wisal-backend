/**
 * Suites de la contre-expertise du lot B4 (E3 à E11) : position GPS, preuve des consultations, reprise pendant un envoi,
 * PDF signés, mémoire, quantités, disque plein, publication en retard, purges.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, cmsPages, contentTrash, documents, jobApplications, leads, listings, staffNotifications, users, visuelGenerations } from '../src/db/schema.js';
import { purgeFromTrash, trashListing } from '../src/modules/admin-content/admin-content.service.js';
import { runRule } from '../src/modules/automations/automations.service.js';
import * as docs from '../src/modules/documents/documents.service.js';
import { optimizeDocument } from '../src/modules/documents/optimize.js';
import { deleteListing } from '../src/modules/listings/listings.delete.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { expireApplications } from '../src/modules/stockage/stockage.lifecycle.js';
import { reprise } from '../src/modules/stockage/stockage.reprise.js';
import { catalogue, executerGeneration, lancerGeneration } from '../src/modules/visuels/visuels.service.js';
import { facticeProvider } from '../src/modules/visuels/fournisseurs.js';
import * as files from '../src/shared/utils/file-attente.js';
import { storage } from '../src/shared/storage/storage.js';
import { enqueueTuples, PLATFORM, userRef } from '../src/modules/authz/authz.service.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(async () => {
  vi.restoreAllMocks();
  await resetDb();
});
const OPTS = { compressPdf: true, pdfImageMaxPx: 2500, pdfJpegQuality: 80, optimizeImages: true, compress3d: true };
const EXIF = { IFD0: { Make: 'Telephone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '33/1 35/1 0/1' } };
const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><gps>33.58</gps></x:xmpmeta>';
const image = (w = 1200, h = 900) => sharp({ create: { width: w, height: h, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 30 } } }).withExif(EXIF).withXmp(XMP);
/** Marques lisibles telles quelles dans les blocs EXIF et XMP du fichier d'origine. */
const traces = (b: Buffer) => ['Telephone', 'Exif\0\0', 'xmpmeta'].filter((t) => b.includes(Buffer.from(t, 'latin1')));
async function compte() {
  const c = await registeredAgent();
  const [u] = await db.select().from(users).where(eq(users.email, c.user.email as string));
  return { ...c, id: u!.id };
}
const png = () => sharp(randomBytes(48 * 48 * 3), { raw: { width: 48, height: 48, channels: 3 } }).png().toBuffer();
const deposer = async (userId: string, over: Partial<Parameters<typeof docs.storeDocument>[1]> = {}, opts: Parameters<typeof docs.storeDocument>[2] = {}) =>
  docs.storeDocument(db, { contextType: 'data_room', contextId: randomUUID(), buffer: await png(), originalName: 'CIN Salma Idrissi.png', uploadedById: userId, ...over }, opts);
const retraits = () => db.select().from(auditLogs).where(eq(auditLogs.action, 'document.deleted'));

describe('E3 : jamais de position GPS, même quand le traitement échoue', () => {
  const jpeg = async () => image().withMetadata({ orientation: 6 }).withExifMerge(EXIF).withXmp(XMP).jpeg({ quality: 90 }).toBuffer();

  it('JPEG tronqué : métadonnées retirées, image et orientation gardées', async () => {
    const src = await jpeg();
    const coupe = src.subarray(0, Math.floor(src.length * 0.6));
    expect(traces(coupe).length).toBeGreaterThan(0);
    const r = await optimizeDocument(coupe, 'jpg', OPTS);
    expect(traces(r.data).filter((t) => t !== 'Exif\0\0')).toEqual([]);
    const m = await sharp(r.data, { failOn: 'none' }).metadata();
    expect(m).toMatchObject({ width: 1200, height: 900, orientation: 6 });
    // Données de l'image recopiées telles quelles
    expect(r.data.subarray(-10_000).equals(coupe.subarray(-10_000))).toBe(true);
  });

  it.each(['jpg', 'png'] as const)('%s trop grand pour être décodé (108 Mpx) : métadonnées retirées', async (ext) => {
    const uni = sharp({ create: { width: 12_000, height: 9000, channels: 3, background: '#4a7' } }).withExif(EXIF).withXmp(XMP);
    const src = await (ext === 'jpg' ? uni.jpeg({ quality: 40 }) : uni.png({ compressionLevel: 6 })).toBuffer();
    const r = await optimizeDocument(src, ext, OPTS);
    expect(traces(r.data)).toEqual([]);
    expect(await sharp(r.data, { limitInputPixels: false }).metadata()).toMatchObject({ width: 12_000, height: 9000 });
  });

  it('optimisation des images désactivée dans les réglages : métadonnées retirées quand même', async () => {
    for (const ext of ['jpg', 'png', 'webp'] as const) {
      const src = await (ext === 'jpg' ? image().jpeg() : ext === 'png' ? image().png() : image().webp()).toBuffer();
      const r = await optimizeDocument(src, ext, { ...OPTS, optimizeImages: false });
      expect(traces(r.data), ext).toEqual([]);
      expect((await sharp(r.data).raw().toBuffer()).equals(await sharp(src).raw().toBuffer()), ext).toBe(true);
    }
  });

  it('seconde image cachée après la première (téléphones) : retirée avec sa position', async () => {
    const principale = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#4a7' } }).jpeg().toBuffer();
    const r = await optimizeDocument(Buffer.concat([principale, await image(300, 200).jpeg({ quality: 50 }).toBuffer()]), 'jpg', OPTS);
    expect(traces(r.data)).toEqual([]);
  });

  it('structure illisible : fichier refusé avec un message clair, rien d’enregistré', async () => {
    const c = await compte();
    const src = await image().jpeg().toBuffer();
    // Longueur du premier bloc fausse : impossible de savoir où sont les métadonnées
    const casse = Buffer.from(src);
    casse.writeUInt16BE(0xffff, 4);
    const abime = casse.subarray(0, 30_000);
    await expect(deposer(c.id, { buffer: abime, originalName: 'photo.jpg' })).rejects.toMatchObject({ status: 400, code: 'UNREADABLE_IMAGE' });
    expect(await db.select().from(documents)).toHaveLength(0);
  });
});

describe('E4 : preuve des consultations réduite au nécessaire', () => {
  it.each(['lead', 'data_room', 'lab_order', 'career_cv', 'career_application'])('%s : compte et date seulement, ni adresse IP ni nom de pièce', async (contextType) => {
    const c = await compte();
    const d = await deposer(c.id, { contextType });
    await docs.logAccess(db, d.id, c.id, '10.1.2.3');
    await docs.deleteDocument(db, d.id, { actorId: c.id });
    const [a] = await retraits();
    const meta = a!.meta as { consultations: Record<string, unknown>[] };
    expect(meta.consultations.map((x) => Object.keys(x).sort())).toEqual([['le', 'userId']]);
    expect(JSON.stringify(a)).not.toMatch(/10\.1\.2\.3|Salma|Idrissi/);
  });
});

it('E5 : fichier renvoyé pendant la reprise du stockage → son fichier n’est pas effacé', async () => {
  const c = await compte();
  const racine = await mkdtemp(path.join(tmpdir(), 'wisal-reprise-e5-'));
  try {
    const contenu = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#fff' } }).png({ compressionLevel: 0 }).toBuffer();
    const cle = `data_room/${randomUUID()}/${randomUUID()}.png`;
    const chemin = path.join(racine, 'private', cle);
    await mkdir(path.dirname(chemin), { recursive: true });
    await writeFile(chemin, contenu);
    const ligne = { contextType: 'data_room', contextId: randomUUID(), storageKey: cle, filename: 'plan.png', mime: 'image/png', sizeBytes: contenu.length, sha256: createHash('sha256').update(contenu).digest('hex'), uploadedById: c.id };
    await db.insert(documents).values(ligne);
    let passage: Promise<unknown> | undefined;
    // Un envoi du même fichier a pris le verrou et s'enregistre pendant que la reprise change la ligne
    await db.transaction(async (tx) => {
      await docs.verrouillerFichier(tx, cle);
      passage = reprise(db, { root: racine, apply: true });
      for (let i = 0; i < 200 && (await db.select().from(documents).where(eq(documents.storageKey, cle))).length; i++) await new Promise((ok) => setTimeout(ok, 50));
      await new Promise((ok) => setTimeout(ok, 300));
      await tx.insert(documents).values({ ...ligne, contextId: randomUUID(), storedBytes: contenu.length });
    });
    await passage;
    const { LocalStorageDriver } = await import('../src/shared/storage/storage.js');
    const store = new LocalStorageDriver(racine);
    for (const d of await db.select().from(documents)) expect(await store.exists('private', d.storageKey), d.storageKey).toBe(true);
  } finally {
    await rm(racine, { recursive: true, force: true });
  }
});

describe('E6 : PDF signé, quelle que soit la forme de la signature', () => {
  const base = async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]).drawText('Compromis signé', { x: 20, y: 100, size: 12 });
    return doc;
  };
  const signature = (doc: PDFDocument) => doc.context.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', ByteRange: [0, 10, 20, 30], Contents: PDFString.of('x') });
  it.each<[string, (doc: PDFDocument) => void]>([
    ['décrite directement dans le formulaire', (doc) => doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [doc.context.obj({ FT: 'Sig', T: PDFString.of('s'), V: signature(doc) })] }))],
    ['annoncée seulement par SigFlags', (doc) => doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [], SigFlags: 3 }))],
  ])('%s : gardé à l’octet près', async (_n, signer) => {
    const doc = await base();
    signer(doc);
    // Objets non compressés : le fichier serait allégé, donc réécrit, s'il n'était pas reconnu
    const src = Buffer.concat([Buffer.from(await doc.save({ useObjectStreams: false })), Buffer.alloc(4000, 0x20)]);
    const r = await optimizeDocument(src, 'pdf', OPTS);
    expect(r.note).toBe('pdf signé ou chiffré');
    expect(r.data.equals(src)).toBe(true);
  });
  it('formulaire ordinaire, sans signature : toujours optimisé', async () => {
    const doc = await base();
    doc.getForm().createTextField('nom').setText('Amal');
    const src = Buffer.concat([Buffer.from(await doc.save({ useObjectStreams: false })), Buffer.alloc(4000, 0x20)]);
    expect((await optimizeDocument(src, 'pdf', OPTS)).changed).toBe(true);
  });
});

describe('E7 : les travaux lourds tiennent ensemble dans la mémoire du conteneur', () => {
  it('calcul : API, réserve, travaux et envois reçus ne dépassent pas 1 Go ; chaque travail tient dans le budget', () => {
    const m = files.MEMOIRE_MO;
    expect(m.conteneur).toBe(1024); // limite du compose (wisal-deploy, service api)
    expect(m.api + m.reserve + m.travaux + m.envois).toBeLessThanOrEqual(m.conteneur);
    for (const p of [m.pdf, m.video, m.image, files.poidsImage(10_000, 8000)]) expect(p).toBeLessThanOrEqual(m.travaux);
  });

  it('PDF, vidéo et images mélangés : jamais plus que le budget, tous exécutés, dans l’ordre d’arrivée', async () => {
    const m = files.MEMOIRE_MO;
    const f = new files.FileAttente(m.travaux);
    let enCours = 0;
    let pic = 0;
    const ordre: number[] = [];
    const poids = [m.image, m.pdf, m.video, m.image, m.image, m.pdf, files.poidsImage(10_000, 8000), m.image];
    await Promise.all(
      poids.map((p, i) =>
        f.executer(async () => {
          ordre.push(i);
          enCours += p;
          pic = Math.max(pic, enCours);
          await new Promise((ok) => setTimeout(ok, 10));
          enCours -= p;
        }, p),
      ),
    );
    expect(pic).toBeLessThanOrEqual(m.travaux);
    expect(ordre).toEqual(poids.map((_, i) => i));
  });

  it('serveur occupé : une photo de document perd sa position sans attendre son tour', async () => {
    const src = await image().jpeg({ quality: 90 }).toBuffer();
    vi.spyOn(files.travauxLourds, 'executer').mockRejectedValue(new files.AttenteDepassee());
    const r = await optimizeDocument(src, 'jpg', OPTS);
    expect(traces(r.data)).toEqual([]);
  });
});

describe('E8 : quantités', () => {
  const lignes = (userId: string, contextType: string, contextId: string, n: number) =>
    db.insert(documents).values(Array.from({ length: n }, (_, i) => ({ contextType, contextId, storageKey: `x/${contextId}/${i}-${randomUUID()}.png`, filename: 'p.png', mime: 'image/png', sizeBytes: 10, sha256: randomUUID(), uploadedById: userId })));

  it('équipe Wisal : aucun quota par compte ; client : message qui dit quand réessayer', async () => {
    const equipe = await staffAgent('assistance@wisal.ma', 'sales');
    await lignes(equipe.id, 'lab_order', randomUUID(), 150);
    await deposer(equipe.id);
    const c = await compte();
    await lignes(c.id, 'lab_order', randomUUID(), 100);
    await expect(deposer(c.id)).rejects.toMatchObject({ status: 429, message: expect.stringContaining('dans une heure') });
  });

  it('financement : le demandeur retire sa pièce et peut en ajouter une autre ; personne d’autre ; plus après clôture', async () => {
    const c = await compte();
    await c.post('/api/leads', { rubric: 'finance', type: 'financement', data: {} });
    const [lead] = await db.select().from(leads);
    await lignes(c.id, 'lead', lead!.id, 29);
    const url = `/api/finance/requests/${lead!.id}/documents`;
    const envoyer = async () => c.a.post(url).set('X-CSRF-Token', c.csrf).attach('file', await png(), 'piece.png');
    const piece = await envoyer();
    expect(piece.status).toBe(201);
    expect((await envoyer()).body.code).toBe('TOO_MANY_FILES');
    const autre = await registeredAgent({ email: 'autre@example.ma' });
    const retirer = (qui: { a: typeof c.a; csrf: string }, id: string) => qui.a.delete(`${url}/${id}`).set('X-CSRF-Token', qui.csrf);
    expect((await retirer(autre, piece.body.id)).status).toBe(403);
    const ailleurs = await deposer(c.id, { contextType: 'data_room' });
    expect((await retirer(c, ailleurs.id)).status).toBe(404);
    expect((await retirer(c, piece.body.id)).status).toBe(204);
    expect((await retraits())[0]).toMatchObject({ actorId: c.id, targetId: piece.body.id });
    const nouvelle = await envoyer();
    expect(nouvelle.status).toBe(201);
    await db.update(leads).set({ closedAt: new Date() }).where(eq(leads.id, lead!.id));
    expect((await retirer(c, nouvelle.body.id)).body.code).toBe('REQUEST_CLOSED');
  });
});

it('E9 : disque plein après la réponse du fournisseur → pas de second appel payant', async () => {
  const ed = await staffAgent('redaction@wisal.ma', 'editor');
  await setSetting(db, 'visuels.budget', { plafondMensuel: 50, devise: 'USD', coutParImage: { factice: 1, sdcpp: 0, openai: null } }, ed.id);
  const generer = vi.spyOn(facticeProvider, 'generer');
  const demande = { modele: 'accueil', format: '1:1' as const, variantes: 1 };
  const g = await lancerGeneration(db, ed.id, demande);
  const put = vi.spyOn(storage, 'put').mockRejectedValue(Object.assign(new Error('disque plein'), { code: 'ENOSPC' }));
  expect(await executerGeneration(db, g.id)).toBe('echec');
  put.mockRestore();
  expect(generer).toHaveBeenCalledTimes(1);
  expect((await catalogue(db)).budget.consomme).toBe(1);
  expect((await db.select().from(visuelGenerations))[0]!.motif).toContain('enregistrée');
});

it('E10 : une publication programmée en retard est signalée une fois à l’équipe', async () => {
  const retard = async (slug: string, minutes: number) =>
    (await db.insert(cmsPages).values({ type: 'article', slug, title: `Article ${slug}`, status: 'scheduled', publishAt: new Date(Date.now() - minutes * 60_000) }).returning())[0]!;
  const page = await retard('en-retard', 40);
  await retard('juste-due', 1);
  expect((await runRule(db, 'cms_schedule_late'))!.sent).toBe(1);
  const [n] = await db.select().from(staffNotifications);
  expect(n).toMatchObject({ title: expect.stringContaining('Article en-retard'), link: `/cms/pages/${page.id}` });
  expect((await runRule(db, 'cms_schedule_late'))!.sent).toBe(0);
});

describe('E11 : toute purge de documents garde la preuve des consultations', () => {
  const annonce = async (ownerId: string, over: Partial<typeof listings.$inferInsert> = {}) =>
    (await db.insert(listings).values({ rubric: 'transfer', transaction: 'cession', category: 'cabinet', title: 'Cabinet à céder', slug: `cab-${randomUUID().slice(0, 8)}`, description: 'Cabinet dentaire équipé, patientèle fidèle, deux fauteuils.', city: 'Rabat', ownerId, ...over }).returning())[0]!;
  const droits = async (id: string, ownerId: string) => {
    await db.transaction((tx) => enqueueTuples(tx, { writes: [{ user: PLATFORM, relation: 'platform', object: `listing:${id}` }, { user: userRef(ownerId), relation: 'owner', object: `listing:${id}` }] }));
    await flushOutbox();
  };
  const consulte = async (id: string, userId: string) => docs.logAccess(db, id, userId, '10.1.2.3');
  const preuve = async (id: string) => (await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'document.deleted'), eq(auditLogs.targetId, id))))[0];

  it('annonce supprimée par son propriétaire, corbeille vidée, candidature expirée', async () => {
    const c = await compte();
    const l1 = await annonce(c.id, { status: 'draft' });
    await droits(l1.id, c.id);
    const d1 = await deposer(c.id, { contextId: l1.id });
    await consulte(d1.id, c.id);
    await deleteListing(db, l1.id, c.id);
    expect(await preuve(d1.id)).toMatchObject({ actorId: c.id, meta: { nbConsultations: 1 } });

    const l2 = await annonce(c.id);
    const d2 = await deposer(c.id, { contextId: l2.id });
    await consulte(d2.id, c.id);
    // Mise à la corbeille comme dans l'application : l'annonce est archivée (la purge refuse une annonce encore en ligne)
    await trashListing(db, l2.id, undefined, c.id);
    const [t] = await db.select().from(contentTrash).where(eq(contentTrash.targetId, l2.id));
    await purgeFromTrash(db, t!.id, null);
    expect(await preuve(d2.id)).toMatchObject({ actorId: null, meta: { nbConsultations: 1 } });

    const emploi = await annonce(c.id, { rubric: 'career', transaction: 'cdi', category: 'dental_assistant' });
    const cv = await deposer(c.id, { contextType: 'career_application', contextId: emploi.id }, { limit: 'cv' });
    await consulte(cv.id, c.id);
    await db.insert(jobApplications).values({ listingId: emploi.id, candidateId: c.id, cvDocumentId: cv.id, statusChangedAt: new Date(Date.now() - 900 * 86_400_000) });
    await expireApplications(db, 24, new Date());
    expect(await preuve(cv.id)).toMatchObject({ meta: { contextType: 'career_application', nbConsultations: 1 } });
    for (const k of [d1, d2, cv]) expect(await storage.exists('private', k.storageKey)).toBe(false);
  });
});

