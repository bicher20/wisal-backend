import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages } from '../src/db/schema.js';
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

describe('projets de textes légaux', () => {
  it('amorce les 5 textes en français et en arabe, en brouillon, sans jamais écraser une page existante', async () => {
    const first = await seedLegalDrafts(db);
    expect(first.created).toHaveLength(10);
    const rows = await db.select().from(cmsPages).where(eq(cmsPages.type, 'legal'));
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.status === 'draft')).toBe(true);
    expect(new Set(rows.map((r) => r.slug))).toEqual(new Set(LEGAL_SLUGS));

    // Une correction de l'équipe n'est pas écrasée par une nouvelle exécution
    await db.update(cmsPages).set({ title: 'Titre corrigé' }).where(and(eq(cmsPages.slug, 'cgv'), eq(cmsPages.locale, 'fr')));
    const again = await seedLegalDrafts(db);
    expect(again.created).toHaveLength(0);
    expect(again.skipped).toHaveLength(10);
    const [cgv] = await db.select().from(cmsPages).where(and(eq(cmsPages.slug, 'cgv'), eq(cmsPages.locale, 'fr')));
    expect(cgv!.title).toBe('Titre corrigé');

    // Invisibles du public tant qu'ils ne sont pas publiés
    const { a: visitor } = await agent();
    for (const slug of LEGAL_SLUGS) {
      expect((await visitor.get(`/api/cms/pages/legal/${slug}`)).status).toBe(404);
      expect((await visitor.get(`/api/cms/pages/legal/${slug}?locale=ar`)).status).toBe(404);
    }
  });

  it('parcours-04 / tech-03 : seed:legal publie les 5 textes FR + AR en version provisoire « en cours de validation juridique »', async () => {
    const r = await seedLegalDrafts(db, { publish: true });
    expect(r.created).toHaveLength(10);
    const { a: visitor } = await agent();
    for (const slug of ['conditions', 'confidentialite', 'cgv', 'mentions-legales', 'cookies']) {
      const fr = await visitor.get(`/api/cms/pages/legal/${slug}`);
      expect(fr.status, slug).toBe(200);
      expect(JSON.stringify(fr.body)).toContain('en cours de validation juridique');
      expect(JSON.stringify(fr.body)).not.toContain('Projet préliminaire');
      const ar = await visitor.get(`/api/cms/pages/legal/${slug}?locale=ar`);
      expect(ar.status, `ar/${slug}`).toBe(200);
      expect(JSON.stringify(ar.body)).toContain('قيد المصادقة القانونية');
    }
    // Les pages publiées entrent dans le plan du site
    const paths = (await sitemapEntries(db)).map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(['/conditions', '/cgv', '/ar/conditions']));
    // Une page corrigée par l'équipe n'est jamais écrasée
    expect((await seedLegalDrafts(db, { publish: true })).created).toHaveLength(0);
  });

  it('chaque projet porte le bandeau « projet préliminaire » et n’invente aucun identifiant légal', () => {
    for (const [locale, drafts] of [['fr', LEGAL_FR], ['ar', LEGAL_AR]] as const) {
      expect(drafts.map((d) => d.slug).sort()).toEqual([...LEGAL_SLUGS].sort());
      for (const d of drafts) {
        // Aucun numéro accolé à RC / ICE / IF / CNDP : seulement des repères à compléter
        expect(d.html).not.toMatch(/\b(RC|ICE|IF|CNDP)\b[^<[]{0,40}\d{3,}/);
        // Chaque projet signale ce qui reste à compléter ou à faire valider
        expect(d.html).toMatch(locale === 'fr' ? /\[(À COMPLÉTER|À VALIDER|SI APPLICABLE)/ : /\[(يُستكمل|يصادق|عند الاقتضاء)/);
      }
    }
  });
});
