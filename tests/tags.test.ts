import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, inspirations, leads, mediaArticleMeta, tagLinks, tags, users } from '../src/db/schema.js';
import { normalizeTag, tagSlug } from '../src/modules/tags/tags.normalize.js';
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

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
type AnyAgent = { a: Awaited<ReturnType<typeof agent>>['a']; csrf: string };
const patch = (ag: AnyAgent, url: string, body: object) => ag.a.patch(url).set('X-CSRF-Token', ag.csrf).send(body);
const del = (ag: AnyAgent, url: string) => ag.a.delete(url).set('X-CSRF-Token', ag.csrf);
type Staff = Awaited<ReturnType<typeof staffAgent>>;

const job = (over: Record<string, unknown> = {}) => ({
  transaction: 'cdi',
  category: 'dentist',
  title: 'Chirurgien-dentiste orthodontie exclusive',
  description: 'Centre dentaire à Rabat recherche un praticien pour une activité d’orthodontie : aligneurs, multi-attaches, suivi des patients, équipe stable.',
  city: 'Rabat',
  details: { experienceLevel: 'experienced', schedule: 'full_time', specialties: ['orthodontics'] },
  ...over,
});

async function publishedJob(owner: Ag, mod: Staff, over = {}) {
  const created = await owner.post('/api/career/my-jobs', job(over));
  expect(created.status).toBe(201);
  await owner.post(`/api/career/my-jobs/${created.body.id}/submit`).expect(200);
  await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'approve' }).expect(200);
  return created.body as { id: string; slug: string };
}

async function publishedCourse(theme: string, extraTagSlugs: string[] = []) {
  const [u] = await db.select().from(users).limit(1);
  const [c] = await db
    .insert(academyCourses)
    .values({ slug: `formation-${theme}`, createdById: u!.id, title: `Formation ${theme}`, summary: 'Résumé de la formation de démonstration.', description: 'Description.', theme, format: 'elearning', status: 'published', publishedAt: new Date() })
    .returning();
  const { setContentTags, resolveUserTags } = await import('../src/modules/tags/tags.service.js');
  await setContentTags(db, 'course', c!.id, { manual: await resolveUserTags(db, 'course', extraTagSlugs), derivedKeys: [`academy.theme:${theme}`] });
  return c!;
}

describe('Tags communs : normalisation', () => {
  it('casse, accents, ponctuation et pluriels simples', () => {
    expect(normalizeTag('Implantologies')).toBe(normalizeTag('IMPLANTOLOGIE'));
    expect(normalizeTag('  Hygiène & asepsie ')).toBe('hygiene asepsie');
    expect(normalizeTag('Cœur')).toBe('coeur');
    expect(tagSlug("Accueil et salle d'attente")).toBe('accueil-et-salle-dattente');
  });
});

describe('Tags communs : public', () => {
  it('autocomplétion par facette, sans accents, tags archivés exclus, limite de débit présente', async () => {
    const { a } = await agent();
    const r = await a.get('/api/tags?q=implanto').expect(200);
    expect(r.body.items[0]).toMatchObject({ slug: 'implantologie', label: 'Implantologie', facet: 'specialty' });
    expect(r.headers).toHaveProperty('ratelimit-policy');
    const skills = await a.get('/api/tags?facet=skill').expect(200);
    expect(skills.body.items.every((t: { facet: string }) => t.facet === 'skill')).toBe(true);
    const forProducts = await a.get('/api/tags?target=product').expect(200);
    expect(new Set(forProducts.body.items.map((t: { facet: string }) => t.facet))).not.toContain('skill');
    await db.update(tags).set({ status: 'archived' }).where(eq(tags.slug, 'implantologie'));
    expect((await a.get('/api/tags?q=implanto')).body.items).toHaveLength(0);
    expect((await a.get('/api/tags?facet=inconnue')).status).toBe(400);
  });

  it('offre : spécialités dérivées + compétences choisies, filtre ?tag= (OU dans une facette, ET entre facettes), tag inconnu refusé', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await registeredAgent({ email: 'dr.amal@example.ma' });
    const bad = await dr.post('/api/career/my-jobs', job({ tags: ['tag-qui-nexiste-pas'] }));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('UNKNOWN_TAG');
    // Facette refusée pour une offre (usage clinique = produits)
    expect((await dr.post('/api/career/my-jobs', job({ tags: ['blanchiment'] }))).body.code).toBe('UNKNOWN_TAG');

    const ortho = await publishedJob(dr, mod, { tags: ['empreinte-optique', 'pose-daligneurs'] });
    const implant = await publishedJob(dr, mod, { title: 'Chirurgien-dentiste implantologie Rabat', details: { experienceLevel: 'experienced', schedule: 'full_time', specialties: ['implantology'] }, tags: ['empreinte-optique'] });

    const { a } = await agent();
    const detail = await a.get(`/api/career/jobs/${ortho.slug}`).expect(200);
    expect(detail.body.tags.map((t: { slug: string }) => t.slug).sort()).toEqual(['empreinte-optique', 'orthodontie', 'pose-daligneurs']);
    const list = await a.get('/api/career/jobs').expect(200);
    expect(list.body.items[0].tags.length).toBeGreaterThan(0);

    expect((await a.get('/api/career/jobs?tag=orthodontie')).body.total).toBe(1);
    expect((await a.get('/api/career/jobs?tag=orthodontie&tag=implantologie')).body.total).toBe(2); // même facette : OU
    expect((await a.get('/api/career/jobs?tag=implantologie&tag=pose-daligneurs')).body.total).toBe(0); // facettes différentes : ET
    expect((await a.get('/api/career/jobs?tag=empreinte-optique&tag=implantologie')).body.items[0].id).toBe(implant.id);
    expect((await a.get('/api/career/jobs?tag=inconnu')).body.total).toBe(0);

    // Modifier les spécialités recalcule les tags dérivés sans toucher aux tags choisis
    await patch(dr, `/api/career/my-jobs/${ortho.id}`, { details: { specialties: ['endodontics'] } }).expect(200);
    const mine = await dr.get(`/api/career/my-jobs/${ortho.id}`).expect(200);
    expect(mine.body.tags.map((t: { slug: string }) => t.slug).sort()).toEqual(['empreinte-optique', 'endodontie', 'pose-daligneurs']);
  });

  it('profil candidat : compétences choisies, « Offres pour vous » classées par tags communs, alerte avec tag', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await registeredAgent({ email: 'dr.amal@example.ma' });
    const ortho = await publishedJob(dr, mod, { tags: ['pose-daligneurs'] });
    await publishedJob(dr, mod, { title: 'Chirurgien-dentiste en omnipratique Rabat', details: { experienceLevel: 'experienced', schedule: 'full_time', specialties: ['general'] } });
    const c = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName: 'Alaoui' });
    const saved = await c.a
      .put('/api/career/profile')
      .set('X-CSRF-Token', c.csrf)
      .send({ headline: 'Orthodontiste, aligneurs', profession: 'orthodontist', experienceLevel: 'experienced', city: 'Rabat', specialties: ['orthodontics'], tags: ['pose-daligneurs'], visibility: 'searchable' })
      .expect(200);
    expect(saved.body.profile.skills).toEqual(["Pose d'aligneurs"]);
    expect(saved.body.tags.map((t: { slug: string }) => t.slug).sort()).toEqual(['orthodontie', 'pose-daligneurs']);
    const forMe = await c.get('/api/career/jobs/for-me').expect(200);
    expect(forMe.body.items[0]).toMatchObject({ id: ortho.id, score: 2 });
    expect(forMe.body.items).toHaveLength(1);
    expect((await (await agent()).a.get('/api/career/jobs/for-me')).status).toBe(401);

    const alert = await c.post('/api/alerts', { rubric: 'career', name: 'Ortho', filters: { tag: ['orthodontie'] } });
    expect(alert.status).toBe(201);
    expect(alert.body.filters.tag).toEqual(['orthodontie']);
  });

  it('suggestions croisées : formations liées à une offre, contenu non publié introuvable ; page tag indexable à partir de 3 contenus', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await registeredAgent({ email: 'dr.amal@example.ma' });
    const j = await publishedJob(dr, mod);
    const course = await publishedCourse('orthodontie');
    await publishedCourse('gestion');
    const { a } = await agent();
    const rel = await a.get(`/api/tags/related?target=listing&id=${j.id}&want=course`).expect(200);
    expect(rel.body.groups.course.map((c: { id: string }) => c.id)).toEqual([course.id]);
    expect(rel.body.groups.course[0]).toMatchObject({ slug: 'formation-orthodontie', score: 1 });
    const back = await a.get(`/api/tags/related?target=course&id=${course.id}&want=listing&want=course`).expect(200);
    expect(back.body.groups.listing[0].id).toBe(j.id);
    expect(back.body.groups.course).toEqual([]);
    await db.update(academyCourses).set({ status: 'draft' }).where(eq(academyCourses.id, course.id));
    expect((await a.get(`/api/tags/related?target=course&id=${course.id}&want=listing`)).status).toBe(404);

    const page = await a.get('/api/tags/orthodontie').expect(200);
    expect(page.body).toMatchObject({ tag: { label: 'Orthodontie', facet: 'specialty' }, total: 1, indexable: false });
    await publishedJob(dr, mod, { title: 'Orthodontiste à Rabat, temps partiel' });
    await publishedJob(dr, mod, { title: 'Orthodontiste à Rabat, remplacement' });
    const page3 = await a.get('/api/tags/orthodontie').expect(200);
    expect(page3.body).toMatchObject({ total: 3, indexable: true });
    expect(page3.body.groups.listing.total).toBe(3);
    expect((await a.get('/api/tags/sitemap')).body.items.map((i: { slug: string }) => i.slug)).toEqual(['orthodontie']);
    expect((await a.get('/api/tags/inconnu')).status).toBe(404);
  });
});

describe('Tags communs : administration', () => {
  it('droits : rédaction et modération oui, commercial et clients non', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await sales.get('/api/admin/tags')).status).toBe(403);
    const user = await registeredAgent();
    expect((await user.get('/api/admin/tags')).status).toBe(403);
    expect((await (await agent()).a.get('/api/admin/tags')).status).toBe(401);
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const list = await editor.get('/api/admin/tags?facet=specialty').expect(200);
    expect(list.body.items).toHaveLength(9);
    expect(list.body.items[0]).toMatchObject({ labelFr: 'Omnipratique', usageTotal: 0 });
  });

  it('créer (doublon refusé), renommer (ancien libellé en synonyme), fusionner avec aperçu, archiver, supprimer', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const created = await editor.post('/api/admin/tags', { labelFr: 'Cone beam (CBCT)', facet: 'skill', synonyms: ['CBCT'] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ slug: 'cone-beam-cbct', norm: 'cone beam cbct', synonyms: ['cbct'] });
    const dup = await editor.post('/api/admin/tags', { labelFr: 'CONE-BEAMS (CBCT)', facet: 'skill' });
    expect(dup.status).toBe(409);
    expect((await editor.post('/api/admin/tags', { labelFr: 'Cone beam', facet: 'skill', extra: 1 })).status).toBe(400);

    const renamed = await patch(editor, `/api/admin/tags/${created.body.id}`, { labelFr: 'Imagerie 3D (CBCT)' }).expect(200);
    expect(renamed.body.synonyms).toEqual(expect.arrayContaining(['cbct', 'cone beam cbct']));
    expect((await (await agent()).a.get('/api/tags?q=cone beam')).body.items[0].slug).toBe('cone-beam-cbct');

    // Fusion : une offre porte les deux tags (doublon évité), une autre seulement la source
    const dr = await registeredAgent({ email: 'dr.amal@example.ma' });
    const j1 = await publishedJob(dr, mod, { tags: ['cone-beam-cbct', 'radiologie-numerique-et-cone-beam'] });
    const j2 = await publishedJob(dr, mod, { tags: ['cone-beam-cbct'] });
    const [target] = await db.select().from(tags).where(eq(tags.slug, 'radiologie-numerique-et-cone-beam'));
    const preview = await editor.get(`/api/admin/tags/${created.body.id}/merge-preview?targetId=${target!.id}`).expect(200);
    expect(preview.body).toMatchObject({ moved: 1, duplicates: 1, dropped: 0 });
    await editor.post(`/api/admin/tags/${created.body.id}/merge`, { targetId: target!.id }).expect(200);
    const links = await db.select().from(tagLinks).where(eq(tagLinks.tagId, target!.id));
    expect(links.map((l) => l.listingId).sort()).toEqual([j1.id, j2.id].sort());
    const [after] = await db.select().from(tags).where(eq(tags.id, target!.id));
    expect(after!.synonyms).toEqual(expect.arrayContaining(['imagerie 3d cbct', 'cbct']));
    const { a } = await agent();
    expect((await a.get('/api/tags/cone-beam-cbct')).body).toEqual({ redirectTo: 'radiologie-numerique-et-cone-beam' });
    expect((await a.get('/api/career/jobs?tag=cone-beam-cbct')).body.total).toBe(2); // ancien slug résolu
    expect((await editor.post(`/api/admin/tags/${created.body.id}/restore`)).status).toBe(400);

    // Suppression : refusée si utilisé, permise sinon ; archivage réversible
    expect((await del(editor, `/api/admin/tags/${target!.id}`)).status).toBe(409);
    await editor.post(`/api/admin/tags/${target!.id}/archive`).expect(200);
    expect((await dr.post('/api/career/my-jobs', job({ tags: ['radiologie-numerique-et-cone-beam'] }))).body.code).toBe('UNKNOWN_TAG');
    await editor.post(`/api/admin/tags/${target!.id}/restore`).expect(200);
    const unused = await editor.post('/api/admin/tags', { labelFr: 'Tag temporaire', facet: 'theme' });
    await del(editor, `/api/admin/tags/${unused.body.id}`).expect(204);
  });

  it('équipe : articles et galerie créent les tags manquants, colonnes texte synchronisées avec les slugs', async () => {
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    const p = await editor.post('/api/admin/cms/pages', { type: 'article', slug: 'bien-choisir-son-autoclave', title: 'Bien choisir son autoclave', rubric: 'equip', blocks: [{ type: 'rich_text', html: '<p>Texte</p>' }] });
    expect(p.status).toBe(201);
    const meta = await editor.a.put(`/api/admin/media/articles/${p.body.id}/meta`).set('X-CSRF-Token', editor.csrf).send({ categoryId: null, tags: ['Stérilisations', 'Autoclave classe B'], sources: [], featured: false }).expect(200);
    // « Stérilisations » rejoint le tag existant « Stérilisation » (usage clinique), « Autoclave classe B » est créé en thème
    expect(meta.body.tags).toEqual(['sterilisation', 'autoclave-classe-b']);
    expect(meta.body.tagItems.map((t: { facet: string }) => t.facet).sort()).toEqual(['clinical_use', 'theme']);
    const [m] = await db.select().from(mediaArticleMeta).where(eq(mediaArticleMeta.pageId, p.body.id));
    expect(m!.tags).toEqual(['sterilisation', 'autoclave-classe-b']);

    const insp = await editor.post('/api/admin/designbuild/inspirations', { rubric: 'design', title: 'Salle de soins lumineuse', tags: ['Salle de soins'] });
    expect(insp.status).toBe(201);
    const [i] = await db.select().from(inspirations).where(eq(inspirations.id, insp.body.id));
    expect(i!.tags).toEqual(['salle-de-soins']);

    // Renommage du slug : colonnes texte mises à jour
    const [t] = await db.select().from(tags).where(eq(tags.slug, 'salle-de-soins'));
    await patch(editor, `/api/admin/tags/${t!.id}`, { slug: 'salle-de-soin' }).expect(200);
    const [i2] = await db.select().from(inspirations).where(eq(inspirations.id, insp.body.id));
    expect(i2!.tags).toEqual(['salle-de-soin']);
  });
});

describe('Étiquettes internes du CRM', () => {
  it('commercial : créer, attribuer à un lead, filtrer ; rédaction refusée ; aucune route publique', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const label = await sales.post('/api/admin/crm-labels', { name: 'Client chaud', color: 'red' });
    expect(label.status).toBe(201);
    expect((await sales.post('/api/admin/crm-labels', { name: 'client CHAUD' })).status).toBe(409);
    const stage = (await db.execute<{ id: string }>(sql`select id from lead_stages order by position limit 1`)).rows[0]!;
    const [lead] = await db.insert(leads).values({ reference: 'WL-TEST-1', rubric: 'immo', type: 'contact_annonce', stageId: stage.id, slaDueAt: new Date(Date.now() + 3600_000), guestName: 'Test', guestEmail: 't@example.ma' } as typeof leads.$inferInsert).returning();
    const assigned = await sales.a.put(`/api/admin/crm-labels/leads/${lead!.id}`).set('X-CSRF-Token', sales.csrf).send({ labelIds: [label.body.id] }).expect(200);
    expect(assigned.body.items).toEqual([{ id: label.body.id, name: 'Client chaud', color: 'red' }]);
    const list = await sales.get(`/api/admin/crm/leads?label=${label.body.id}`).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].labels[0].name).toBe('Client chaud');
    expect((await sales.get(`/api/admin/crm/leads/${lead!.id}`)).body.labels).toHaveLength(1);
    const editor = await staffAgent('redaction@wisal.ma', 'editor');
    expect((await editor.get('/api/admin/crm-labels')).status).toBe(403);
    expect((await (await agent()).a.get('/api/tags?q=client')).body.items).toEqual([]);
    await patch(sales, `/api/admin/crm-labels/${label.body.id}`, { archived: true }).expect(200);
    expect((await sales.a.put(`/api/admin/crm-labels/leads/${lead!.id}`).set('X-CSRF-Token', sales.csrf).send({ labelIds: [label.body.id] })).status).toBe(400);
  });
});
