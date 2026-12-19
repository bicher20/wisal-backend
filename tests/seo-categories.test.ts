import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, listings, products, taxonomyTerms, users } from '../src/db/schema.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** #51 : pages catégories (adresse propre, décompte, seuil d'indexation réglable, plan du site, textes de la taxonomie). */
beforeEach(resetDb);
const day = 86_400_000;

async function seed() {
  await registeredAgent({ email: 'proprio@exemple.ma' });
  const [u] = await db.select().from(users).where(eq(users.email, 'proprio@exemple.ma'));
  await db.insert(taxonomyTerms).values([
    { scheme: 'immo.category', code: 'medical_floor', slug: 'plateau-medical', labelFr: 'Plateau médical', description: 'Plateaux adaptés aux cabinets.', seoTitle: 'Plateaux médicaux à louer', sortOrder: 1 },
    { scheme: 'immo.category', code: 'villa', slug: 'villa', labelFr: 'Villa', sortOrder: 2 },
    { scheme: 'immo.category', code: 'archive', slug: 'archive', labelFr: 'Archivée', status: 'archived', sortOrder: 3 },
    { scheme: 'career.profession', code: 'dentist', slug: 'chirurgien-dentiste', labelFr: 'Chirurgien-dentiste' },
    { scheme: 'academy.theme', code: 'implantologie', slug: 'implantologie', labelFr: 'Implantologie' },
  ]);
  const base = { transaction: 'rent', description: 'Local adapté à un cabinet dentaire.', ownerId: u!.id, publishedAt: new Date(), city: 'Casablanca', status: 'published' as const, expiresAt: new Date(Date.now() + 30 * day) };
  await db.insert(listings).values([
    ...[1, 2, 3].map((i) => ({ ...base, rubric: 'immo' as const, category: 'medical_floor', title: `Plateau ${i}`, slug: `plateau-${i}` })),
    { ...base, rubric: 'immo' as const, category: 'medical_floor', title: 'Plateau exemple', slug: 'plateau-exemple', isExample: true },
    { ...base, rubric: 'immo' as const, category: 'medical_floor', title: 'Plateau expiré', slug: 'plateau-expire', expiresAt: new Date(Date.now() - day) },
    { ...base, rubric: 'immo' as const, category: 'villa', title: 'Villa', slug: 'villa-1' },
    { ...base, rubric: 'career' as const, transaction: 'cdi', category: 'dentist', title: 'Dentiste', slug: 'dentiste-1' },
  ]);
  await db.insert(academyCourses).values({ slug: 'implanto', title: 'Implantologie', summary: 'Résumé', description: 'Description', theme: 'implantologie', format: 'elearning', status: 'published', createdById: u!.id } as typeof academyCourses.$inferInsert);
  // Équipement : une sous-catégorie compte pour sa catégorie racine
  const [pano] = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.code, 'radiologie_panoramique'));
  await db.insert(products).values([1, 2, 3].map((i) => ({ categoryId: pano!.id, slug: `pano-${i}`, name: `Panoramique ${i}`, status: 'published' as const })));
  await db.insert(products).values({ categoryId: pano!.id, slug: 'pano-brouillon', name: 'Brouillon', status: 'draft' });
}

describe('#51 pages catégories', () => {
  it('décompte des contenus publiés (sans exemples ni expirés), seuil d’indexation, textes de la taxonomie, adresses propres', async () => {
    await seed();
    const { a } = await agent();
    const r = await a.get('/api/seo/categories').expect(200);
    expect(r.headers['cache-control']).toContain('max-age=300');
    expect(r.body.minItems).toBe(3);
    const by = (path: string) => r.body.items.find((c: { path: string }) => c.path === path);
    expect(by('/immo/type/plateau-medical')).toMatchObject({ rubric: 'immo', label: 'Plateau médical', count: 3, indexable: true, description: 'Plateaux adaptés aux cabinets.', seoTitle: 'Plateaux médicaux à louer' });
    expect(by('/immo/type/villa')).toMatchObject({ count: 1, indexable: false });
    expect(by('/immo/type/archive')).toBeUndefined();
    expect(by('/career/metier/chirurgien-dentiste')).toMatchObject({ count: 1, indexable: false });
    expect(by('/academy/theme/implantologie')).toMatchObject({ count: 1 });
    expect(by('/equip/categorie/radiologie')).toMatchObject({ count: 3, indexable: true, parentSlug: null });
    expect(by('/equip/categorie/radiologie-panoramique')).toMatchObject({ count: 3, parentSlug: 'radiologie' });
    expect(by('/equip/categorie/fauteuils')).toMatchObject({ count: 0, indexable: false });

    const only = await a.get('/api/seo/categories?rubric=career').expect(200);
    expect(only.body.items.every((c: { rubric: string }) => c.rubric === 'career')).toBe(true);
    expect((await a.get('/api/seo/categories?rubric=inconnue')).status).toBe(400);

    // Plan du site : seulement les pages indexables ; section listée dans l'index
    const sm = await a.get('/api/seo/sitemap/categories').expect(200);
    const paths = sm.body.items.map((i: { path: string }) => i.path).sort();
    expect(paths).toEqual(['/equip/categorie/radiologie', '/equip/categorie/radiologie-panoramique', '/immo/type/plateau-medical']);
    expect((await a.get('/api/seo/sitemap').expect(200)).body.sections.map((s: { name: string }) => s.name)).toContain('categories');
  });

  it('seuil réglable par l’équipe (Paramètres) : 1 contenu suffit → toutes les catégories non vides sont indexables', async () => {
    await seed();
    const boss = await staffAgent('boss@wisal.ma', 'super_admin');
    expect((await boss.a.put('/api/admin/settings/seo.categoryMinItems').set('X-CSRF-Token', boss.csrf).send({ value: 0 })).status).toBe(400);
    await setSetting(db, 'seo.categoryMinItems', 1, boss.id);
    const { a } = await agent();
    const sm = await a.get('/api/seo/sitemap/categories').expect(200);
    const paths = sm.body.items.map((i: { path: string }) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['/immo/type/villa', '/career/metier/chirurgien-dentiste', '/academy/theme/implantologie']));
    expect(paths).not.toContain('/equip/categorie/fauteuils');
  });
});
