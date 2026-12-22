import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages, cmsPageVersions } from '../src/db/schema.js';
import { sitemapEntries } from '../src/modules/cms/cms.service.js';
import { LEGAL_AR } from '../src/modules/cms/legal/ar.js';
import { LEGAL_FR } from '../src/modules/cms/legal/fr.js';
import { LEGAL_SLUGS, seedLegalDrafts } from '../src/modules/cms/legal/seed.js';
import { agent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

const page = (over: Record<string, unknown> = {}) => ({
  type: 'legal',
  slug: 'confidentialite',
  title: 'Politique de confidentialité',
  blocks: [{ type: 'rich_text', html: '<p>Texte</p>' }],
  seo: {},
  ...over,
});

describe('CMS multilingue (fr, ar, en)', () => {
  it('même adresse dans plusieurs langues, doublon refusé dans la même langue, langue non modifiable', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const fr = await editor.post('/api/admin/cms/pages', page());
    expect(fr.status).toBe(201);
    expect(fr.body.locale).toBe('fr');
    const ar = await editor.post('/api/admin/cms/pages', page({ locale: 'ar', title: 'سياسة الخصوصية' }));
    expect(ar.status).toBe(201);
    expect(ar.body.locale).toBe('ar');
    expect((await editor.post('/api/admin/cms/pages', page({ locale: 'ar', title: 'Doublon' }))).body.code).toBe('SLUG_TAKEN');
    expect((await editor.post('/api/admin/cms/pages', page({ locale: 'de' }))).status).toBe(400);
    const patch = await editor.a.patch(`/api/admin/cms/pages/${ar.body.id}`).set('X-CSRF-Token', editor.csrf).send({ locale: 'fr' });
    expect(patch.status).toBe(400);
    const list = await editor.get('/api/admin/cms/pages?type=legal&locale=ar');
    expect(list.body.items.map((i: { locale: string }) => i.locale)).toEqual(['ar']);
  });

  it('lecture publique par langue, repli sur le français seulement si demandé, langues disponibles', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const fr = await editor.post('/api/admin/cms/pages', page());
    const ar = await editor.post('/api/admin/cms/pages', page({ locale: 'ar', title: 'سياسة الخصوصية' }));
    await editor.post(`/api/admin/cms/pages/${fr.body.id}/publication`, { action: 'publish' }).expect(200);
    const { a: visitor } = await agent();

    const pubFr = await visitor.get('/api/cms/pages/legal/confidentialite');
    expect(pubFr.status).toBe(200);
    expect(pubFr.body).toMatchObject({ locale: 'fr', version: 1, availableLocales: ['fr'] });
    expect(pubFr.body.updatedAt).toBeTruthy();

    // Arabe en brouillon : invisible, et pas de repli implicite
    expect((await visitor.get('/api/cms/pages/legal/confidentialite?locale=ar')).status).toBe(404);
    const fallback = await visitor.get('/api/cms/pages/legal/confidentialite?locale=ar&fallback=1');
    expect(fallback.body).toMatchObject({ locale: 'fr', requestedLocale: 'ar' });

    await editor.post(`/api/admin/cms/pages/${ar.body.id}/publication`, { action: 'publish' }).expect(200);
    const pubAr = await visitor.get('/api/cms/pages/legal/confidentialite?locale=ar');
    expect(pubAr.body).toMatchObject({ locale: 'ar', title: 'سياسة الخصوصية', availableLocales: ['ar', 'fr'] });
    expect(pubAr.body.requestedLocale).toBeUndefined();
    expect((await visitor.get('/api/cms/pages/legal/confidentialite?locale=xx')).status).toBe(400);

    // Listes publiques filtrées par langue (français par défaut)
    expect((await visitor.get('/api/cms/pages/legal')).body.items).toHaveLength(1);
    expect((await visitor.get('/api/cms/pages/legal?locale=ar')).body.items[0].locale).toBe('ar');

    // Plan du site : pages légales à la racine, arabe préfixé par /ar
    const paths = (await sitemapEntries(db)).map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(['/confidentialite', '/ar/confidentialite']));
  });
});

describe('textes légaux définitifs (v1 du 21/12/2026)', () => {
  it('seed:legal publie les 5 textes FR + AR sans bandeau ni repère, et n’écrase jamais une page validée par l’équipe', async () => {
    const first = await seedLegalDrafts(db);
    expect(first.created).toHaveLength(10);
    const rows = await db.select().from(cmsPages).where(eq(cmsPages.type, 'legal'));
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.status === 'published')).toBe(true);
    expect(new Set(rows.map((r) => r.slug))).toEqual(new Set(LEGAL_SLUGS));
    const { a: visitor } = await agent();
    for (const slug of LEGAL_SLUGS) {
      for (const q of ['', '?locale=ar']) {
        const r = await visitor.get(`/api/cms/pages/legal/${slug}${q}`);
        expect(r.status, slug + q).toBe(200);
        const body = JSON.stringify(r.body);
        expect(body).not.toMatch(/provisoire|Projet préliminaire|نسخة مؤقتة|مشروع أولي|À COMPLÉTER|À VALIDER|SI APPLICABLE|يُستكمل|\{\{/);
      }
    }
    const paths = (await sitemapEntries(db)).map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(['/conditions', '/cgv', '/ar/conditions']));

    // Une correction de l'équipe n'est pas écrasée par une nouvelle exécution
    await db.update(cmsPages).set({ title: 'Titre corrigé' }).where(and(eq(cmsPages.slug, 'cgv'), eq(cmsPages.locale, 'fr')));
    const again = await seedLegalDrafts(db);
    expect(again.created).toHaveLength(0);
    expect(again.upgraded).toHaveLength(0);
    expect(again.skipped).toHaveLength(10);
    const [cgv] = await db.select().from(cmsPages).where(and(eq(cmsPages.slug, 'cgv'), eq(cmsPages.locale, 'fr')));
    expect(cgv!.title).toBe('Titre corrigé');
  });

  it('une page encore marquée « version provisoire » (19/12) est mise à niveau en nouvelle version, l’ancienne gardée dans l’historique', async () => {
    const legacy = '<blockquote><p><strong>Version provisoire — en cours de validation juridique.</strong> Ce texte s’applique en attendant sa version définitive, actuellement relue par un conseil juridique ; il pourra être modifié. Toute modification importante vous sera signalée.</p></blockquote>';
    const [p] = await db.insert(cmsPages).values({ type: 'legal', slug: 'conditions', locale: 'fr', title: 'CGU', blocks: [{ type: 'rich_text', html: legacy }, { type: 'rich_text', html: '<p>Ancien texte</p>' }], seo: {}, status: 'published', publishedAt: new Date(), version: 3 }).returning();
    const r = await seedLegalDrafts(db);
    expect(r.upgraded).toEqual(['fr/conditions']);
    expect(r.created).toHaveLength(9);
    const [after] = await db.select().from(cmsPages).where(eq(cmsPages.id, p!.id));
    expect(after!.version).toBe(4);
    expect(after!.status).toBe('published');
    expect(JSON.stringify(after!.blocks)).not.toContain('Version provisoire');
    expect(JSON.stringify(after!.blocks)).toContain('Acceptation et preuve');
    const versions = await db.select().from(cmsPageVersions).where(eq(cmsPageVersions.pageId, p!.id));
    expect(versions.map((v) => v.version)).toContain(4);
  });

  it('brouillon (--brouillon) : pages créées non publiées, invisibles du public', async () => {
    const r = await seedLegalDrafts(db, { publish: false });
    expect(r.created).toHaveLength(10);
    const { a: visitor } = await agent();
    for (const slug of LEGAL_SLUGS) expect((await visitor.get(`/api/cms/pages/legal/${slug}`)).status).toBe(404);
  });

  it('aucun identifiant légal écrit en dur : la société et le contact passent par les jetons des réglages', () => {
    for (const drafts of [LEGAL_FR, LEGAL_AR]) {
      expect(drafts.map((d) => d.slug).sort()).toEqual([...LEGAL_SLUGS].sort());
      for (const d of drafts) {
        expect(d.html).not.toMatch(/39985|100 000|Chbiki|661|ALL MEDICAL|contact@|donnees@/);
        expect(d.html).toContain('{{');
      }
    }
  });
});
