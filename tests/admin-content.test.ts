import { rm } from 'node:fs/promises';
import { and, eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, contentTrash, listings, memberships, notifications, promotionOrders, users } from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { seedVocabulary } from './vocab.js';

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table content_trash, academy_registrations, academy_sessions, academy_courses restart identity cascade`);
});
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

const jpeg = () => sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 200, g: 190, b: 170 } } }).jpeg().toBuffer();

const immo = (over: Record<string, unknown> = {}) => ({
  transaction: 'rent',
  category: 'medical_floor',
  title: 'Plateau médical de 120 m² idéal cabinet dentaire',
  description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
  city: 'Casablanca',
  district: 'Maârif',
  price: 18000,
  priceUnit: 'month',
  surfaceM2: 120,
  details: { floor: 2, elevator: true },
  ...over,
});

const internship = (over: Record<string, unknown> = {}) => ({
  transaction: 'internship',
  category: 'dental_assistant',
  title: 'Stage assistante dentaire (3 mois)',
  description: 'Cabinet moderne à Maârif accueille une stagiaire assistante dentaire : accueil, aide au fauteuil, stérilisation, rendez-vous. Encadrement assuré.',
  city: 'Casablanca',
  details: { experienceLevel: 'student', schedule: 'full_time' },
  ...over,
});

const course = (over: Record<string, unknown> = {}) => ({
  title: 'Implantologie : les bases chirurgicales',
  summary: 'Deux jours pour maîtriser la pose d’implants simples en cabinet.',
  description: 'Programme complet : indications, planification, chirurgie guidée, gestion des complications et suivi. Travaux pratiques sur modèles.',
  theme: 'implantologie',
  audiences: ['dentist'],
  format: 'in_person',
  ...over,
});

type Ag = Awaited<ReturnType<typeof staffAgent>>;
const send = (ag: Ag | Awaited<ReturnType<typeof agent>>, method: 'patch' | 'delete', url: string, body: object = {}) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body);
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;

describe('Contenus des rubriques par l’équipe (admin-crud)', () => {
  it('droits : anonyme 401, client 403, commercial 403, modération OK ; suppression définitive réservée au super admin', async () => {
    const anon = await agent();
    expect((await anon.get('/api/admin/content/listings')).status).toBe(401);
    const customer = await registeredAgent();
    for (const url of ['/api/admin/content/listings', '/api/admin/content/courses', '/api/admin/content/trash', '/api/admin/content/owners?q=amal']) expect((await customer.get(url)).status).toBe(403);
    expect((await customer.post('/api/admin/content/listings', { rubric: 'immo', ownerId: await userId('dr.amal@example.ma'), data: immo() })).status).toBe(403);
    const sales = await staffAgent('sales@wisal.ma', 'sales');
    for (const url of ['/api/admin/content/listings', '/api/admin/content/courses', '/api/admin/content/trash', '/api/admin/content/listings/export.csv']) expect((await sales.get(url)).status).toBe(403);
    expect((await sales.post('/api/admin/content/listings/bulk', { ids: ['00000000-0000-4000-8000-000000000000'], action: 'trash' })).status).toBe(403);
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/content/listings')).status).toBe(200);
    const editor = await staffAgent('edit@wisal.ma', 'editor');
    expect((await editor.get('/api/admin/content/courses')).status).toBe(200);
    // Corbeille : le modérateur supprime et restaure, mais ne vide pas
    const owner = await userId('dr.amal@example.ma');
    const c = await mod.post('/api/admin/content/listings', { rubric: 'immo', ownerId: owner, data: immo() });
    expect(c.status).toBe(201);
    await send(mod, 'delete', `/api/admin/content/listings/${c.body.id}`, { reason: 'Doublon' }).expect(200);
    const [t] = await db.select().from(contentTrash);
    expect((await send(mod, 'delete', `/api/admin/content/trash/${t!.id}`)).status).toBe(403);
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    expect((await send(admin, 'delete', `/api/admin/content/trash/${t!.id}`)).status).toBe(200);
    expect(await db.select().from(listings).where(eq(listings.id, c.body.id))).toHaveLength(0);
  });

  it('Immobilier : création au nom d’un praticien, modification, photo, publication, retrait, correction, corbeille, restauration, historique', async () => {
    const practitioner = await registeredAgent();
    const ownerId = await userId('dr.amal@example.ma');
    const mod = await staffAgent('mod@wisal.ma', 'moderator');

    // Règles métier : position confirmée, type de compte
    expect((await mod.post('/api/admin/content/listings', { rubric: 'immo', ownerId, data: immo({ lat: 33.58, lng: -7.63 }) })).body.code).toBe('LOCATION_NOT_CONFIRMED');
    await registeredAgent({ email: 'cand@example.ma', accountType: 'candidate', organizationName: undefined });
    expect((await mod.post('/api/admin/content/listings', { rubric: 'immo', ownerId: await userId('cand@example.ma'), data: immo() })).body.code).toBe('OWNER_TYPE');
    expect((await mod.post('/api/admin/content/listings', { rubric: 'immo', ownerId, data: { ...immo(), hack: 1 } })).status).toBe(400);

    const created = await mod.post('/api/admin/content/listings', { rubric: 'immo', ownerId, data: immo({ lat: 33.58712, lng: -7.63241, locationConfirmed: true }) });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    // L'annonceur retrouve l'annonce dans son espace
    const mine = await practitioner.get('/api/immo/my-listings');
    expect(mine.body.items.map((l: { id: string }) => l.id)).toContain(id);
    const { organizationId } = (await db.select({ organizationId: listings.organizationId }).from(listings).where(eq(listings.id, id)))[0]!;
    expect(organizationId).toBe((await db.select().from(memberships).where(eq(memberships.userId, ownerId)))[0]!.organizationId);

    // Publication sans photo refusée, puis photo, puis publication
    expect((await mod.post(`/api/admin/content/listings/${id}/status`, { action: 'publish' })).body.code).toBe('PHOTO_REQUIRED');
    await mod.a.post(`/api/admin/content/listings/${id}/photos`).set('X-CSRF-Token', mod.csrf).attach('photos', await jpeg(), 'p.jpg').expect(201);
    expect((await mod.post(`/api/admin/content/listings/${id}/status`, { action: 'publish' })).body.status).toBe('published');
    const slug = (await db.select().from(listings).where(eq(listings.id, id)))[0]!.slug;
    expect((await agent().then((a) => a.get(`/api/immo/listings/${slug}`))).status).toBe(200);

    // Modification par l'équipe : reste en ligne, journal avant/après
    const upd = await send(mod, 'patch', `/api/admin/content/listings/${id}`, { data: { price: 16500, title: 'Plateau médical rénové de 120 m² à Maârif', details: { parking: true } } });
    expect(upd.body.status).toBe('published');
    const [row] = await db.select().from(listings).where(eq(listings.id, id));
    expect(row!.price).toBe(16500);
    expect((row!.details as { elevator: boolean; parking: boolean }).elevator).toBe(true);
    expect((row!.details as { parking: boolean }).parking).toBe(true);
    expect((await send(mod, 'patch', `/api/admin/content/listings/${id}`, { data: { lat: 33.6, lng: -7.6 } })).body.code).toBe('LOCATION_NOT_CONFIRMED');
    expect((await send(mod, 'patch', `/api/admin/content/listings/${id}`, { data: { surfaceM2: 2 } })).status).toBe(400);
    const hist = await mod.get(`/api/admin/content/history?targetType=listing&targetId=${id}`);
    const updated = hist.body.items.find((h: { action: string }) => h.action === 'listing.updated_by_staff');
    expect(updated.meta.before.price).toBe(18000);
    expect(updated.meta.after.price).toBe(16500);
    expect(updated.actorName).toBeTruthy();

    // Retrait puis demande de correction (motif obligatoire, notifié)
    expect((await mod.post(`/api/admin/content/listings/${id}/status`, { action: 'unpublish' })).body.status).toBe('draft');
    expect((await mod.post(`/api/admin/content/listings/${id}/status`, { action: 'request_changes' })).status).toBe(400);
    expect((await mod.post(`/api/admin/content/listings/${id}/status`, { action: 'request_changes', reason: 'Ajoutez la surface utile exacte.' })).body.status).toBe('rejected');
    const notes = await db.select().from(notifications).where(eq(notifications.userId, ownerId));
    expect(notes.map((n) => n.body)).toContain('Ajoutez la surface utile exacte.');

    // Corbeille : hors des listes, restauration à l'identique
    await mod.post(`/api/admin/content/listings/${id}/status`, { action: 'publish' }).expect(200);
    await send(mod, 'delete', `/api/admin/content/listings/${id}`, { reason: 'Demande de l’annonceur' }).expect(200);
    expect((await agent().then((a) => a.get(`/api/immo/listings/${slug}`))).status).toBe(404);
    expect((await mod.get('/api/admin/content/listings?rubric=immo')).body.total).toBe(0);
    expect((await mod.get('/api/admin/content/listings?rubric=immo&trash=only')).body.total).toBe(1);
    expect((await send(mod, 'delete', `/api/admin/content/listings/${id}`)).body.code).toBe('ALREADY_IN_TRASH');
    expect((await mod.post(`/api/admin/content/listings/${id}/status`, { action: 'publish' })).body.code).toBe('IN_TRASH');
    const trash = await mod.get('/api/admin/content/trash');
    expect(trash.body.items[0]).toMatchObject({ targetId: id, rubric: 'immo', previousStatus: 'published', reason: 'Demande de l’annonceur' });
    await mod.post(`/api/admin/content/trash/${trash.body.items[0].id}/restore`).expect(200);
    expect((await db.select().from(listings).where(eq(listings.id, id)))[0]!.status).toBe('published');
    expect((await agent().then((a) => a.get(`/api/immo/listings/${slug}`))).status).toBe(200);
    const actions = (await mod.get(`/api/admin/content/history?targetType=listing&targetId=${id}`)).body.items.map((h: { action: string }) => h.action);
    expect(actions).toEqual(expect.arrayContaining(['listing.created_by_staff', 'listing.publish_by_staff', 'listing.trashed', 'listing.restored', 'listing.photos_added_by_staff']));
  });

  it('Emploi / Campus : stage créé au nom d’un cabinet et publié sans photo ; filtre « stages » ; candidat refusé comme recruteur', async () => {
    await registeredAgent();
    const ownerId = await userId('dr.amal@example.ma');
    const editor = await staffAgent('mod-emploi@wisal.ma', 'moderator'); // annonces des membres : modération (tech-01)
    const c = await editor.post('/api/admin/content/listings', { rubric: 'career', ownerId, data: internship() });
    expect(c.status).toBe(201);
    expect((await editor.post(`/api/admin/content/listings/${c.body.id}/status`, { action: 'publish' })).body.status).toBe('published');
    const stages = await editor.get('/api/admin/content/listings?rubric=career&experienceLevel=student');
    expect(stages.body.items).toHaveLength(1);
    expect(stages.body.items[0]).toMatchObject({ ownerEmail: 'dr.amal@example.ma', transaction: 'internship' });
    expect((await editor.get('/api/admin/content/listings?rubric=career&experienceLevel=junior')).body.total).toBe(0);
    await registeredAgent({ email: 'cand@example.ma', accountType: 'candidate', organizationName: undefined });
    expect((await editor.post('/api/admin/content/listings', { rubric: 'career', ownerId: await userId('cand@example.ma'), data: internship() })).body.code).toBe('OWNER_TYPE');
    // Règle croisée de la rubrique conservée (dates)
    expect((await editor.post('/api/admin/content/listings', { rubric: 'career', ownerId, data: internship({ details: { experienceLevel: 'student', schedule: 'full_time', startDate: '2027-03-01', endDate: '2027-01-01' } }) })).status).toBe(400);
  });

  it('Cession : un praticien publie une cession, un repreneur une recherche', async () => {
    await registeredAgent();
    await registeredAgent({ email: 'rep@example.ma', accountType: 'buyer', organizationName: undefined });
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    const sale = { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder à Rabat Agdal', description: 'Cabinet ouvert depuis 15 ans, deux fauteuils, patientèle fidèle, accompagnement de six mois par le cédant.', city: 'Rabat', price: 900000 };
    expect((await mod.post('/api/admin/content/listings', { rubric: 'transfer', ownerId: await userId('rep@example.ma'), data: sale })).body.code).toBe('INVALID_TRANSACTION');
    const ok = await mod.post('/api/admin/content/listings', { rubric: 'transfer', ownerId: await userId('dr.amal@example.ma'), data: sale });
    expect(ok.status).toBe(201);
    expect((await db.select().from(listings).where(eq(listings.id, ok.body.id)))[0]!.priceUnit).toBe('total');
  });

  it('actions groupées, export CSV protégé contre les formules, purge automatique après 30 jours (sauf paiement)', async () => {
    await registeredAgent();
    const ownerId = await userId('dr.amal@example.ma');
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await mod.post('/api/admin/content/listings', { rubric: 'career', ownerId, data: internship({ title: i === 0 ? '=HYPERLINK("http://x") stage' : `Stage assistante dentaire n°${i}` }) })).body.id);
    const bulk = await mod.post('/api/admin/content/listings/bulk', { ids, action: 'publish' });
    expect(bulk.body).toMatchObject({ done: 3, failed: 0 });
    const csv = await mod.get('/api/admin/content/listings/export.csv?rubric=career');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain(`'=HYPERLINK`);
    expect(csv.text.split('\r\n').filter(Boolean)).toHaveLength(4);
    const trashed = await mod.post('/api/admin/content/listings/bulk', { ids, action: 'trash' });
    expect(trashed.body.done).toBe(3);
    // Une annonce liée à un paiement reste en corbeille ; les autres sont purgées à échéance
    await db.insert(promotionOrders).values({ listingId: ids[0]!, userId: ownerId, offerKey: 'week', label: '7 jours', days: 7, priority: 5, priceCents: 9900, status: 'paid' });
    await db.update(contentTrash).set({ purgeAfter: new Date(Date.now() - 1000) });
    const r = await purgeExpiredTrash(db);
    expect(r).toEqual({ purged: 2, kept: 1 });
    expect(await db.select().from(listings).where(eq(listings.id, ids[0]!))).toHaveLength(1);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'listing.purged')))).length).toBe(2);
  });

  it('Formation : création au nom d’un organisme, session, publication, retrait, corbeille, restauration', async () => {
    await registeredAgent({ email: 'of@example.ma', accountType: 'training_org', organizationName: 'Institut Atlas' });
    await registeredAgent({ email: 'dr@example.ma' });
    const orgId = (await db.select().from(memberships).where(eq(memberships.userId, await userId('of@example.ma'))))[0]!.organizationId;
    const cabinetId = (await db.select().from(memberships).where(eq(memberships.userId, await userId('dr@example.ma'))))[0]!.organizationId;
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    expect((await mod.get('/api/admin/content/organizations?type=training_org')).body.items.map((o: { id: string }) => o.id)).toEqual([orgId]);
    expect((await mod.post('/api/admin/content/courses', course({ organizationId: cabinetId }))).body.code).toBe('NOT_TRAINING_ORG');
    const c = await mod.post('/api/admin/content/courses', course({ organizationId: orgId }));
    expect(c.status).toBe(201);
    expect((await mod.post(`/api/admin/content/courses/${c.body.id}/status`, { action: 'publish' })).body.code).toBe('NO_SESSION');
    const start = new Date(Date.now() + 20 * 24 * 3600_000);
    const s = await mod.post(`/api/admin/content/courses/${c.body.id}/sessions`, { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 8 * 3600_000).toISOString(), city: 'Casablanca', price: 2500, capacity: 12 });
    expect(s.status).toBe(201);
    await send(mod, 'patch', `/api/admin/content/sessions/${s.body.id}`, { capacity: 15 }).expect(200);
    expect((await mod.post(`/api/admin/content/courses/${c.body.id}/status`, { action: 'publish' })).body.status).toBe('published');
    const pub = await agent().then((a) => a.get(`/api/academy/courses/${c.body.slug}`));
    expect(pub.status).toBe(200);
    const upd = await send(mod, 'patch', `/api/admin/content/courses/${c.body.id}`, { durationHours: 16, trainers: 'Dr Exemple' });
    expect(upd.body).toMatchObject({ durationHours: 16, status: 'published' });
    expect((await mod.post(`/api/admin/content/courses/${c.body.id}/status`, { action: 'unpublish' })).body.status).toBe('draft');
    await send(mod, 'delete', `/api/admin/content/courses/${c.body.id}`).expect(200);
    expect((await mod.get('/api/admin/content/courses')).body.total).toBe(0);
    expect((await mod.get('/api/admin/content/courses?trash=only')).body.total).toBe(1);
    await mod.post(`/api/admin/content/courses/${c.body.id}/restore`).expect(200);
    const detail = await mod.get(`/api/admin/content/courses/${c.body.id}`);
    expect(detail.body).toMatchObject({ status: 'draft', organizationName: 'Institut Atlas', trash: null });
    expect(detail.body.sessions).toHaveLength(1);
    const csv = await mod.get('/api/admin/content/courses/export.csv');
    expect(csv.text).toContain('Institut Atlas');
  });

  it('Pages CMS : article à la corbeille et restauré ; page légale non supprimable', async () => {
    const editor = await staffAgent('edit@wisal.ma', 'editor');
    const p = await editor.post('/api/admin/cms/pages', { type: 'article', slug: 'ouvrir-son-cabinet', title: 'Ouvrir son cabinet dentaire au Maroc', blocks: [{ type: 'hero', title: 'Ouvrir son cabinet' }] });
    expect(p.status).toBe(201);
    await editor.post(`/api/admin/cms/pages/${p.body.id}/publication`, { action: 'publish' }).expect(200);
    await send(editor, 'delete', `/api/admin/content/pages/${p.body.id}`).expect(200);
    const t = await editor.get('/api/admin/content/trash?type=cms_page');
    expect(t.body.items[0]).toMatchObject({ rubric: 'article', previousStatus: 'published' });
    expect((await editor.post(`/api/admin/content/pages/${p.body.id}/restore`)).body.status).toBe('published');
    const legal = await editor.post('/api/admin/cms/pages', { type: 'legal', slug: 'mentions-test', title: 'Mentions légales de test', blocks: [{ type: 'hero', title: 'Mentions' }] });
    if (legal.status === 201) expect((await send(editor, 'delete', `/api/admin/content/pages/${legal.body.id}`)).body.code).toBe('LEGAL_PAGE');
  });

  it('recherche de comptes : clients seulement, avec leurs structures', async () => {
    await registeredAgent();
    const mod = await staffAgent('mod@wisal.ma', 'moderator');
    const r = await mod.get('/api/admin/content/owners?q=amal');
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0]).toMatchObject({ email: 'dr.amal@example.ma', name: 'Amal Bennani' });
    expect(r.body.items[0].organizations[0]).toMatchObject({ name: 'Cabinet Dentaire Amal', role: 'owner' });
    expect((await mod.get('/api/admin/content/owners?q=mod@wisal')).body.items).toHaveLength(0);
  });
  it('tags : spécialités d’une offre et thème d’une formation dérivés en tags, tags choisis par slug, tag inconnu refusé', async () => {
    await seedVocabulary();
    await registeredAgent();
    const ownerId = await userId('dr.amal@example.ma');
    const editor = await staffAgent('mod-emploi@wisal.ma', 'moderator');
    const job = await editor.post('/api/admin/content/listings', { rubric: 'career', ownerId, data: internship({ details: { experienceLevel: 'student', schedule: 'full_time', specialties: ['orthodontics'] } }) });
    expect(job.status).toBe(201);
    const d = await editor.get(`/api/admin/content/listings/${job.body.id}`);
    expect(d.body.tags.map((t: { label: string }) => t.label)).toContain('Orthodontie');
    expect((await editor.post('/api/admin/content/listings', { rubric: 'career', ownerId, data: internship({ tags: ['tag-qui-n-existe-pas'] }) })).status).toBe(400);
    await send(editor, 'patch', `/api/admin/content/listings/${job.body.id}`, { data: { details: { specialties: ['implantology'] } } }).expect(200);
    const d2 = await editor.get(`/api/admin/content/listings/${job.body.id}`);
    expect(d2.body.tags.map((t: { label: string }) => t.label)).toEqual(expect.arrayContaining(['Implantologie']));
    expect(d2.body.tags.map((t: { label: string }) => t.label)).not.toContain('Orthodontie');
    const c = await editor.post('/api/admin/content/courses', course({ organizationId: null, theme: 'orthodontie', tags: ['implantologie'] }));
    expect(c.status).toBe(201);
    const cd = await editor.get(`/api/admin/content/courses/${c.body.id}`);
    expect(cd.body.tags.map((t: { label: string }) => t.label)).toEqual(expect.arrayContaining(['Orthodontie', 'Implantologie']));
  });
});
