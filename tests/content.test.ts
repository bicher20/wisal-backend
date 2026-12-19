import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { blockSchema, menuSchema } from '../src/modules/cms/cms.schema.js';
import { CONTENT_DEFS } from '../src/modules/content/content.registry.js';
import { listLabels, refreshContentCache } from '../src/modules/content/content.service.js';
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
  await db.execute(sql`truncate table content_entries, content_entry_versions`);
  await refreshContentCache(db, true);
  revalidationRequests.length = 0;
});

const put = (ed: Awaited<ReturnType<typeof staffAgent>>, key: string, value: unknown) => ed.a.put(`/api/admin/dictionary/entries/${key}`).set('X-CSRF-Token', ed.csrf).send({ value });
const del = (ed: Awaited<ReturnType<typeof staffAgent>>, key: string) => ed.a.delete(`/api/admin/dictionary/entries/${key}`).set('X-CSRF-Token', ed.csrf);

describe('dictionnaire du site (libellés et listes)', () => {
  it('sert les valeurs par défaut du code tant que rien n’est modifié', async () => {
    const { a } = await agent();
    const d = await a.get('/api/content/dictionary').expect(200);
    expect(d.body.texts['footer.copyright']).toBe('© Wisal.ma — édité par ALL MEDICAL SARL AU, Meknès — Tous droits réservés');
    expect(d.body.lists.rubriques).toHaveLength(12);
    expect(d.body.lists.rubriques[1]).toEqual({ value: 'transfer', label: 'Cession de cabinets', description: 'Reprendre ou céder un cabinet' });
    // Messages d'erreur et textes des PDF : utilisés par l'API seulement, jamais servis au site
    expect(Object.keys(d.body.texts).length + Object.keys(d.body.lists).length).toBe(CONTENT_DEFS.filter((x) => x.public !== false).length);
  });

  it('un rédacteur modifie un texte (fr + ar) : visible aussitôt, revalidation du site, audit', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const r = await put(ed, 'footer.tagline', { fr: 'Le dentaire marocain, au même endroit.', ar: 'طب الأسنان في مكان واحد' }).expect(200);
    expect(r.body).toMatchObject({ modified: true, version: 1 });
    const { a } = await agent();
    expect((await a.get('/api/content/dictionary')).body.texts['footer.tagline']).toBe('Le dentaire marocain, au même endroit.');
    expect((await a.get('/api/content/dictionary?locale=ar')).body.texts['footer.tagline']).toBe('طب الأسنان في مكان واحد');
    // arabe absent : repli sur le français
    expect((await a.get('/api/content/dictionary?locale=ar')).body.texts['menu.more']).toBe('Plus');
    expect(revalidationRequests.flat()).toContain('content-dictionary');
    const logs = await db.execute(sql`select action from audit_logs where target_id = 'footer.tagline'`);
    expect(logs.rows.map((l) => l.action)).toContain('content.updated');
  });

  it('historique, retour à une version précédente, retour au texte par défaut', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await put(ed, 'menu.more', { fr: 'Autres' }).expect(200);
    await put(ed, 'menu.more', { fr: 'Encore' }).expect(200);
    const versions = (await ed.get('/api/admin/dictionary/entries/menu.more/versions')).body.items;
    expect(versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    const restored = await ed.a.post('/api/admin/dictionary/entries/menu.more/versions/1/restore').set('X-CSRF-Token', ed.csrf).expect(200);
    expect(restored.body).toMatchObject({ value: { fr: 'Autres' }, version: 3 });
    const reset = await del(ed, 'menu.more').expect(200);
    expect(reset.body).toMatchObject({ modified: false, value: { fr: 'Plus' } });
    expect((await ed.get('/api/admin/dictionary/entries/menu.more/versions')).body.items[0]).toMatchObject({ version: 4, isDefault: true });
  });

  it('valide selon la déclaration : longueur, balises, variables obligatoires', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    expect((await put(ed, 'menu.more', { fr: 'x'.repeat(21) })).status).toBe(400);
    expect((await put(ed, 'menu.more', { fr: '<script>alert(1)</script>' })).status).toBe(400);
    expect((await put(ed, 'menu.more', { fr: '' })).status).toBe(400);
    expect((await put(ed, 'menu.more', 'Plus')).status).toBe(400);
    const noVar = await put(ed, 'inscription.mention', { fr: 'En créant votre compte, vous acceptez les {conditions}.' });
    expect(noVar.status).toBe(400);
    expect(noVar.body.message).toContain('{confidentialite}');
    expect((await ed.get('/api/admin/dictionary/entries/inconnu.cle')).status).toBe(404);
  });

  it('listes de statuts : libellés modifiables, valeurs figées ; options masquables', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const current = (await ed.get('/api/admin/dictionary/entries/statut.commande')).body.value;
    const renamed = { items: current.items.map((i: { value: string; label: { fr: string } }) => (i.value === 'shipped' ? { ...i, label: { fr: 'En route' } } : i)) };
    await put(ed, 'statut.commande', renamed).expect(200);
    expect((await put(ed, 'statut.commande', { items: [...renamed.items, { value: 'lost', label: { fr: 'Perdue' } }] })).status).toBe(400);
    expect((await put(ed, 'statut.commande', { items: renamed.items.slice(1) })).status).toBe(400);
    expect((await put(ed, 'statut.commande', { items: renamed.items.map((i: object) => ({ ...i, hidden: true })) })).status).toBe(400);
    const { a } = await agent();
    const lists = (await a.get('/api/content/dictionary')).body.lists;
    expect(lists['statut.commande'].find((i: { value: string }) => i.value === 'shipped').label).toBe('En route');

    const reasons = (await ed.get('/api/admin/dictionary/entries/option.motif_signalement')).body.value.items;
    await put(ed, 'option.motif_signalement', { items: reasons.map((i: { value: string }) => (i.value === 'duplicate' ? { ...i, hidden: true } : i)) }).expect(200);
    expect((await a.get('/api/content/dictionary')).body.lists['option.motif_signalement'].map((i: { value: string }) => i.value)).not.toContain('duplicate');
    expect((await put(ed, 'option.motif_signalement', { items: reasons.map((i: { value: string }) => (i.value === 'other' ? { ...i, hidden: true } : i)) })).status).toBe(400);
  });

  it('les /meta des rubriques et les e-mails suivent les libellés modifiés', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const v = (await ed.get('/api/admin/dictionary/entries/option.tranche_ca')).body.value;
    await put(ed, 'option.tranche_ca', { items: v.items.map((i: { value: string }) => (i.value === 'gt_4m' ? { ...i, label: { fr: 'Au-delà de 4 M MAD' } } : i)) }).expect(200);
    const { a } = await agent();
    expect((await a.get('/api/transfer/meta')).body.revenueRanges.gt_4m).toBe('Au-delà de 4 M MAD');
    const s = (await ed.get('/api/admin/dictionary/entries/statut.candidature')).body.value;
    await put(ed, 'statut.candidature', { items: s.items.map((i: { value: string }) => (i.value === 'interview' ? { ...i, label: { fr: 'Entretien prévu' } } : i)) }).expect(200);
    expect((await a.get('/api/career/meta')).body.applicationStatuses.interview).toBe('Entretien prévu');
    expect(listLabels('statut.candidature', { interview: 'Entretien', x: 'X' })).toEqual({ interview: 'Entretien prévu', x: 'X' });
  });

  it('droits : visiteur, praticien et modérateur refusés ; liste filtrable', async () => {
    const { a } = await agent();
    expect((await a.get('/api/admin/dictionary/entries')).status).toBe(401);
    const dr = await registeredAgent();
    expect((await dr.get('/api/admin/dictionary/entries')).status).toBe(403);
    const mod = await staffAgent('moderation@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/dictionary/entries')).status).toBe(403);
    expect((await put(mod, 'menu.more', { fr: 'Pirate' })).status).toBe(403);
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const statuses = (await ed.get('/api/admin/dictionary/entries?group=statuses')).body.items;
    expect(statuses.length).toBeGreaterThan(5);
    expect(statuses.every((s: { group: string }) => s.group === 'statuses')).toBe(true);
    const search = (await ed.get('/api/admin/dictionary/entries?q=expédiée')).body.items;
    expect(search.map((s: { key: string }) => s.key)).toContain('statut.commande');
    expect((await ed.get('/api/admin/dictionary/groups')).body.items.find((g: { key: string }) => g.key === 'payment').count).toBeGreaterThan(3);
  });
});

describe('menus, pages par blocs et contenu repris', () => {
  it('le contenu repris (migration) passe les schémas : accueil, Financement, menus', () => {
    const file = readFileSync(new URL('../drizzle/0039_contenu_seed.sql', import.meta.url), 'utf8');
    const json = [...file.matchAll(/\$wisal\$(.*?)\$wisal\$/gs)].map((m) => JSON.parse(m[1]!));
    expect(json).toHaveLength(6);
    const [home, finance, ...menus] = json;
    for (const b of [...home, ...finance]) expect(blockSchema.safeParse(b).success, JSON.stringify(b)).toBe(true);
    expect(finance.filter((b: { type: string }) => b.type === 'main')).toHaveLength(1);
    for (const m of menus) expect(menuSchema.safeParse({ items: m }).success).toBe(true);
  });

  it('menus : liens vers une rubrique, colonnes du pied de page, historique et retour, revalidation', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const { a } = await agent();
    expect((await a.get('/api/cms/menus/header_more')).body).toMatchObject({ items: [], exists: false });
    const putMenu = (key: string, items: unknown[]) => ed.a.put(`/api/admin/cms/menus/${key}`).set('X-CSRF-Token', ed.csrf).send({ items });
    await putMenu('header', [{ rubric: 'immo' }, { rubric: 'transfer', label: 'Cession', title: 'Cession de cabinets' }]).expect(200);
    await putMenu('header', [{ rubric: 'immo' }]).expect(200);
    expect((await putMenu('footer', [{ label: 'Ressources' }])).status).toBe(400); // colonne vide sans lien
    expect((await putMenu('footer', [{ label: 'Ressources', children: [{ label: 'Guides', href: '/media/guides' }, { rubric: 'lab' }] }])).status).toBe(200);
    expect((await putMenu('header', [{ rubric: 'inconnue' }])).status).toBe(400);
    expect((await putMenu('header', [{ label: 'Sans lien' }])).status).toBe(400);
    expect(revalidationRequests.flat()).toContain('cms-menus');
    const versions = (await ed.get('/api/admin/cms/menus/header/versions')).body.items;
    expect(versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    await ed.a.post('/api/admin/cms/menus/header/versions/1/restore').set('X-CSRF-Token', ed.csrf).expect(200);
    expect((await a.get('/api/cms/menus/header')).body).toMatchObject({ exists: true, items: [{ rubric: 'immo' }, { rubric: 'transfer', label: 'Cession' }] });
  });

  it('page de rubrique : exactement un bloc « Contenu de la rubrique », absente du plan du site', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const base = { type: 'page', slug: 'rubrique-finance', title: 'Financement', seo: { noindex: false } };
    expect((await ed.post('/api/admin/cms/pages', { ...base, blocks: [{ type: 'intro', title: 'Financez votre cabinet' }] })).status).toBe(400);
    const p = await ed.post('/api/admin/cms/pages', { ...base, blocks: [{ type: 'intro', title: 'Financez votre cabinet' }, { type: 'main' }, { type: 'steps', items: [{ title: 'Simulez' }] }] }).expect(201);
    expect((await ed.a.patch(`/api/admin/cms/pages/${p.body.id}`).set('X-CSRF-Token', ed.csrf).send({ blocks: [{ type: 'main' }, { type: 'main' }] })).status).toBe(400);
    // le bloc peut changer de place
    await ed.a.patch(`/api/admin/cms/pages/${p.body.id}`).set('X-CSRF-Token', ed.csrf).send({ blocks: [{ type: 'main' }, { type: 'intro', title: 'Financez votre cabinet' }] }).expect(200);
    await ed.post(`/api/admin/cms/pages/${p.body.id}/publication`, { action: 'publish' }).expect(200);
    const { a } = await agent();
    const sitemap = (await a.get('/api/cms/sitemap')).body.items.map((i: { path: string }) => i.path);
    expect(sitemap).not.toContain('/rubrique-finance');
    expect((await a.get('/api/cms/pages/page/rubrique-finance')).body.blocks[0].type).toBe('main');
  });

  it('accueil : nouveaux blocs (bandeau avec recherche et tuiles, grille des rubriques, annonces avec lien)', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const blocks = [
      { type: 'hero', title: 'Tout le dentaire, connecté.', withSearch: true, searchPlaceholder: 'Ville', ctaLabel: 'Chercher', ctaHref: '/immo', bullets: ['Gratuit'], tiles: ['immo', 'finance'] },
      { type: 'listings', rubric: 'immo', limit: 4, moreLabel: 'Tout voir', moreHref: '/immo' },
      { type: 'rubric_grid', title: 'Les rubriques', items: [{ rubric: 'lab', badge: 'Nouveau' }] },
    ];
    await ed.post('/api/admin/cms/pages', { type: 'page', slug: 'accueil', title: 'Accueil', blocks, seo: { noindex: false } }).expect(201);
    expect((await ed.post('/api/admin/cms/pages', { type: 'page', slug: 'accueil-2', title: 'Accueil', blocks: [{ type: 'hero', title: 'Titre', tiles: ['inconnue'] }], seo: { noindex: false } })).status).toBe(400);
    expect((await ed.post('/api/admin/cms/pages', { type: 'page', slug: 'accueil-3', title: 'Accueil', blocks: [{ type: 'hero', title: 'Titre', bullets: ['a', 'b', 'c', 'd', 'e', 'f'] }], seo: { noindex: false } })).status).toBe(400);
  });
});

describe('aperçu des blocs non enregistrés', () => {
  it('réservé aux rédacteurs, blocs validés et HTML nettoyé', async () => {
    const { deflateRawSync } = await import('node:zlib');
    const enc = (v: unknown) => deflateRawSync(Buffer.from(JSON.stringify(v))).toString('base64url');
    const d = enc([{ type: 'intro', title: 'Titre de test' }, { type: 'rich_text', html: '<p>ok<script>alert(1)</script></p>' }, { type: 'main' }]);
    const { a } = await agent();
    expect((await a.get(`/api/admin/cms/preview?d=${d}`)).status).toBe(401);
    const mod = await staffAgent('moderation@wisal.ma', 'moderator');
    expect((await mod.get(`/api/admin/cms/preview?d=${d}`)).status).toBe(403);
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const r = await ed.get(`/api/admin/cms/preview?d=${d}`).expect(200);
    expect(r.body.blocks[0]).toEqual({ type: 'intro', title: 'Titre de test' });
    expect(r.body.blocks[1].html).toBe('<p>ok</p>');
    expect((await ed.get(`/api/admin/cms/preview?d=${enc([{ type: 'iframe' }])}`)).status).toBe(400);
    expect((await ed.get('/api/admin/cms/preview?d=nimportequoi')).status).toBe(400);
  });
});
