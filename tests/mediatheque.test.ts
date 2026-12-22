import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { revalidationRequests } from '../src/shared/revalidate.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

const savedEnv = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
beforeAll(() => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
});
afterAll(() => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = savedEnv.u;
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = savedEnv.t;
});
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table media_assets`);
  revalidationRequests.length = 0;
});

const png = (color: string) => sharp({ create: { width: 800, height: 600, channels: 3, background: color } }).png().toBuffer();
type Ed = Awaited<ReturnType<typeof staffAgent>>;
const send = (ed: Ed, url: string, file: Buffer, name: string, fields: Record<string, string> = {}) => {
  let r = ed.a.post(url).set('X-CSRF-Token', ed.csrf).attach('file', file, name);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r;
};
const ffmpegVideo = (seconds: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wisal-test-'));
  const out = path.join(dir, 'v.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=320x240:rate=10:duration=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', out]);
  return readFileSync(out);
};

describe('médiathèque', () => {
  it('envoi d’une image, texte alternatif et point focal, utilisée par une page : servie avec la page, suppression refusée', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const up = await send(ed, '/api/admin/mediatheque', await png('#0b5fa5'), 'bleu.png', { title: 'Cabinet lumineux', alt: 'Salle de soins lumineuse' }).expect(201);
    expect(up.body).toMatchObject({ kind: 'image', alt: 'Salle de soins lumineuse', focalX: 50, version: 1 });
    expect(up.body.large).toMatch(/-lg\.webp\?v=1$/);
    await ed.a.patch(`/api/admin/mediatheque/${up.body.id}`).set('X-CSRF-Token', ed.csrf).send({ focalX: 20, focalY: 80, alt: 'Fauteuil dentaire près de la fenêtre' }).expect(200);
    expect((await ed.a.patch(`/api/admin/mediatheque/${up.body.id}`).set('X-CSRF-Token', ed.csrf).send({ focalX: 120 })).status).toBe(400);

    const page = await ed.post('/api/admin/cms/pages', { type: 'page', slug: 'accueil', title: 'Accueil', seo: { noindex: false }, blocks: [{ type: 'image', image: up.body.key, alt: 'Fauteuil' }] }).expect(201);
    await ed.post(`/api/admin/cms/pages/${page.body.id}/publication`, { action: 'publish' }).expect(200);
    const { a } = await agent();
    const pub = await a.get('/api/cms/pages/page/accueil').expect(200);
    expect(pub.body.media[up.body.key]).toMatchObject({ alt: 'Fauteuil dentaire près de la fenêtre', focalX: 20, focalY: 80, kind: 'image' });

    const detail = await ed.get(`/api/admin/mediatheque/${up.body.id}`).expect(200);
    expect(detail.body.usages.pages.map((p: { slug: string }) => p.slug)).toEqual(['accueil']);
    expect((await ed.a.delete(`/api/admin/mediatheque/${up.body.id}`).set('X-CSRF-Token', ed.csrf)).body.code).toBe('MEDIA_IN_USE');
    const list = await ed.get('/api/admin/mediatheque?q=lumineux').expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].usages).toBe(1);
  });

  it('remplacement partout : même clé, nouvelle version, pages revalidées ; type imposé', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const up = await send(ed, '/api/admin/mediatheque', await png('#ffffff'), 'blanc.png').expect(201);
    const page = await ed.post('/api/admin/cms/pages', { type: 'page', slug: 'accueil', title: 'Accueil', seo: { noindex: false }, blocks: [{ type: 'hero', title: 'Bienvenue', image: up.body.key }] }).expect(201);
    await ed.post(`/api/admin/cms/pages/${page.body.id}/publication`, { action: 'publish' }).expect(200);
    revalidationRequests.length = 0;
    const r = await send(ed, `/api/admin/mediatheque/${up.body.id}/replace`, await png('#c2410c'), 'orange.png').expect(200);
    expect(r.body).toMatchObject({ key: up.body.key, version: 2 });
    expect(r.body.large).toMatch(/\?v=2$/);
    expect(revalidationRequests.flat()).toContain('cms-page-accueil');
    expect((await send(ed, `/api/admin/mediatheque/${up.body.id}/replace`, ffmpegVideo(1), 'v.mp4')).body.code).toBe('KIND_MISMATCH');
    expect((await send(ed, '/api/admin/mediatheque', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'x.svg')).status).toBe(400);
  });

  it('vidéo courte : compressée en MP4 avec affiche ; plus de 30 s refusée', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const v = await send(ed, '/api/admin/mediatheque', ffmpegVideo(2), 'demo.mp4', { title: 'Visite du cabinet' }).expect(201);
    expect(v.body).toMatchObject({ kind: 'video', durationS: 2 });
    expect(v.body.video).toMatch(/\.mp4\?v=1$/);
    expect(v.body.poster).toMatch(/-poster\.webp\?v=1$/);
    const long = await send(ed, '/api/admin/mediatheque', ffmpegVideo(32), 'long.mp4');
    expect(long.body.code).toBe('VIDEO_TOO_LONG');
  }, 60_000);

  it('blocs vidéo : YouTube, Vimeo ou fichier de la médiathèque ; liens invalides refusés', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const base = { type: 'page', title: 'Vidéos', seo: { noindex: false } };
    await ed.post('/api/admin/cms/pages', { ...base, slug: 'videos-1', blocks: [{ type: 'video', source: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Présentation' }, { type: 'video', source: 'vimeo', url: 'https://vimeo.com/76979871', title: 'Démonstration' }] }).expect(201);
    expect((await ed.post('/api/admin/cms/pages', { ...base, slug: 'videos-2', blocks: [{ type: 'video', source: 'youtube', url: 'https://evil.example/watch?v=dQw4w9WgXcQ', title: 'Piège' }] })).status).toBe(400);
    expect((await ed.post('/api/admin/cms/pages', { ...base, slug: 'videos-3', blocks: [{ type: 'video', source: 'file', title: 'Sans fichier' }] })).status).toBe(400);
  });

  it('vidéo de marque : voix off conservée (AAC), portrait 9:16 borné à 1280 px sur le grand côté', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const dir = mkdtempSync(path.join(tmpdir(), 'wisal-test-'));
    const src = path.join(dir, 'portrait.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=720x1440:rate=10:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', src]);
    const v = await send(ed, '/api/admin/mediatheque', readFileSync(src), 'portrait.mp4', { title: 'Vidéo de marque 9:16' }).expect(201);
    expect(v.body).toMatchObject({ kind: 'video', width: 640, height: 1280 });
    const stored = path.resolve(env.STORAGE_LOCAL_ROOT, 'public', `${v.body.key}.mp4`);
    const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', stored]).toString();
    expect(streams).toMatch(/aac,audio/);
    // Vidéo sans piste audio : reste sans son (pas d'erreur)
    const mute = await send(ed, '/api/admin/mediatheque', ffmpegVideo(1), 'muette.mp4').expect(201);
    const muteStreams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', path.resolve(env.STORAGE_LOCAL_ROOT, 'public', `${mute.body.key}.mp4`)]).toString();
    expect(muteStreams).not.toMatch(/audio/);
    // Dimension impaire sous 1280 px (capture d'écran 853×480) : arrondie au pair, sinon libx264 refuse l'encodage
    const impaire = path.join(dir, 'impaire.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=853x480:rate=10:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv444p', impaire]);
    const vi = await send(ed, '/api/admin/mediatheque', readFileSync(impaire), 'impaire.mp4').expect(201);
    expect(vi.body).toMatchObject({ kind: 'video', width: 852, height: 480 });
  }, 60_000);

  it('sous-titres WebVTT d’une vidéo : envoyés, servis avec la page, versionnés, retirés ; fichier invalide refusé', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const v = await send(ed, '/api/admin/mediatheque', ffmpegVideo(1), 'marque.mp4').expect(201);
    expect(v.body.captions).toBeUndefined();
    const put = (file: Buffer, id = v.body.id as string) => ed.a.put(`/api/admin/mediatheque/${id}/captions`).set('X-CSRF-Token', ed.csrf).attach('file', file, 'voix.vtt');
    const vtt = Buffer.from('\uFEFFWEBVTT\r\n\r\n00:00:00.000 --> 00:00:02.500\r\nWisal, l’écosystème dentaire au Maroc.\r\n', 'utf8');
    const r = await put(vtt).expect(200);
    expect(r.body.captions).toMatch(new RegExp(`${v.body.key}\\.vtt\\?v=1$`));
    const stored = readFileSync(path.resolve(env.STORAGE_LOCAL_ROOT, 'public', `${v.body.key}.vtt`), 'utf8');
    expect(stored.startsWith('WEBVTT\n')).toBe(true);
    expect(stored).not.toContain('\r');
    expect((await put(vtt).expect(200)).body.captions).toMatch(/\.vtt\?v=2$/);

    // Servis avec la page (bloc vidéo de la médiathèque, lecture muette en boucle cochée)
    const page = await ed.post('/api/admin/cms/pages', { type: 'page', slug: 'marque', title: 'Notre marque', seo: { noindex: false }, blocks: [{ type: 'video', source: 'file', media: v.body.key, title: 'Wisal en 17 secondes', autoplayMuted: true }] }).expect(201);
    expect(page.body.blocks[0]).toMatchObject({ autoplayMuted: true });
    await ed.post(`/api/admin/cms/pages/${page.body.id}/publication`, { action: 'publish' }).expect(200);
    const { a } = await agent();
    const pub = await a.get('/api/cms/pages/page/marque').expect(200);
    expect(pub.body.media[v.body.key]).toMatchObject({ kind: 'video', captions: expect.stringMatching(/\.vtt\?v=2$/) });

    expect((await put(Buffer.from('<html>pas des sous-titres</html>'))).body.code).toBe('INVALID_CAPTIONS');
    expect((await put(Buffer.from('WEBVTT\n\nsans repère horaire\n'))).body.code).toBe('INVALID_CAPTIONS');
    expect((await put(Buffer.from([0x57, 0x45, 0x42, 0x56, 0x54, 0x54, 0x0a, 0xff, 0xfe]))).body.code).toBe('INVALID_CAPTIONS');
    expect((await put(Buffer.alloc(200 * 1024, 'a'))).body.code).toBe('FILE_TOO_LARGE');
    const img = await send(ed, '/api/admin/mediatheque', await png('#ffffff'), 'blanc.png').expect(201);
    expect((await put(vtt, img.body.id)).body.code).toBe('KIND_MISMATCH');

    const del = await ed.a.delete(`/api/admin/mediatheque/${v.body.id}/captions`).set('X-CSRF-Token', ed.csrf).expect(200);
    expect(del.body.captions).toBeUndefined();
    expect(existsSync(path.resolve(env.STORAGE_LOCAL_ROOT, 'public', `${v.body.key}.vtt`))).toBe(false);
    // Retirer deux fois ne change rien ; renvoyer ensuite ne réutilise jamais une adresse déjà servie (cache immutable d'un an)
    expect((await ed.a.delete(`/api/admin/mediatheque/${v.body.id}/captions`).set('X-CSRF-Token', ed.csrf).expect(200)).body.captions).toBeUndefined();
    expect((await put(vtt).expect(200)).body.captions).toMatch(/\.vtt\?v=3$/);
    const { a: a2 } = await agent();
    expect((await a2.put(`/api/admin/mediatheque/${v.body.id}/captions`).attach('file', vtt, 'voix.vtt')).status).toBeGreaterThanOrEqual(401);
  }, 60_000);

  it('bloc vidéo : lecture muette en boucle seulement pour une vidéo de la médiathèque, désactivée par défaut', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const base = { type: 'page', title: 'Vidéos', seo: { noindex: false } };
    const yt = { type: 'video', source: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Présentation' };
    const ok = await ed.post('/api/admin/cms/pages', { ...base, slug: 'videos-a', blocks: [yt, { type: 'video', source: 'file', media: 'cms/0b0c6f5e-1a2b-4c3d-8e9f-0a1b2c3d4e5f', title: 'Marque' }] }).expect(201);
    expect(ok.body.blocks.map((b: { autoplayMuted: boolean }) => b.autoplayMuted)).toEqual([false, false]);
    const bad = await ed.post('/api/admin/cms/pages', { ...base, slug: 'videos-b', blocks: [{ ...yt, autoplayMuted: true }] });
    expect(bad.status).toBe(400);
    expect((await ed.post('/api/admin/cms/pages', { ...base, slug: 'videos-c', blocks: [{ type: 'video', source: 'file', media: 'cms/0b0c6f5e-1a2b-4c3d-8e9f-0a1b2c3d4e5f', title: 'Marque', autoplayMuted: 'oui' }] })).status).toBe(400);
  });

  it('ménage des fichiers inutilisés (plus de 24 h) et droits', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const up = await send(ed, '/api/admin/mediatheque', await png('#027373'), 'vert.png').expect(201);
    // envoi récent : jamais supprimé
    expect((await ed.post('/api/admin/mediatheque/cleanup', { dryRun: true })).body.count).toBe(0);
    await db.execute(sql`update media_assets set created_at = now() - interval '2 days'`);
    expect((await ed.post('/api/admin/mediatheque/cleanup', { dryRun: true })).body.count).toBe(1);
    const done = await ed.post('/api/admin/mediatheque/cleanup', { dryRun: false }).expect(200);
    expect(done.body.count).toBe(1);
    expect((await ed.get(`/api/admin/mediatheque/${up.body.id}`)).status).toBe(404);

    const { a } = await agent();
    expect((await a.get('/api/admin/mediatheque')).status).toBe(401);
    const dr = await registeredAgent();
    expect((await dr.get('/api/admin/mediatheque')).status).toBe(403);
    const mod = await staffAgent('moderation@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/mediatheque')).status).toBe(403);
  });
});
