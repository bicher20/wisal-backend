import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages } from '../src/db/schema.js';
import { publishScheduled } from '../src/modules/cms/cms.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

const guide = (over: Record<string, unknown> = {}) => ({
  type: 'guide',
  slug: 'louer-un-local-pour-cabinet-dentaire',
  title: 'Louer un local pour son cabinet dentaire : le guide',
  excerpt: 'Surface, arrivées d’eau, bail : les points à vérifier.',
  rubric: 'immo',
  blocks: [
    { type: 'hero', title: 'Bien choisir son local' },
    { type: 'rich_text', html: '<h2>Surface</h2><p>Comptez 25 m² par salle.<script>alert(1)</script><img src=x onerror=alert(1)></p><a href="javascript:alert(1)">piège</a>' },
    { type: 'faq', items: [{ question: 'Quelle surface minimum ?', answer: '<p>Environ 60 m² pour deux salles.</p>' }] },
  ],
  seo: { title: 'Louer un local pour cabinet dentaire au Maroc', description: 'Guide pratique' },
  ...over,
});

describe('pages du CMS', () => {
  it('création, nettoyage du HTML, brouillon invisible, aperçu rédacteur, publication', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const created = await editor.post('/api/admin/cms/pages', guide());
    expect(created.status).toBe(201);
    const html = created.body.blocks[1].html as string;
    expect(html).toContain('<h2>Surface</h2>');
    expect(html).not.toMatch(/script|onerror|javascript:/);

    const { a: visitor } = await agent();
    expect((await visitor.get('/api/cms/pages/guide/louer-un-local-pour-cabinet-dentaire')).status).toBe(404);
    expect((await visitor.get('/api/cms/pages/guide/louer-un-local-pour-cabinet-dentaire?preview=1')).status).toBe(404);
    const preview = await editor.get('/api/cms/pages/guide/louer-un-local-pour-cabinet-dentaire?preview=1');
    expect(preview.body.status).toBe('draft');

    await editor.post(`/api/admin/cms/pages/${created.body.id}/publication`, { action: 'publish' }).expect(200);
    const pub = await visitor.get('/api/cms/pages/guide/louer-un-local-pour-cabinet-dentaire');
    expect(pub.body.seo.title).toBe('Louer un local pour cabinet dentaire au Maroc');
    expect((await visitor.get('/api/cms/pages/guide?rubric=immo')).body.items).toHaveLength(1);
  });

  it('refuse les blocs inconnus, les liens dangereux et les adresses en double', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    expect((await editor.post('/api/admin/cms/pages', guide({ blocks: [{ type: 'iframe', src: 'https://x' }] }))).status).toBe(400);
    expect((await editor.post('/api/admin/cms/pages', guide({ blocks: [{ type: 'cta', title: 'Go', ctaLabel: 'Cliquer', ctaHref: 'javascript:alert(1)' }] }))).status).toBe(400);
    expect((await editor.post('/api/admin/cms/pages', guide({ slug: 'Avec Accents é' }))).status).toBe(400);
    await editor.post('/api/admin/cms/pages', guide()).expect(201);
    expect((await editor.post('/api/admin/cms/pages', guide())).body.code).toBe('SLUG_TAKEN');
  });

  it('historique des versions et retour arrière', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const p = await editor.post('/api/admin/cms/pages', guide());
    await editor.a.patch(`/api/admin/cms/pages/${p.body.id}`).set('X-CSRF-Token', editor.csrf).send({ title: 'Titre modifié par erreur' }).expect(200);
    const versions = await editor.get(`/api/admin/cms/pages/${p.body.id}/versions`);
    expect(versions.body.items.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    const restored = await editor.post(`/api/admin/cms/pages/${p.body.id}/versions/1/restore`);
    expect(restored.body).toMatchObject({ title: 'Louer un local pour son cabinet dentaire : le guide', version: 3 });
  });

  it('publication programmée', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const p = await editor.post('/api/admin/cms/pages', guide({ type: 'article', slug: 'ouvrir-son-cabinet-en-2027' }));
    expect((await editor.post(`/api/admin/cms/pages/${p.body.id}/publication`, { action: 'schedule', publishAt: '2020-01-01T00:00:00Z' })).status).toBe(400);
    await editor.post(`/api/admin/cms/pages/${p.body.id}/publication`, { action: 'schedule', publishAt: new Date(Date.now() + 60_000).toISOString() }).expect(200);
    expect(await publishScheduled(db)).toBe(0);
    await db.update(cmsPages).set({ publishAt: new Date(Date.now() - 1000) }).where(eq(cmsPages.id, p.body.id));
    expect(await publishScheduled(db)).toBe(1);
    const { a } = await agent();
    expect((await a.get('/api/cms/pages/article/ouvrir-son-cabinet-en-2027')).status).toBe(200);
  });

  it('seuls les rédacteurs modifient le contenu', async () => {
    const dr = await registeredAgent();
    expect((await dr.post('/api/admin/cms/pages', guide())).status).toBe(403);
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await sales.post('/api/admin/cms/pages', guide())).status).toBe(403);
  });
});

describe('menus et emails modifiables', () => {
  it('menu d’en-tête', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const items = [{ label: 'Immo', href: '/immo' }, { label: 'Guides', href: '/guides', children: [{ label: 'Location', href: '/guides/louer' }] }];
    await editor.a.put('/api/cms/menus/header'.replace('/api/cms', '/api/admin/cms')).set('X-CSRF-Token', editor.csrf).send({ items }).expect(200);
    const { a } = await agent();
    expect((await a.get('/api/cms/menus/header')).body.items[1].children[0].label).toBe('Location');
  });

  it('l’accusé de réception utilise le modèle modifié, variables échappées', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    await editor.a.put('/api/admin/cms/email-templates/lead_ack').set('X-CSRF-Token', editor.csrf).send({ subject: 'Merci {{firstName}} ! Réf. {{reference}}', body: '<p>Bonjour {{firstName}}, demande {{rubric}} reçue. <a href="{{link}}">Suivre</a></p>' }).expect(204);
    const dr = await registeredAgent({ firstName: '<b>Amal</b>' });
    await dr.post('/api/leads', { rubric: 'immo', type: 'contact_annonce' }).expect(201);
    const mail = devOutbox.find((m) => m.tag === 'lead_ack')!;
    expect(mail.subject).toMatch(/^Merci <b>Amal<\/b> ! Réf\. WSL-/);
    expect(mail.html).toContain('&lt;b&gt;Amal&lt;/b&gt;');
    expect(mail.html).toContain('demande Immobilier reçue');
  });
});

describe('SEO', () => {
  it('pages ville indexables à partir de 5 annonces et plan du site', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const p = await editor.post('/api/admin/cms/pages', guide());
    await editor.post(`/api/admin/cms/pages/${p.body.id}/publication`, { action: 'publish' });
    const { a } = await agent();
    const sitemap = await a.get('/api/cms/sitemap');
    expect(sitemap.body.items.map((i: { path: string }) => i.path)).toContain('/media/guides/louer-un-local-pour-cabinet-dentaire');
    const cities = await a.get('/api/cms/city-pages');
    expect(cities.body.minListings).toBe(5);
  });
});
