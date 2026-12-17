import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages } from '../src/db/schema.js';
import { publishScheduled } from '../src/modules/cms/cms.service.js';
import { plainText, readingMinutes } from '../src/modules/media/media.service.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

const longText = Array.from({ length: 450 }, (_, i) => `mot${i}`).join(' ');

const article = (over: Record<string, unknown> = {}) => ({
  type: 'article',
  slug: 'choisir-son-fauteuil-dentaire',
  title: 'Choisir son fauteuil dentaire : les critères qui comptent',
  excerpt: 'Ergonomie, maintenance, financement : la méthode pour bien choisir.',
  rubric: 'equip',
  blocks: [
    { type: 'rich_text', html: `<h2>Ergonomie</h2><p>${longText}</p><script>alert(1)</script><img src=x onerror=alert(1)>` },
    { type: 'faq', items: [{ question: 'Neuf ou occasion ?', answer: '<p>Cela dépend du budget et de la garantie.</p>' }] },
  ],
  seo: { title: 'Choisir son fauteuil dentaire', description: 'Les critères' },
  ...over,
});

async function newsroom() {
  const editor = await staffAgent('redaction@wisal.ma', 'editor');
  const cats = await editor.get('/api/admin/media/categories');
  const equip = cats.body.items.find((c: { slug: string }) => c.slug === 'equipement');
  const install = cats.body.items.find((c: { slug: string }) => c.slug === 'installation');
  return { editor, equip, install };
}

async function publish(editor: Awaited<ReturnType<typeof staffAgent>>, body: Record<string, unknown>, meta?: Record<string, unknown>) {
  const p = await editor.post('/api/admin/cms/pages', body);
  expect(p.status).toBe(201);
  if (meta) await editor.a.put(`/api/admin/media/articles/${p.body.id}/meta`).set('X-CSRF-Token', editor.csrf).send(meta).expect(200);
  await editor.post(`/api/admin/cms/pages/${p.body.id}/publication`, { action: 'publish' }).expect(200);
  return p.body.id as string;
}

describe('Wisal Media', () => {
  it('rubriques par défaut publiques', async () => {
    const { a } = await agent();
    const res = await a.get('/api/media/categories').expect(200);
    expect(res.body.items.map((c: { slug: string }) => c.slug)).toEqual(['actualites', 'installation', 'gestion-du-cabinet', 'equipement', 'formation', 'reglementation']);
    expect(res.body.items[0]).not.toHaveProperty('id');
    expect((await a.get('/api/media/categories/equipement')).body.name).toBe('Équipement');
    expect((await a.get('/api/media/categories/inconnue')).status).toBe(404);
  });

  it('publication : HTML nettoyé, brouillon invisible, métadonnées, temps de lecture, FAQ, auteur', async () => {
    const { editor, equip } = await newsroom();
    const created = await editor.post('/api/admin/cms/pages', article());
    const { a: visitor } = await agent();
    expect((await visitor.get('/api/media/articles')).body.total).toBe(0);
    expect((await visitor.get('/api/media/articles/article/choisir-son-fauteuil-dentaire')).status).toBe(404);

    await editor.a
      .put(`/api/admin/media/articles/${created.body.id}/meta`)
      .set('X-CSRF-Token', editor.csrf)
      .send({ categoryId: equip.id, tags: ['Fauteuil', 'fauteuil', 'achat'], sources: [{ label: 'Fiche fabricant', url: 'https://exemple.ma/fiche' }], featured: true })
      .expect(200);
    await editor.post(`/api/admin/cms/pages/${created.body.id}/publication`, { action: 'publish' }).expect(200);

    const list = await visitor.get('/api/media/articles').expect(200);
    expect(list.body.total).toBe(1);
    const card = list.body.items[0];
    expect(card).toMatchObject({ type: 'article', path: '/media/choisir-son-fauteuil-dentaire', category: { slug: 'equipement' }, tags: ['fauteuil', 'achat'], featured: true, readingMinutes: 2 });

    const full = await visitor.get('/api/media/articles/article/choisir-son-fauteuil-dentaire').expect(200);
    const html = full.body.blocks[0].html as string;
    expect(html).toContain('<h2>Ergonomie</h2>');
    expect(html).not.toMatch(/script|onerror/);
    expect(full.body.faq).toEqual([{ question: 'Neuf ou occasion ?', answer: '<p>Cela dépend du budget et de la garantie.</p>' }]);
    expect(full.body.sources).toEqual([{ label: 'Fiche fabricant', url: 'https://exemple.ma/fiche' }]);
    expect(full.body.author.name).toBe('Amal Bennani');
    expect(full.body.related).toEqual([]);
  });

  it('bloc image : adresses publiques de l’image ajoutées au contenu', async () => {
    const { editor } = await newsroom();
    await publish(editor, article({ slug: 'avec-image', blocks: [{ type: 'image', image: 'cms/photo-salle', alt: 'Salle de soins lumineuse' }, { type: 'rich_text', html: '<p>Texte</p>' }] }));
    const { a: visitor } = await agent();
    const full = await visitor.get('/api/media/articles/article/avec-image').expect(200);
    expect(full.body.blocks[0]).toMatchObject({ type: 'image', image: 'cms/photo-salle', alt: 'Salle de soins lumineuse' });
    expect(full.body.blocks[0].imageUrl.large).toMatch(/cms\/photo-salle-lg\.webp$/);
    expect(full.body.blocks[0].imageUrl.small).toMatch(/cms\/photo-salle-sm\.webp$/);
    expect(full.body.blocks[1].imageUrl).toBeUndefined();
  });

  it('publication programmée invisible jusqu’à l’heure, puis publiée par la tâche', async () => {
    const { editor } = await newsroom();
    const p = await editor.post('/api/admin/cms/pages', article());
    await editor.post(`/api/admin/cms/pages/${p.body.id}/publication`, { action: 'schedule', publishAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(200);
    const { a } = await agent();
    expect((await a.get('/api/media/articles')).body.total).toBe(0);
    expect(await publishScheduled(db)).toBe(0);
    await db.update(cmsPages).set({ publishAt: new Date(Date.now() - 1000) }).where(eq(cmsPages.id, p.body.id));
    expect(await publishScheduled(db)).toBe(1);
    expect((await a.get('/api/media/articles')).body.total).toBe(1);
  });

  it('filtres, recherche plein texte, mots-clés, guides, articles liés et plan du site', async () => {
    const { editor, equip, install } = await newsroom();
    await publish(editor, article(), { categoryId: equip.id, tags: ['fauteuil'], sources: [], featured: false });
    await publish(
      editor,
      article({ slug: 'entretenir-son-autoclave', title: 'Entretenir son autoclave au quotidien', blocks: [{ type: 'rich_text', html: '<p>La stérilisation demande un entretien régulier.</p>' }] }),
      { categoryId: equip.id, tags: ['stérilisation'], sources: [], featured: false },
    );
    await publish(
      editor,
      article({ type: 'guide', slug: 'ouvrir-son-cabinet', title: 'Ouvrir son cabinet dentaire au Maroc', rubric: 'immo', blocks: [{ type: 'rich_text', html: '<p>Les étapes : local, financement, équipement.</p>' }] }),
      { categoryId: install.id, tags: ['installation', 'fauteuil'], sources: [], featured: true },
    );
    // Brouillon : jamais visible, ni en recherche ni dans le plan du site
    await editor.post('/api/admin/cms/pages', article({ slug: 'brouillon-secret', title: 'Brouillon autoclave secret' })).expect(201);

    const { a } = await agent();
    expect((await a.get('/api/media/articles?category=equipement')).body.total).toBe(2);
    expect((await a.get('/api/media/articles?type=guide')).body.items[0].path).toBe('/media/guides/ouvrir-son-cabinet');
    expect((await a.get('/api/media/articles?tag=st%C3%A9rilisation')).body.items[0].slug).toBe('entretenir-son-autoclave');
    expect((await a.get('/api/media/articles?featured=true')).body.total).toBe(1);
    const search = await a.get('/api/media/articles?q=autoclave');
    expect(search.body.items.map((i: { slug: string }) => i.slug)).toEqual(['entretenir-son-autoclave']);
    expect((await a.get('/api/media/articles?q=st%C3%A9risation')).body.total).toBe(0);
    expect((await a.get("/api/media/articles?q=' or 1=1 --")).status).toBe(200);
    const paged = await a.get('/api/media/articles?perPage=2&page=2');
    expect(paged.body).toMatchObject({ total: 3, pages: 2, page: 2 });
    expect(paged.body.items).toHaveLength(1);

    const full = await a.get('/api/media/articles/article/choisir-son-fauteuil-dentaire');
    // Même rubrique (autoclave) d'abord, puis mot-clé commun (guide)
    expect(full.body.related.map((r: { slug: string }) => r.slug)).toEqual(['entretenir-son-autoclave', 'ouvrir-son-cabinet']);
    expect((await a.get('/api/media/articles/guide/choisir-son-fauteuil-dentaire')).status).toBe(404);

    const map = await a.get('/api/media/sitemap').expect(200);
    const paths = map.body.items.map((i: { path: string }) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['/media', '/media/choisir-son-fauteuil-dentaire', '/media/guides/ouvrir-son-cabinet', '/media/categorie/equipement', '/media/categorie/installation']));
    expect(paths).not.toContain('/media/brouillon-secret');
    expect(paths).not.toContain('/media/categorie/actualites');
    const master = await a.get('/api/cms/sitemap');
    expect(master.body.items.map((i: { path: string }) => i.path)).toEqual(expect.arrayContaining(['/media/choisir-son-fauteuil-dentaire', '/media/guides/ouvrir-son-cabinet', '/media/categorie/equipement']));
  });

  it('rédaction : droits, rubriques, validation des métadonnées, adresses réservées', async () => {
    const user = await registeredAgent();
    expect((await user.get('/api/admin/media/categories')).status).toBe(403);
    const { a: anon, csrf } = await agent();
    expect((await anon.post('/api/admin/media/categories').set('X-CSRF-Token', csrf).send({ slug: 'test-x', name: 'Test' })).status).toBe(401);

    const { editor } = await newsroom();
    const cat = await editor.post('/api/admin/media/categories', { slug: 'test-congres', name: 'Congrès' });
    expect(cat.status).toBe(201);
    expect((await editor.post('/api/admin/media/categories', { slug: 'test-congres', name: 'Doublon' })).body.code).toBe('SLUG_TAKEN');
    expect((await editor.post('/api/admin/media/categories', { slug: 'Avec Espace', name: 'X' })).status).toBe(400);
    await editor.a.patch(`/api/admin/media/categories/${cat.body.id}`).set('X-CSRF-Token', editor.csrf).send({ name: 'Congrès et salons' }).expect(200);

    const id = await publish(editor, article(), { categoryId: cat.body.id, tags: [], sources: [], featured: false });
    const put = (body: Record<string, unknown>, pageId = id) => editor.a.put(`/api/admin/media/articles/${pageId}/meta`).set('X-CSRF-Token', editor.csrf).send(body);
    expect((await put({ categoryId: null, tags: [], sources: [{ label: 'Piège', url: 'javascript:alert(1)' }], featured: false })).status).toBe(400);
    expect((await put({ categoryId: null, tags: [], sources: [{ label: 'Non chiffré', url: 'http://exemple.ma' }], featured: false })).status).toBe(400);
    expect((await put({ categoryId: null, tags: ['<script>'], sources: [], featured: false })).status).toBe(400);
    expect((await put({ categoryId: '00000000-0000-4000-8000-000000000000', tags: [], sources: [], featured: false })).body.code).toBe('UNKNOWN_CATEGORY');

    const legal = await editor.post('/api/admin/cms/pages', { type: 'legal', slug: 'mentions-legales', title: 'Mentions légales' });
    expect((await put({ categoryId: null, tags: [], sources: [], featured: false }, legal.body.id)).body.code).toBe('NOT_AN_ARTICLE');
    expect((await editor.post('/api/admin/cms/pages', article({ slug: 'guides' }))).status).toBe(400);

    // Supprimer une rubrique laisse l'article publié, sans rubrique
    await editor.a.delete(`/api/admin/media/categories/${cat.body.id}`).set('X-CSRF-Token', editor.csrf).expect(204);
    const { a } = await agent();
    const after = await a.get('/api/media/articles/article/choisir-son-fauteuil-dentaire').expect(200);
    expect(after.body.category).toBeNull();
  });
});

describe('temps de lecture', () => {
  it('compte les mots des paragraphes, FAQ et cartes, sans balises', () => {
    const blocks = [
      { type: 'hero', title: 'Titre' },
      { type: 'rich_text', html: '<p>un <strong>deux</strong> trois</p>' },
      { type: 'faq', items: [{ question: 'quatre ?', answer: '<p>cinq</p>' }] },
      { type: 'cards', items: [{ title: 'six', text: 'sept' }] },
    ];
    expect(plainText(blocks)).toBe('Titre un deux trois quatre ? cinq six sept');
    expect(readingMinutes(blocks)).toBe(1);
    expect(readingMinutes([{ type: 'rich_text', html: `<p>${Array(660).fill('mot').join(' ')}</p>` }])).toBe(3);
    expect(readingMinutes('pas un tableau')).toBe(1);
  });
});
