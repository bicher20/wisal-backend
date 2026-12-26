import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type Db } from '../src/db/client.js';
import { adCampaigns, cmsPages, mediaAssets } from '../src/db/schema.js';
import { saveDraft } from '../src/modules/cms/cms.service.js';
import { cleanupUnused, deleteAsset, uploadAsset } from '../src/modules/mediatheque/mediatheque.service.js';
import { storage } from '../src/shared/storage/storage.js';
import { account, makeListing } from './annonces.helpers.js';
import { resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Média choisi dans un contenu au moment où le ménage, ou une suppression, passe : jamais d'image cassée. */
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table media_assets`);
});

async function scene() {
  const ed = await staffAgent('redaction@wisal.ma', 'editor');
  const image = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#0b5fa5' } }).png().toBuffer();
  const m = await uploadAsset(db, image, 'image', {}, ed.id);
  await db.execute(sql`update media_assets set created_at = now() - interval '2 days'`);
  const page = (await ed.post('/api/admin/cms/pages', { type: 'article', slug: 'article-en-cours', title: 'Article', seo: { noindex: false }, blocks: [] }).expect(201)).body as { id: string };
  const blocks = [{ type: 'image', image: m.key, alt: 'Photo du cabinet' }];
  const enregistrer = () => ed.a.put(`/api/admin/cms/pages/${page.id}/draft`).set('X-CSRF-Token', ed.csrf).send({ blocks }).then((r) => r);
  const present = async () => [(await db.select().from(mediaAssets).where(eq(mediaAssets.id, m.id))).length, await storage.exists('public', `${m.key}-lg.webp`)];
  return { ed, m, page, blocks, enregistrer, present };
}

describe('course entre suppression et enregistrement', () => {
  it('brouillon enregistré, pas encore validé, quand le ménage passe : le média est gardé', async () => {
    const s = await scene();
    await db.transaction(async (tx) => {
      await saveDraft(tx as unknown as Db, s.page.id, { blocks: s.blocks }, s.ed.id);
      expect((await cleanupUnused(db, null, false)).count).toBe(0);
    });
    expect(await s.present()).toEqual([1, true]);
    expect((await cleanupUnused(db, null, false)).count).toBe(0);
  });

  it('brouillon validé entre la liste du ménage et la suppression : recompté sous verrou, le média est gardé', async () => {
    const s = await scene();
    const transaction = db.transaction.bind(db);
    // Le ménage a dressé sa liste ; juste avant sa transaction, le rédacteur enregistre
    const guet = vi.spyOn(db, 'transaction').mockImplementationOnce(async (suite, config) => {
      expect((await s.enregistrer()).status).toBe(200);
      return transaction(suite, config);
    });
    try {
      expect((await cleanupUnused(db, null, false)).count).toBe(0);
      expect(guet).toHaveBeenCalled();
    } finally {
      guet.mockRestore();
    }
    expect(await s.present()).toEqual([1, true]);
  });

  it('image de partage d’une rubrique : supprimée avant l’enregistrement, elle est refusée ; enregistrée, elle est gardée', async () => {
    const s = await scene();
    const choisir = () => s.ed.a.put('/api/admin/seo/rubrics').set('X-CSRF-Token', s.ed.csrf).send({ value: { immo: { ogImage: s.m.key } } });
    await choisir().expect(200);
    expect((await cleanupUnused(db, null, false)).count).toBe(0);
    await s.ed.a.put('/api/admin/seo/rubrics').set('X-CSRF-Token', s.ed.csrf).send({ value: {} }).expect(200);
    await deleteAsset(db, s.m.id, s.ed.id);
    expect((await choisir()).body.code).toBe('MEDIA_GONE');
  });

  it('même chose pour une suppression à la main : elle attend, puis est refusée', async () => {
    const s = await scene();
    const r = await during((tx) => saveDraft(tx as unknown as Db, s.page.id, { blocks: s.blocks }, s.ed.id), () => deleteAsset(db, s.m.id, s.ed.id).then(() => 'supprimé', (e: { code?: string }) => e.code));
    expect(r).toBe('MEDIA_IN_USE');
    expect(await s.present()).toEqual([1, true]);
  });

  it('ménage en cours ou déjà passé : l’enregistrement est refusé avec un message clair, rien n’est écrit', async () => {
    const s = await scene();
    const pendant = await during((tx) => cleanupUnused(tx as unknown as Db, null, false), s.enregistrer);
    expect([pendant.status, pendant.body.code]).toEqual([409, 'MEDIA_GONE']);
    const apres = await s.enregistrer();
    expect([apres.status, apres.body.code]).toEqual([409, 'MEDIA_GONE']);
    const dates = { startsAt: new Date(), endsAt: new Date(Date.now() + 86_400_000) };
    const pub = await s.ed.post('/api/admin/ads', { advertiserName: 'Dentalis', placement: 'home_banner', title: 'Offre', imageKey: s.m.key, href: 'https://exemple.ma', ...dates });
    expect([pub.status, pub.body.code]).toEqual([409, 'MEDIA_GONE']);
    expect((await db.select().from(cmsPages).where(eq(cmsPages.id, s.page.id)))[0]!.draft).toBeNull();
    expect(await db.select().from(adCampaigns)).toEqual([]);
    // Page qui citait déjà un média disparu : elle reste modifiable
    await db.update(cmsPages).set({ blocks: s.blocks }).where(eq(cmsPages.id, s.page.id));
    expect((await s.enregistrer()).status).toBe(200);
  });
});

it('média cité dans une annonce ou un message : ménage et suppression ne le touchent pas', async () => {
  for (const ou of ['annonce', 'message'] as const) {
    await resetDb();
    await db.execute(sql`truncate table media_assets`);
    const s = await scene();
    const u = await account('client@example.ma');
    const texte = `Voir http://localhost:4000/media/${s.m.key}-lg.webp`;
    if (ou === 'annonce') await makeListing(u.id, { description: texte });
    else await u.post('/api/chat', { subject: 'Question sur mon annonce', body: texte }).expect((r) => expect(r.status, JSON.stringify(r.body)).toBe(201));
    expect((await cleanupUnused(db, null, false)).count, ou).toBe(0);
    await expect(deleteAsset(db, s.m.id, s.ed.id), ou).rejects.toMatchObject({ code: 'MEDIA_IN_USE' });
    expect(await s.present(), ou).toEqual([1, true]);
  }
});
