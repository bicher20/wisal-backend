/** Médiathèque (lot B4) : médias utilisés jamais supprimés, remplacement sans image cassée, files d'encodage, pannes vidéo. */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { adCampaigns, emailTemplates, mediaAssets } from '../src/db/schema.js';
import { replaceAsset, uploadAsset } from '../src/modules/mediatheque/mediatheque.service.js';
import { processImage } from '../src/modules/uploads/images.js';
import { storage } from '../src/shared/storage/storage.js';
import { logger } from '../src/shared/utils/logger.js';
import { agent, resetDb, staffAgent } from './helpers.js';

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await resetDb();
  await db.execute(sql`truncate table media_assets`);
});
const photo = (w = 800, h = 600, background = '#0b5fa5') => sharp({ create: { width: w, height: h, channels: 3, background } }).png().toBuffer();
type Ed = Awaited<ReturnType<typeof staffAgent>>;
const envoyer = async (ed: Ed) => (await ed.a.post('/api/admin/mediatheque').set('X-CSRF-Token', ed.csrf).attach('file', await photo(), 'i.png').expect(201)).body as { id: string; key: string; large: string };
const supprimer = (ed: Ed, id: string) => ed.a.delete(`/api/admin/mediatheque/${id}`).set('X-CSRF-Token', ed.csrf);
const vieillir = () => db.execute(sql`update media_assets set created_at = now() - interval '2 days'`);
const pub = (url: string) => decodeURIComponent(url.replace(`${env.MEDIA_PUBLIC_URL}/`, '').replace(/\?v=.*/, ''));

describe('média utilisé : jamais supprimé (A10-3)', () => {
  it('brouillon, ancienne version, publicité, e-mail : ménage à 0 et suppression refusée ; inutilisé : supprimé', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const [brouillon, version, pubImg, mail, libre] = [await envoyer(ed), await envoyer(ed), await envoyer(ed), await envoyer(ed), await envoyer(ed)];
    const page = await ed.post('/api/admin/cms/pages', { type: 'article', slug: 'a-propos-des-medias', title: 'Médias', seo: { noindex: false }, blocks: [{ type: 'image', image: version.key, alt: 'Ancienne' }] }).expect(201);
    await ed.a.patch(`/api/admin/cms/pages/${page.body.id}`).set('X-CSRF-Token', ed.csrf).send({ blocks: [] }).expect(200);
    await ed.a.put(`/api/admin/cms/pages/${page.body.id}/draft`).set('X-CSRF-Token', ed.csrf).send({ blocks: [{ type: 'image', image: brouillon.key, alt: 'En préparation' }] }).expect(200);
    await db.insert(adCampaigns).values({ advertiserName: 'Dentalis', placement: 'home_banner', title: 'Offre', imageKey: pubImg.key, href: 'https://exemple.ma', startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 86_400_000) });
    await db.insert(emailTemplates).values({ key: 'lead_ack', subject: 'Merci', body: `<p>Voir ${env.MEDIA_PUBLIC_URL}/${mail.key}-lg.webp</p>` } as typeof emailTemplates.$inferInsert);
    await vieillir();
    const sim = await ed.post('/api/admin/mediatheque/cleanup', { dryRun: true });
    expect(sim.body.items.map((i: { id: string }) => i.id)).toEqual([libre.id]);
    for (const m of [brouillon, version, pubImg, mail]) {
      const r = await supprimer(ed, m.id);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('MEDIA_IN_USE');
    }
    const fiche = async (id: string) => (await ed.get(`/api/admin/mediatheque/${id}`)).body.usages;
    expect(await fiche(brouillon.id)).toMatchObject({ count: 1, pages: [{ lieux: ['brouillon', 'version'] }] });
    expect(await fiche(version.id)).toMatchObject({ count: 1, pages: [{ lieux: ['version'] }] });
    expect(await fiche(pubImg.id)).toMatchObject({ count: 1, publicites: [{ title: 'Offre' }] });
    const liste = (await ed.get('/api/admin/mediatheque')).body.items as { id: string; usages: number }[];
    expect(liste.find((i) => i.id === pubImg.id)!.usages).toBe(1);
    expect((await ed.post('/api/admin/mediatheque/cleanup', { dryRun: false })).body.count).toBe(1);
    expect(await db.select().from(mediaAssets)).toHaveLength(4);
    expect(await storage.exists('public', `${pubImg.key}-lg.webp`)).toBe(true);
  });

  it('image de publicité remplacée : son adresse change', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const m = await envoyer(ed);
    await db.insert(adCampaigns).values({ advertiserName: 'Dentalis', placement: 'home_banner', title: 'Offre', imageKey: m.key, href: 'https://exemple.ma', startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 86_400_000) });
    const { a } = await agent();
    const lire = async () => (await a.get('/api/ads?placement=home_banner')).body.ad.image.large as string;
    const avant = await lire();
    await replaceAsset(db, m.id, await photo(900, 700, '#c2410c'), ed.id);
    expect(await lire()).not.toBe(avant);
  });
});

describe('remplacement (A11-7)', () => {
  const toutes = (m: { large?: string; small?: string; variants?: { url: string }[] }) => [m.large!, m.small!, ...m.variants!.map((v) => v.url)].map(pub);
  it('écriture en échec au troisième fichier : anciennes adresses intactes, ancienne image remise', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const m = await uploadAsset(db, await photo(1800, 1200, '#ffffff'), 'image', {}, ed.id);
    const avant = await sharp(await lire(`${m.key}-lg.webp`)).stats();
    const put = storage.put.bind(storage);
    let n = 0;
    vi.spyOn(storage, 'put').mockImplementation(async (...a) => {
      if (++n === 3) throw Object.assign(new Error('disque plein'), { code: 'ENOSPC' });
      return put(...a);
    });
    await expect(replaceAsset(db, m.id, await photo(1800, 1200, '#000000'), ed.id)).rejects.toThrow('disque plein');
    vi.restoreAllMocks();
    const [ligne] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, m.id));
    expect(ligne!.version).toBe(1);
    for (const k of toutes(m as never)) expect(await storage.exists('public', k), k).toBe(true);
    expect((await sharp(await lire(`${m.key}-lg.webp`)).stats()).channels[0]!.mean).toBeCloseTo(avant.channels[0]!.mean, 0);
  });

  it('image plus petite : variantes en trop retirées après coup ; deux remplacements simultanés : deux versions', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const m = await uploadAsset(db, await photo(1800, 1200), 'image', {}, ed.id);
    expect(await storage.exists('public', `${m.key}-w960.webp`)).toBe(true);
    const r = await replaceAsset(db, m.id, await photo(700, 500), ed.id);
    expect(await storage.exists('public', `${m.key}-w960.webp`)).toBe(false);
    for (const k of toutes(r as never)) expect(await storage.exists('public', k), k).toBe(true);
    await Promise.all([replaceAsset(db, m.id, await photo(700, 500, '#111111'), ed.id), replaceAsset(db, m.id, await photo(1800, 1200, '#eeeeee'), ed.id)]);
    const [ligne] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, m.id));
    expect(ligne!.version).toBe(4);
    expect((await sharp(await lire(`${m.key}-lg.webp`)).metadata()).width).toBe(ligne!.width);
  });
});
async function lire(k: string) {
  const m: Buffer[] = [];
  for await (const c of await storage.get('public', k)) m.push(c as Buffer);
  return Buffer.concat(m);
}

describe('files d’encodage (A11-10)', () => {
  it('vingt photos en deux envois : jamais plus de deux à la fois, ordre gardé', async () => {
    const sources = await Promise.all(Array.from({ length: 20 }, (_, i) => photo(1000 + i * 10, 800)));
    let pic = 0;
    const sonde = setInterval(() => {
      pic = Math.max(pic, sharp.counters().process);
    }, 1);
    const opts = { quality: 80, thumbQuality: 75, maxPx: 1600, maxBytes: 10 * 1024 * 1024 };
    const envoi = (l: Buffer[]) => Promise.all(l.map((b) => processImage(b, opts, { widths: true })));
    const [a, b] = await Promise.all([envoi(sources.slice(0, 10)), envoi(sources.slice(10))]);
    clearInterval(sonde);
    expect([...a, ...b].map((x) => x.width)).toEqual(sources.map((_, i) => 1000 + i * 10));
    expect(pic).toBeGreaterThan(0);
    expect(pic).toBeLessThanOrEqual(2);
  });

  it('la file rend sa place après une erreur et abandonne après l’attente maximale', async () => {
    const { FileAttente } = await import('../src/shared/utils/file-attente.js');
    const f = new FileAttente(1, 50);
    await expect(f.executer(async () => { throw new Error('x'); })).rejects.toThrow('x');
    const long = f.executer(() => new Promise((ok) => setTimeout(ok, 200, 'fini')));
    await expect(f.executer(async () => 1)).rejects.toMatchObject({ name: 'AttenteDepassee' });
    expect(await long).toBe('fini');
    expect(await f.executer(async () => 2)).toBe(2);
  });
});

describe('vidéo : panne du serveur ou fichier refusé (A11-13)', () => {
  const video = () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'wisal-test-')), 'v.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', out]);
    return readFileSync(out);
  };
  it('ffprobe absent : 503 et une ligne de journal ; fichier corrompu : 400', async () => {
    const source = video();
    const erreur = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.stubEnv('FFPROBE_PATH', path.join(tmpdir(), `absent-${randomUUID()}`));
    vi.resetModules();
    const sansOutil = await import('../src/modules/mediatheque/video.js');
    const { logger: journal } = await import('../src/shared/utils/logger.js');
    const lignes = vi.spyOn(journal, 'error').mockImplementation(() => undefined);
    await expect(sansOutil.processVideo(source)).rejects.toMatchObject({ status: 503, code: 'VIDEO_UNAVAILABLE' });
    expect(lignes.mock.calls.length + erreur.mock.calls.length).toBe(1);
    vi.unstubAllEnvs();
    vi.resetModules();
    const { processVideo } = await import('../src/modules/mediatheque/video.js');
    await expect(processVideo(source.subarray(0, 600))).rejects.toMatchObject({ status: 400, code: 'INVALID_VIDEO' });
  });
});
