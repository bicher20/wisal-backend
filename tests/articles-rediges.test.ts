import { existsSync } from 'node:fs';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages } from '../src/db/schema.js';
import { ARTICLES_REDIGES } from '../src/modules/media/redaction/articles.js';
import { articleSources, seedArticles } from '../src/modules/media/redaction/seed.js';
import { app, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);
const nu = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('articles rédigés', () => {
  it('chacun : adresse, titre et description uniques et de bonne longueur, photo créditée, liens internes', () => {
    for (const cle of ['slug', 'title'] as const) expect(new Set(ARTICLES_REDIGES.map((a) => a[cle])).size).toBe(ARTICLES_REDIGES.length);
    for (const a of ARTICLES_REDIGES) {
      expect(a.seo.title.length, a.slug).toBeLessThanOrEqual(60);
      expect(a.seo.description.length, a.slug).toBeGreaterThanOrEqual(120);
      expect(a.seo.description.length, a.slug).toBeLessThanOrEqual(160);
      expect(nu(a.corps).split(' ').length, a.slug).toBeGreaterThan(300);
      expect(existsSync(`assets/articles/${a.photo.fichier}.jpg`), a.slug).toBe(true);
      expect(articleSources(a).at(-1)!.label, a.slug).toMatch(/^Photo : .+(CC0|CC BY)/);
      expect(`${a.corps}${a.faq.map((f) => f.answer).join('')}${a.cta.ctaHref}`, a.slug).toMatch(/"\/[a-z]|\/[a-z]/);
    }
  });

  it('installés une fois, publiés, signés de la rédaction ; un article modifié par l’équipe n’est jamais repris', async () => {
    await expect(seedArticles(db)).rejects.toThrow(/super admin/);
    await staffAgent('amina@wisal.ma', 'super_admin');
    expect((await seedArticles(db)).created).toHaveLength(ARTICLES_REDIGES.length);
    const liste = (await request(app).get('/api/media/articles?perPage=50')).body;
    expect(liste.total).toBe(ARTICLES_REDIGES.length);
    expect(liste.items.every((a: { isExample: boolean; cover: unknown }) => !a.isExample && a.cover)).toBe(true);
    const [un] = ARTICLES_REDIGES;
    const lu = (await request(app).get(`/api/media/articles/${un!.type}/${un!.slug}`)).body;
    expect(lu.author.name).toBe('Rédaction Wisal');
    expect(lu.sources.at(-1).label).toContain('Photo :');

    await db.update(cmsPages).set({ title: 'Titre de l’équipe' }).where(eq(cmsPages.slug, un!.slug));
    expect(await seedArticles(db)).toEqual({ created: [], skipped: ARTICLES_REDIGES.map((a) => a.slug) });
    expect((await db.select().from(cmsPages).where(eq(cmsPages.slug, un!.slug)))[0]!.title).toBe('Titre de l’équipe');
  });
});
