import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { CONTENT_DEFS, CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { errorMessage, listItems, refreshContentCache, textOf } from '../src/modules/content/content.service.js';
import { ERROR_MESSAGES } from '../src/modules/content/errors.generated.js';
import { RUBRIC_LABELS } from '../src/modules/leads/leads.schema.js';
import { revalidationRequests } from '../src/shared/revalidate.js';
import { build, errorKey, extract, render } from '../scripts/errors-extract.js';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { blockSchema } from '../src/modules/cms/cms.schema.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

type Staff = Awaited<ReturnType<typeof staffAgent>>;
const put = (s: Staff, path: string, body: unknown) => s.a.put(path).set('X-CSRF-Token', s.csrf).send(body as object);
const del = (s: Staff, path: string) => s.a.delete(path).set('X-CSRF-Token', s.csrf);
const setEntry = (s: Staff, key: string, value: unknown) => put(s, `/api/admin/dictionary/entries/${key}`, { value });

const saved = { u: env.SITE_REVALIDATE_URL, t: env.REVALIDATE_TOKEN };
beforeAll(() => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = 'http://site.test/api/revalidate';
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = 'r'.repeat(40);
});
afterAll(async () => {
  (env as { SITE_REVALIDATE_URL?: string }).SITE_REVALIDATE_URL = saved.u;
  (env as { REVALIDATE_TOKEN?: string }).REVALIDATE_TOKEN = saved.t;
  await db.execute(sql`truncate table content_entries, content_entry_versions`);
  await refreshContentCache(db, true);
});
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table content_entries, content_entry_versions`);
  await refreshContentCache(db, true);
  revalidationRequests.length = 0;
});

describe('messages d’erreur métier (dictionnaire « Messages d’erreur »)', () => {
  it('le fichier généré est à jour avec le code (aucun message non extractible)', () => {
    const { found, problems } = extract();
    expect(problems).toEqual([]);
    expect(readFileSync(new URL('../src/modules/content/errors.generated.ts', import.meta.url), 'utf8')).toBe(render(build(found)));
    expect(ERROR_MESSAGES.length).toBeGreaterThan(300);
  });

  it('texte par défaut, modification par un rédacteur (code inchangé), arabe, retour au texte d’origine', async () => {
    const { a } = await agent();
    const r1 = await a.get('/api/media/categories/inconnue').expect(404);
    expect(r1.body).toMatchObject({ code: 'NOT_FOUND', message: 'Rubrique introuvable.' });
    const key = errorKey('Rubrique introuvable.');
    expect(CONTENT_INDEX.get(key)?.group).toBe('errors');
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await setEntry(ed, key, { fr: 'Cette rubrique n’existe pas (ou plus).', ar: 'هذا القسم غير موجود.' }).expect(200);
    const r2 = await a.get('/api/media/categories/inconnue').expect(404);
    expect(r2.body).toMatchObject({ code: 'NOT_FOUND', message: 'Cette rubrique n’existe pas (ou plus).' });
    expect((await a.get('/api/media/categories/inconnue').set('Accept-Language', 'ar')).body.message).toBe('هذا القسم غير موجود.');
    await del(ed, `/api/admin/dictionary/entries/${key}`).expect(200);
    expect((await a.get('/api/media/categories/inconnue')).body.message).toBe('Rubrique introuvable.');
  });

  it('message à variables : la variable doit rester, la valeur est insérée', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const key = errorKey('Saisissez au moins {min} caractères.');
    expect((await setEntry(ed, key, { fr: 'Recherche trop courte.' })).status).toBe(400);
    await setEntry(ed, key, { fr: 'Tapez {min} caractères ou plus.' }).expect(200);
    expect(errorMessage('Saisissez au moins {min} caractères.', { min: 3 })).toBe('Tapez 3 caractères ou plus.');
    // message absent du dictionnaire (nouveau code pas encore extrait) : renvoyé tel quel
    expect(errorMessage('Message inconnu {x}.', { x: 1 })).toBe('Message inconnu 1.');
  });

  it('les messages d’erreur et les textes des PDF ne sont pas servis au site ; un visiteur ou un membre sans droit ne modifie rien', async () => {
    const { a } = await agent();
    const d = (await a.get('/api/content/dictionary').expect(200)).body;
    expect(Object.keys(d.texts).some((k) => k.startsWith('erreur.') || k.startsWith('pdf.'))).toBe(false);
    expect(d.lists.villes).toHaveLength(18);
    const user = await registeredAgent();
    expect((await user.a.put(`/api/admin/dictionary/entries/${errorKey('Rubrique introuvable.')}`).set('X-CSRF-Token', user.csrf).send({ value: { fr: 'x' } })).status).toBe(403);
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await setEntry(sales, 'villes', { items: [] })).status).toBe(403);
  });
});

describe('listes et textes du lot 2', () => {
  it('villes : une seule liste éditable, utilisée par l’annuaire des laboratoires ; codes contrôlés', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const items = listItems('villes').map((c) => ({ value: c.value, label: { fr: c.label } }));
    expect(items[0]).toEqual({ value: 'casablanca', label: { fr: 'Casablanca' } });
    expect((await setEntry(ed, 'villes', { items: [...items, { value: 'Ifrane!', label: { fr: 'Ifrane' } }] })).status).toBe(400);
    await setEntry(ed, 'villes', { items: [...items, { value: 'ifrane', label: { fr: 'Ifrane' } }] }).expect(200);
    const { a } = await agent();
    expect((await a.get('/api/lab/meta').expect(200)).body.cities).toContain('Ifrane');
    expect((await a.get('/api/content/dictionary')).body.lists.villes.at(-1)).toEqual({ value: 'ifrane', label: 'Ifrane' });
    expect(revalidationRequests.flat()).toContain('content-dictionary');
  });

  it('budgets des filtres : montant en chiffres obligatoire', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    expect((await setEntry(ed, 'budget.equip', { items: [{ value: 'beaucoup', label: { fr: 'Beaucoup' } }] })).status).toBe(400);
    await setEntry(ed, 'budget.equip', { items: [{ value: '75000', label: { fr: '75 000 MAD' } }] }).expect(200);
    expect((await setEntry(ed, 'budget.formation', { items: [{ value: 'gratuit', label: { fr: 'Gratuites' } }] })).status).toBe(200);
  });

  it('noms des rubriques côté API (CRM, e-mails) : liste « rubriques »', async () => {
    expect(RUBRIC_LABELS.immo).toBe('Immobilier');
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const items = listItems('rubriques').map((r) => ({ value: r.value, label: { fr: r.value === 'immo' ? 'Locaux' : r.label }, ...(r.description ? { description: { fr: r.description } } : {}) }));
    await setEntry(ed, 'rubriques', { items }).expect(200);
    expect(RUBRIC_LABELS.immo).toBe('Locaux');
    expect(RUBRIC_LABELS.account).toBe('Compte');
    expect(Object.keys(RUBRIC_LABELS)).toHaveLength(13);
  });

  it('textes des PDF modifiables (avec variables), défaut sinon', async () => {
    expect(textOf('pdf.recu.titre')).toBe('REÇU DE COMMANDE');
    expect(textOf('pdf.numero', { numero: 'WS-1' })).toBe('N° WS-1');
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await setEntry(ed, 'pdf.recu.titre', { fr: 'REÇU' }).expect(200);
    expect(textOf('pdf.recu.titre')).toBe('REÇU');
    expect((await setEntry(ed, 'pdf.numero', { fr: 'Numéro' })).status).toBe(400);
  });

  it('chaque clé déclarée a un défaut non vide et des variables présentes dans le défaut', () => {
    for (const d of CONTENT_DEFS) {
      // Vide exprès : rien n'est inventé, le site n'affiche rien tant que l'équipe ne l'a pas remplie
      if (d.optional) {
        expect(d.default, d.key).toHaveLength(0);
        expect(d.help, d.key).toBeTruthy();
        continue;
      }
      if (d.kind === 'text') {
        expect(d.default.length, d.key).toBeGreaterThan(0);
        for (const v of d.vars ?? []) expect(d.default, d.key).toContain(`{${v}}`);
      } else expect(d.default.length, d.key).toBeGreaterThan(0);
    }
  });
});

describe('brouillons des pages du CMS', () => {
  async function page(ed: Staff) {
    const p = await ed.post('/api/admin/cms/pages', { type: 'page', slug: 'rubrique-design', title: 'Aménagement', blocks: [{ type: 'intro', title: 'Titre en ligne' }, { type: 'main' }], seo: {} }).expect(201);
    await ed.post(`/api/admin/cms/pages/${p.body.id}/publication`, { action: 'publish' }).expect(200);
    return p.body.id as string;
  }

  it('enregistrer le brouillon ne touche pas au site ; aperçu ; publier applique ; historique', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const id = await page(ed);
    revalidationRequests.length = 0;
    const d = await put(ed, `/api/admin/cms/pages/${id}/draft`, { blocks: [{ type: 'intro', title: 'Titre du brouillon' }, { type: 'main' }] }).expect(200);
    expect(d.body.draft.blocks[0].title).toBe('Titre du brouillon');
    expect(revalidationRequests.flat()).not.toContain('cms-page-rubrique-design');
    const { a } = await agent();
    expect((await a.get('/api/cms/pages/page/rubrique-design')).body.blocks[0].title).toBe('Titre en ligne');
    const prev = await ed.get(`/api/admin/cms/pages/${id}/draft/preview`).expect(200);
    expect(prev.body).toMatchObject({ isDraft: true, slug: 'rubrique-design' });
    expect(prev.body.blocks[0].title).toBe('Titre du brouillon');
    // la page de rubrique garde exactement un bloc « Contenu de la rubrique », brouillon compris
    expect((await put(ed, `/api/admin/cms/pages/${id}/draft`, { blocks: [{ type: 'intro', title: 'Sans contenu' }] })).status).toBe(400);
    await ed.post(`/api/admin/cms/pages/${id}/draft/publish`).expect(200);
    expect((await a.get('/api/cms/pages/page/rubrique-design')).body.blocks[0].title).toBe('Titre du brouillon');
    expect(revalidationRequests.flat()).toContain('cms-page-rubrique-design');
    const full = (await ed.get(`/api/admin/cms/pages/${id}`)).body;
    expect(full.draft).toBeNull();
    const versions = (await ed.get(`/api/admin/cms/pages/${id}/versions`)).body.items as { version: number; kind: string }[];
    expect(versions.map((v) => v.kind)).toEqual(['published', 'draft', 'published']);
    expect(new Set(versions.map((v) => v.version)).size).toBe(3);
  });

  it('abandonner le brouillon ; restaurer une version dans le brouillon ; droits', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const id = await page(ed);
    await put(ed, `/api/admin/cms/pages/${id}/draft`, { title: 'Nouveau titre' }).expect(200);
    await del(ed, `/api/admin/cms/pages/${id}/draft`).expect(200);
    expect((await ed.get(`/api/admin/cms/pages/${id}`)).body.draft).toBeNull();
    await ed.a.patch(`/api/admin/cms/pages/${id}`).set('X-CSRF-Token', ed.csrf).send({ blocks: [{ type: 'intro', title: 'Deuxième version' }, { type: 'main' }] }).expect(200);
    await ed.post(`/api/admin/cms/pages/${id}/versions/1/restore?to=draft`).expect(200);
    const after = (await ed.get(`/api/admin/cms/pages/${id}`)).body;
    expect(after.blocks[0].title).toBe('Deuxième version');
    expect(after.draft.blocks[0].title).toBe('Titre en ligne');
    const user = await registeredAgent();
    expect((await user.a.put(`/api/admin/cms/pages/${id}/draft`).set('X-CSRF-Token', user.csrf).send({ title: 'Pirate' })).status).toBe(403);
    expect((await (await staffAgent('karim@wisal.ma', 'sales')).post(`/api/admin/cms/pages/${id}/draft/publish`)).status).toBe(403);
  });

  it('menus : brouillon invisible (menu jamais publié = menu par défaut du site), publier, abandonner', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const { a } = await agent();
    await put(ed, '/api/admin/cms/menus/header_actions/draft', { items: [{ label: 'Publier', href: '/immo/publier' }] }).expect(200);
    expect((await a.get('/api/cms/menus/header_actions')).body).toMatchObject({ exists: false, items: [] });
    expect((await ed.get('/api/admin/cms/menus/header_actions')).body.draft).toEqual([{ label: 'Publier', href: '/immo/publier', children: [] }]);
    await ed.post('/api/admin/cms/menus/header_actions/draft/publish').expect(200);
    expect((await a.get('/api/cms/menus/header_actions')).body).toMatchObject({ exists: true, items: [{ label: 'Publier', href: '/immo/publier' }] });
    expect(revalidationRequests.flat()).toContain('cms-menus');
    await put(ed, '/api/admin/cms/menus/header_actions/draft', { items: [] }).expect(200);
    await del(ed, '/api/admin/cms/menus/header_actions/draft').expect(200);
    expect((await a.get('/api/cms/menus/header_actions')).body.items).toHaveLength(1);
    expect((await ed.post('/api/admin/cms/menus/header_actions/draft/publish')).status).toBe(409);
  });
});

describe('#50 : catégories Équipement, Fournitures, Actualités dans la taxonomie', () => {
  it('reprise : les vues gardent les mêmes identifiants que la taxonomie', async () => {
    const t = await db.execute<{ n: number }>(sql`select count(*)::int as n from taxonomy_terms where scheme = 'equip.category'`);
    const v = await db.execute<{ n: number }>(sql`select count(*)::int as n from equip_categories e join taxonomy_terms t on t.id = e.id`);
    expect(v.rows[0]!.n).toBe(t.rows[0]!.n);
  });

  it('création par l’écran « Catégories » avec coefficient, lue par le catalogue ; ancienne route toujours valable', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const c = await ed.post('/api/admin/taxonomy/schemes/equip.category/terms', { labelFr: 'Test lasers', slug: 'test-lasers', extra: { coefficient: 1.5 } }).expect(201);
    expect(c.body.extra).toEqual({ coefficient: 1.5 });
    expect((await ed.post('/api/admin/taxonomy/schemes/equip.category/terms', { labelFr: 'Test hors bornes', slug: 'test-bornes', extra: { coefficient: 50 } })).status).toBe(400);
    const { a } = await agent();
    const meta = (await a.get('/api/equip/meta').expect(200)).body;
    expect(JSON.stringify(meta.categories)).toContain('test-lasers');
    const tree = (await ed.get('/api/admin/taxonomy/schemes/equip.category').expect(200)).body;
    expect(tree.scheme.fields[0].key).toBe('coefficient');
    const old = await ed.post('/api/admin/equip/categories', { slug: 'test-sous-lasers', name: 'Test sous-catégorie', parentId: c.body.id, position: 2, coefficient: null, active: true });
    expect(old.status).toBe(201);
    const view = await db.execute<{ parent_id: string; position: number }>(sql`select parent_id, position from equip_categories where slug = 'test-sous-lasers'`);
    expect(view.rows[0]).toMatchObject({ parent_id: c.body.id, position: 2 });
  });

  it('fusion de deux rubriques Actualités : articles réaffectés, ancienne adresse redirigée', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const src = await ed.post('/api/admin/media/categories', { slug: 'test-ancienne', name: 'Ancienne rubrique' }).expect(201);
    const dst = await ed.post('/api/admin/media/categories', { slug: 'test-nouvelle', name: 'Nouvelle rubrique' }).expect(201);
    const art = await ed.post('/api/admin/cms/pages', { type: 'article', slug: 'article-fusion', title: 'Article à réaffecter', blocks: [], seo: {} }).expect(201);
    await put(ed, `/api/admin/media/articles/${art.body.id}/meta`, { categoryId: src.body.id, tags: [], sources: [], featured: false }).expect(200);
    const preview = (await ed.get(`/api/admin/taxonomy/terms/${src.body.id}/merge-preview?targetId=${dst.body.id}`).expect(200)).body;
    expect(preview.total).toBe(1);
    await ed.post(`/api/admin/taxonomy/terms/${src.body.id}/merge`, { targetId: dst.body.id }).expect(200);
    const meta = await db.execute<{ category_id: string }>(sql`select category_id from media_article_meta where page_id = ${art.body.id}`);
    expect(meta.rows[0]!.category_id).toBe(dst.body.id);
    const { a } = await agent();
    expect((await a.get('/api/media/categories/test-ancienne').expect(200)).body).toEqual({ redirectTo: 'test-nouvelle' });
    expect((await a.get('/api/media/categories/test-nouvelle').expect(200)).body.name).toBe('Nouvelle rubrique');
    expect(revalidationRequests.flat()).toContain('media-categories');
  });

  it('#53 : plus aucune offre ni profil sur l’ancienne catégorie « assistant »', async () => {
    const r = await db.execute<{ n: number }>(sql`select (select count(*) from listings where rubric = 'career' and category = 'assistant') + (select count(*) from candidate_profiles where profession = 'assistant') as n`);
    expect(Number(r.rows[0]!.n)).toBe(0);
  });
});

describe('reprise des pages par blocs (migration 0043)', () => {
  it('Espace candidats, Aménagement, Travaux : blocs valides (mêmes règles que l’admin), un seul « Contenu de la rubrique »', async () => {
    const file = readFileSync(new URL('../drizzle/0043_rien_en_dur_2_contenu.sql', import.meta.url), 'utf8');
    const inserts = file.split('--> statement-breakpoint').filter((s) => s.includes('INSERT INTO "cms_pages"'));
    expect(inserts).toHaveLength(3);
    for (const stmt of inserts) await db.execute(sql.raw(stmt));
    for (const slug of ['rubrique-candidats', 'rubrique-design', 'rubrique-build']) {
      const r = await db.execute<{ blocks: unknown[] }>(sql`select blocks from cms_pages where slug = ${slug}`);
      const blocks = r.rows[0]!.blocks;
      const parsed = z.array(blockSchema).safeParse(blocks);
      expect(parsed.success, `${slug} : ${JSON.stringify(parsed.error?.issues[0])}`).toBe(true);
      expect(blocks.filter((b) => (b as { type: string }).type === 'main')).toHaveLength(1);
    }
  });
});
