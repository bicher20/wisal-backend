import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { candidateProfiles, listings, savedSearches, taxonomyTerms } from '../src/db/schema.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { seedVocabulary } from './vocab.js';

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate tags, crm_labels cascade`);
  // Catégories des catalogues (Équipement, Fournitures, Actualités) gardées : produits et articles y sont rattachés (#50)
  await db.execute(sql`update taxonomy_terms set merged_into_id = null where scheme not in ('equip.category', 'supply.category', 'media.category')`);
  await db.execute(sql`delete from taxonomy_terms where parent_id is not null and scheme not in ('equip.category', 'supply.category', 'media.category')`);
  await db.execute(sql`delete from taxonomy_terms where scheme not in ('equip.category', 'supply.category', 'media.category')`);
  await seedVocabulary();
});

type AnyAgent = { a: Awaited<ReturnType<typeof agent>>['a']; csrf: string };
const patch = (ag: AnyAgent, url: string, body: object) => ag.a.patch(url).set('X-CSRF-Token', ag.csrf).send(body);
const del = (ag: AnyAgent, url: string) => ag.a.delete(url).set('X-CSRF-Token', ag.csrf);
const term = async (scheme: string, code: string) => (await db.select().from(taxonomyTerms).where(sql`${taxonomyTerms.scheme} = ${scheme} and ${taxonomyTerms.code} = ${code}`))[0]!;

const job = (over: Record<string, unknown> = {}) => ({
  transaction: 'cdi',
  category: 'dental_assistant',
  title: 'Assistante dentaire confirmée',
  description: 'Cabinet moderne à Maârif recherche une assistante dentaire : accueil, aide au fauteuil, stérilisation, gestion des rendez-vous. Expérience souhaitée.',
  city: 'Casablanca',
  details: { experienceLevel: 'experienced', schedule: 'full_time' },
  ...over,
});

describe('Taxonomie : catégories gérées sans code', () => {
  it('listes reprises (codes inchangés), arbre public, droits', async () => {
    const { a } = await agent();
    const tree = await a.get('/api/taxonomy/lab.work').expect(200);
    expect(tree.body.items[0]).toMatchObject({ code: 'fixed', label: 'Prothèse fixe' });
    expect(tree.body.items[0].children.map((c: { code: string }) => c.code)).toContain('couronne');
    expect((await a.get('/api/taxonomy/inconnu')).status).toBe(400);
    expect((await a.get('/api/career/meta')).body.professions.dentist).toBe('Chirurgien-dentiste');

    expect((await (await staffAgent('karim@wisal.ma', 'sales')).get('/api/admin/taxonomy')).status).toBe(403);
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const all = await editor.get('/api/admin/taxonomy').expect(200);
    expect(all.body.schemes.map((s: { key: string }) => s.key)).toContain('immo.category');
    // #50 : plus de table dédiée, les catalogues sont des listes de la taxonomie
    expect(all.body.dedicated).toEqual([]);
    expect(all.body.schemes.map((s: { key: string }) => s.key)).toEqual(expect.arrayContaining(['equip.category', 'supply.category', 'media.category']));
  });

  it('créer une catégorie : visible dans /meta, acceptée par le formulaire ; renommer ; archiver la retire des formulaires', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const created = await editor.post('/api/admin/taxonomy/schemes/career.profession/terms', { labelFr: 'Hygiéniste dentaire', icon: 'Tooth', seoTitle: 'Offres d’emploi hygiéniste dentaire' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ code: 'hygieniste_dentaire', slug: 'hygieniste-dentaire', sortOrder: 11 });
    expect((await editor.post('/api/admin/taxonomy/schemes/career.profession/terms', { labelFr: 'Hygiéniste dentaire' })).status).toBe(409);
    expect((await editor.post('/api/admin/taxonomy/schemes/career.profession/terms', { labelFr: 'X', icon: '<script>' })).status).toBe(400);

    const { a } = await agent();
    expect((await a.get('/api/career/meta')).body.professions.hygieniste_dentaire).toBe('Hygiéniste dentaire');
    const dr = await registeredAgent({ email: 'dr.amal@example.ma' });
    expect((await dr.post('/api/career/my-jobs', job({ category: 'hygieniste_dentaire' }))).status).toBe(201);
    expect((await dr.post('/api/career/my-jobs', job({ category: 'metier_inconnu' }))).status).toBe(400);

    await patch(editor, `/api/admin/taxonomy/terms/${created.body.id}`, { labelFr: 'Hygiéniste bucco-dentaire' }).expect(200);
    expect((await a.get('/api/career/meta')).body.professions.hygieniste_dentaire).toBe('Hygiéniste bucco-dentaire');

    await editor.post(`/api/admin/taxonomy/terms/${created.body.id}/archive`).expect(200);
    expect((await a.get('/api/career/meta')).body.professions).not.toHaveProperty('hygieniste_dentaire');
    expect((await dr.post('/api/career/my-jobs', job({ category: 'hygieniste_dentaire' }))).status).toBe(400);
    const admin = await editor.get('/api/admin/taxonomy/schemes/career.profession').expect(200);
    expect(admin.body.items.find((i: { code: string }) => i.code === 'hygieniste_dentaire')).toMatchObject({ status: 'archived', usageTotal: 1, usage: { Offres: 1 } });
  });

  it('fusion : offres, profils et alertes réaffectés ; suppression refusée si utilisée ; verrous des règles métier', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const dr = await registeredAgent({ email: 'dr.amal@example.ma' });
    const extra = await editor.post('/api/admin/taxonomy/schemes/career.profession/terms', { labelFr: 'Aide dentaire' });
    const j = await dr.post('/api/career/my-jobs', job({ category: 'aide_dentaire' }));
    const c = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName: 'Alaoui' });
    await c.a.put('/api/career/profile').set('X-CSRF-Token', c.csrf).send({ headline: 'Aide dentaire motivée', profession: 'aide_dentaire', experienceLevel: 'junior', city: 'Casablanca', contractTypes: ['cdi'] }).expect(200);
    await c.post('/api/alerts', { rubric: 'career', name: 'Aide', filters: { category: 'aide_dentaire' } }).expect(201);

    expect((await del(editor, `/api/admin/taxonomy/terms/${extra.body.id}`)).status).toBe(409);
    const target = await term('career.profession', 'dental_assistant');
    const preview = await editor.get(`/api/admin/taxonomy/terms/${extra.body.id}/merge-preview?targetId=${target.id}`).expect(200);
    expect(preview.body).toMatchObject({ total: 3, usage: { Offres: 1, 'Profils candidats': 1, Alertes: 1 } });
    await editor.post(`/api/admin/taxonomy/terms/${extra.body.id}/merge`, { targetId: target.id }).expect(200);
    expect((await db.select().from(listings).where(eq(listings.id, j.body.id)))[0]!.category).toBe('dental_assistant');
    expect((await db.select().from(candidateProfiles))[0]!.profession).toBe('dental_assistant');
    expect(((await db.select().from(savedSearches))[0]!.filters as { category: string }).category).toBe('dental_assistant');
    expect((await term('career.profession', 'aide_dentaire')).mergedIntoId).toBe(target.id);

    // Tableau JSON (types de contrat du profil) : réaffecté sans doublon
    const cdd = await term('career.contract', 'cdd');
    const cdi = await term('career.contract', 'cdi');
    await db.update(candidateProfiles).set({ contractTypes: ['cdi', 'cdd'] });
    await editor.post(`/api/admin/taxonomy/terms/${cdd.id}/merge`, { targetId: cdi.id }).expect(200);
    expect((await db.select().from(candidateProfiles))[0]!.contractTypes).toEqual(['cdi']);

    // Verrous : « Stage » (Campus), types d'annonce Immo, Lab (règles de dents)
    const internship = await term('career.contract', 'internship');
    expect((await editor.post(`/api/admin/taxonomy/terms/${internship.id}/archive`)).body.code).toBe('LOCKED');
    expect((await editor.post(`/api/admin/taxonomy/terms/${internship.id}/merge`, { targetId: cdi.id })).body.code).toBe('LOCKED');
    await patch(editor, `/api/admin/taxonomy/terms/${internship.id}`, { labelFr: 'Stage (Campus)' }).expect(200);
    expect((await editor.post('/api/admin/taxonomy/schemes/lab.work/terms', { labelFr: 'Nouveau travail' })).body.code).toBe('CREATE_DISABLED');
    const unused = await editor.post('/api/admin/taxonomy/schemes/immo.category/terms', { labelFr: 'Plateau de bureaux' });
    await del(editor, `/api/admin/taxonomy/terms/${unused.body.id}`).expect(204);
  });

  it('réordonner (glisser-déposer) et sous-catégories : deux niveaux au plus', async () => {
    const editor = await staffAgent('nadia@wisal.ma', 'moderator');
    const admin = await editor.get('/api/admin/taxonomy/schemes/academy.theme').expect(200);
    const ids = admin.body.items.map((i: { id: string }) => i.id).reverse();
    await editor.post('/api/admin/taxonomy/schemes/academy.theme/reorder', { parentId: null, ids }).expect(204);
    const meta = await (await agent()).a.get('/api/academy/meta').expect(200);
    expect(Object.keys(meta.body.themes)[0]).toBe('numerique');
    expect((await editor.post('/api/admin/taxonomy/schemes/academy.theme/reorder', { parentId: null, ids: ids.slice(1) })).status).toBe(400);

    const parent = admin.body.items[0].id;
    expect((await editor.post('/api/admin/taxonomy/schemes/academy.theme/terms', { labelFr: 'Sous-thème', parentId: parent })).body.code).toBe('NO_SUBCATEGORY');
    const fixed = await term('lab.work', 'fixed');
    const couronne = await term('lab.work', 'couronne');
    expect((await editor.post(`/api/admin/taxonomy/terms/${couronne.id}/move`, { parentId: null })).body.code).toBe('LOCKED');
    expect((await editor.post('/api/admin/taxonomy/schemes/lab.work/reorder', { parentId: fixed.id, ids: [couronne.id] })).status).toBe(400);
  });
});
