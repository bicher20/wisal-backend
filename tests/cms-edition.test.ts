/** Édition des pages (lot B4) : programmation, date de publication, adresses changées, mise à jour partielle, conflits. */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { cmsPages } from '../src/db/schema.js';
import { publishScheduled } from '../src/modules/cms/cms.service.js';
import { agent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);
type Ed = Awaited<ReturnType<typeof staffAgent>>;
const texte = (t: string) => [{ type: 'rich_text', html: `<p>${t}</p>` }];
const creer = async (ed: Ed, over: Record<string, unknown> = {}) => (await ed.post('/api/admin/cms/pages', { type: 'article', slug: 'ouvrir-son-cabinet', title: 'Ouvrir son cabinet', seo: { noindex: false }, ...over }).expect(201)).body as { id: string };
const brouillon = (ed: Ed, id: string, body: object) => ed.a.put(`/api/admin/cms/pages/${id}/draft`).set('X-CSRF-Token', ed.csrf).send(body);
const publier = (ed: Ed, id: string, body: object = {}) => ed.post(`/api/admin/cms/pages/${id}/draft/publish`, body);
const programmer = (ed: Ed, id: string) => ed.post(`/api/admin/cms/pages/${id}/publication`, { action: 'schedule', publishAt: new Date(Date.now() + 60_000).toISOString() });
const echeance = (id: string) => db.update(cmsPages).set({ publishAt: new Date(Date.now() - 1000) }).where(eq(cmsPages.id, id));
const lirePage = async (id: string) => (await db.select().from(cmsPages).where(eq(cmsPages.id, id)))[0]!;

describe('publication programmée (A04-1)', () => {
  it('article neuf rédigé en brouillon : le dernier brouillon, même enregistré après la programmation, sort à l’heure', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const { id } = await creer(ed);
    await brouillon(ed, id, { blocks: texte('Première rédaction') }).expect(200);
    expect((await programmer(ed, id)).status).toBe(200);
    await brouillon(ed, id, { title: 'Ouvrir son cabinet en 2027', blocks: texte('Version finale') }).expect(200);
    await echeance(id);
    expect(await publishScheduled(db)).toBe(1);
    const { a } = await agent();
    const r = await a.get('/api/cms/pages/article/ouvrir-son-cabinet').expect(200);
    expect(r.body.title).toBe('Ouvrir son cabinet en 2027');
    expect(r.body.blocks[0].html).toContain('Version finale');
    expect((await lirePage(id)).draft).toBeNull();
    expect(await publishScheduled(db)).toBe(0);
  });

  it('page en ligne : programmation refusée, elle reste sur le site', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const { id } = await creer(ed, { blocks: texte('En ligne') });
    await publier(ed, id).expect(200);
    const r = await programmer(ed, id);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('ALREADY_PUBLISHED');
    const { a } = await agent();
    await a.get('/api/cms/pages/article/ouvrir-son-cabinet').expect(200);
  });

  it('une page impossible à publier (adresse prise) n’empêche pas les autres de sortir', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const un = await creer(ed);
    const deux = await creer(ed, { slug: 'recruter-une-assistante' });
    await brouillon(ed, un.id, { slug: 'adresse-convoitee' }).expect(200);
    await creer(ed, { slug: 'adresse-convoitee' });
    for (const p of [un, deux]) {
      await programmer(ed, p.id).expect(200);
      await echeance(p.id);
    }
    expect(await publishScheduled(db)).toBe(1);
    expect((await lirePage(un.id)).status).toBe('scheduled');
    expect((await lirePage(deux.id)).status).toBe('published');
  });
});

it('republier garde la date de première mise en ligne (A04-8)', async () => {
  const ed = await staffAgent('redaction@wisal.ma', 'editor');
  const { id } = await creer(ed, { blocks: texte('Faute') });
  await publier(ed, id).expect(200);
  const avant = await lirePage(id);
  await new Promise((ok) => setTimeout(ok, 20));
  await brouillon(ed, id, { blocks: texte('Corrigé') }).expect(200);
  await publier(ed, id).expect(200);
  const apres = await lirePage(id);
  expect(apres.publishedAt).toEqual(avant.publishedAt);
  expect(apres.updatedAt.getTime()).toBeGreaterThan(avant.updatedAt.getTime());
});

it('adresse changée : l’ancienne donne la nouvelle, même après plus de 30 enregistrements (A04-9)', async () => {
  const ed = await staffAgent('redaction@wisal.ma', 'editor');
  const { id } = await creer(ed, { blocks: texte('Contenu') });
  await publier(ed, id).expect(200);
  await brouillon(ed, id, { slug: 'ouvrir-un-cabinet-dentaire' }).expect(200);
  await publier(ed, id).expect(200);
  for (let i = 0; i < 32; i++) await brouillon(ed, id, { title: `Titre ${i}` }).expect(200);
  const { a } = await agent();
  for (const url of ['/api/cms/pages/article/ouvrir-son-cabinet', '/api/media/articles/article/ouvrir-son-cabinet']) {
    const r = await a.get(url);
    expect(r.status).toBe(404); // un site qui ne connaît pas encore `redirectTo` garde sa page « introuvable »
    expect(r.body).toMatchObject({ code: 'PAGE_MOVED', details: { redirectTo: 'ouvrir-un-cabinet-dentaire' } });
  }
  expect((await a.get('/api/cms/pages/article/jamais-existe')).body.code).toBe('NOT_FOUND');
  await ed.post(`/api/admin/cms/pages/${id}/publication`, { action: 'unpublish' }).expect(200);
  expect((await a.get('/api/cms/pages/article/ouvrir-son-cabinet')).body.code).toBe('NOT_FOUND');
}, 120_000);

it('modifier le titre seul ne touche pas au référencement (A04-10)', async () => {
  const ed = await staffAgent('redaction@wisal.ma', 'editor');
  const seo = { title: 'Titre SEO', description: 'Description', noindex: true };
  const { id } = await creer(ed, { seo });
  await ed.a.patch(`/api/admin/cms/pages/${id}`).set('X-CSRF-Token', ed.csrf).send({ title: 'Nouveau titre' }).expect(200);
  expect((await lirePage(id)).seo).toEqual(seo);
  await brouillon(ed, id, { title: 'Encore un titre' }).expect(200);
  expect((await lirePage(id)).draft).toMatchObject({ seo });
});

describe('deux rédacteurs sur la même page (A10-7)', () => {
  const etat = async (ed: Ed, id: string) => {
    const p = (await ed.get(`/api/admin/cms/pages/${id}`)).body;
    return { version: p.version, draftUpdatedAt: p.draftUpdatedAt };
  };
  it('second enregistrement parti du même état : 409, le travail du premier est gardé ; sans `base` : comme avant', async () => {
    const a = await staffAgent('redaction@wisal.ma', 'editor');
    const b = await staffAgent('redaction2@wisal.ma', 'editor');
    const { id } = await creer(a);
    const base = await etat(a, id);
    await brouillon(a, id, { blocks: texte('Paragraphe de A'), base }).expect(200);
    const r = await brouillon(b, id, { title: 'Titre de B', blocks: [], base });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'PAGE_CHANGED', details: { draftUpdatedById: a.id } });
    expect(JSON.stringify((await lirePage(id)).draft)).toContain('Paragraphe de A');
    expect((await publier(b, id, { base })).status).toBe(409);
    // Rechargée : l'état est à jour
    await brouillon(b, id, { title: 'Titre de B', base: await etat(b, id) }).expect(200);
    // Publiée entre-temps : la version a changé, même sans brouillon
    const avantPub = await etat(a, id);
    await publier(a, id, { base: avantPub }).expect(200);
    expect((await brouillon(b, id, { title: 'Trop tard', base: { ...avantPub, draftUpdatedAt: null } })).status).toBe(409);
    await brouillon(b, id, { title: 'Ancien écran' }).expect(200);
  });
});
