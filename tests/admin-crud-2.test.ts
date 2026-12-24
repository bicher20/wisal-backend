import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import {
  academyCourses,
  academyRegistrations,
  auditLogs,
  campusEvents,
  contentTrash,
  equipCategories,
  jobApplications,
  listings,
  memberships,
  organizations,
  productPhotos,
  products,
  proProfiles,
  supplyProducts,
  users,
} from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
import { sanitizeMeta } from '../src/modules/admin-content/admin-ops.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, joinOrg, lastOtpFor, login, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table content_trash, academy_registrations, academy_sessions, academy_courses, job_applications, supply_products restart identity cascade`);
});
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

const jpeg = () => sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 180, g: 190, b: 200 } } }).jpeg().toBuffer();
type Ag = Awaited<ReturnType<typeof staffAgent>> | Awaited<ReturnType<typeof registeredAgent>> | Awaited<ReturnType<typeof agent>>;
const send = (ag: Ag, method: 'patch' | 'delete' | 'put', url: string, body: object = {}) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body);
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const proData = (over: Record<string, unknown> = {}) => ({
  rubrics: ['design'],
  headline: 'Conception de cabinets dentaires clés en main',
  description: 'Plans, ergonomie des postes, circuits de stérilisation et suivi de chantier pour cabinets dentaires.',
  services: ['space_planning'],
  cities: ['Casablanca'],
  priceMinMad: 1200,
  priceMaxMad: 3000,
  priceUnit: 'per_m2',
  ...over,
});

describe('ADMIN-CRUD-2 : droits de chaque nouvelle route', () => {
  it('anonyme 401, client 403, rôle insuffisant 403', async () => {
    const anon = await agent();
    const customer = await registeredAgent();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const editor = await staffAgent('omar@wisal.ma', 'editor');
    const notif = await staffAgent('leila@wisal.ma', 'notifications_manager');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const z = '00000000-0000-4000-8000-000000000000';

    // Fiches pros des membres : modération seulement (tech-01 du 19/12 : plus la rédaction)
    for (const url of ['/api/admin/content/pros', '/api/admin/content/pros/export.csv', `/api/admin/content/pros/${z}`]) {
      expect((await anon.get(url)).status).toBe(401);
      expect((await customer.get(url)).status).toBe(403);
      expect((await sales.get(url)).status).toBe(403);
    }
    expect((await sales.post('/api/admin/content/pros', { ownerId: z, organizationName: 'X', data: proData() })).status).toBe(403);
    expect((await editor.get('/api/admin/content/pros')).status).toBe(403);
    expect((await mod.get('/api/admin/content/pros')).status).toBe(200);

    // Comptes et structures : modération seulement ; effacement : super admin
    for (const url of ['/api/admin/accounts/users', '/api/admin/accounts/organizations', '/api/admin/accounts/users/export.csv', `/api/admin/accounts/users/${z}`]) {
      expect((await anon.get(url)).status).toBe(401);
      expect((await customer.get(url)).status).toBe(403);
      expect((await sales.get(url)).status).toBe(403);
      expect((await editor.get(url)).status).toBe(403);
      expect((await notif.get(url)).status).toBe(403);
    }
    expect((await customer.post('/api/admin/accounts/users', { email: 'x@example.ma', firstName: 'X', lastName: 'Y', phone: '0612345678', accountType: 'candidate' })).status).toBe(403);
    expect((await mod.get('/api/admin/accounts/users')).status).toBe(200);
    const target = await userId('dr.amal@example.ma');
    expect((await mod.post(`/api/admin/accounts/users/${target}/erase`, { confirmEmail: 'dr.amal@example.ma', reason: 'Demande du client' })).status).toBe(403);

    // Journal : modération seulement
    expect((await anon.get('/api/admin/journal')).status).toBe(401);
    for (const ag of [customer, sales, editor, notif]) expect((await ag.get('/api/admin/journal')).status).toBe(403);
    expect((await mod.get('/api/admin/journal')).status).toBe(200);

    // Exports et actions groupées : relation du domaine
    expect((await anon.get('/api/admin/ops/leads/export.csv')).status).toBe(401);
    expect((await customer.get('/api/admin/ops/leads/export.csv')).status).toBe(403);
    for (const url of ['/api/admin/ops/leads/export.csv', '/api/admin/ops/supply-orders/export.csv', '/api/admin/ops/payments/export.csv']) {
      expect((await mod.get(url)).status).toBe(403);
      expect((await editor.get(url)).status).toBe(403);
      expect((await sales.get(url)).status).toBe(200);
    }
    expect((await mod.post('/api/admin/ops/leads/bulk', { ids: [z], action: 'assign', assigneeId: null })).status).toBe(403);
    expect((await mod.post('/api/admin/ops/supply-orders/bulk', { codes: ['WSL-0001'], status: 'confirmed' })).status).toBe(403);
    for (const url of ['/api/admin/ops/academy-registrations', '/api/admin/ops/academy-registrations/export.csv']) {
      expect((await sales.get(url)).status).toBe(403);
      expect((await mod.get(url)).status).toBe(200);
    }
    expect((await sales.post('/api/admin/ops/academy-registrations/bulk', { ids: [z], status: 'attended' })).status).toBe(403);
    for (const url of ['/api/admin/ops/job-applications', '/api/admin/ops/job-applications/export.csv']) {
      expect((await editor.get(url)).status).toBe(403);
      expect((await customer.get(url)).status).toBe(403);
      expect((await mod.get(url)).status).toBe(200);
    }

    // Catalogues et Campus : relation du domaine (catalogue = rédaction ou commercial ; Campus = rédaction)
    expect((await send(mod, 'delete', `/api/admin/equip/products/${z}`)).status).toBe(403);
    expect((await send(customer, 'delete', `/api/admin/supply/products/${z}`)).status).toBe(403);
    expect((await send(sales, 'delete', `/api/admin/campus/events/${z}`)).status).toBe(403);
    expect((await mod.post('/api/admin/equip/resales', {})).status).toBe(403);
  });

  it('validation stricte : champ inconnu refusé (Zod strict)', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect((await mod.post('/api/admin/accounts/users', { email: 'x@example.ma', firstName: 'X', lastName: 'Y', phone: '0612345678', accountType: 'candidate', role: 'admin' })).status).toBe(400);
    expect((await mod.post('/api/admin/accounts/users', { email: 'x@example.ma', firstName: 'X', lastName: 'Y', phone: '0612345678', accountType: 'candidate', password: 'Choisi2026' })).status).toBe(400);
    expect((await mod.post('/api/admin/content/pros', { organizationName: 'X', data: proData(), status: 'published' })).status).toBe(400);
    expect((await mod.post('/api/admin/content/pros/bulk', { ids: [], action: 'publish' })).status).toBe(400);
  });
});

describe('Aménagement / Travaux : fiches gérées par l’équipe', () => {
  it('création au nom d’un compte (structure créée), modification sans remodération, portfolio, publication visible, retrait, corbeille, restauration, purge, historique, export', async () => {
    const pro = await registeredAgent({ email: 'archi@example.ma', accountType: 'advertiser', organizationName: 'Pub Atlas' });
    const ownerId = await userId('archi@example.ma');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');

    expect((await mod.post('/api/admin/content/pros', { data: proData() })).body.code).toBe('ORGANIZATION_REQUIRED');
    const trade = Object.keys((await (await agent()).get('/api/pros/meta')).body.buildTrades)[0]!;
    expect((await mod.post('/api/admin/content/pros', { ownerId, organizationName: 'Atelier Concept', data: proData({ services: [trade] }) })).body.code).toBe('INVALID_SERVICES');
    const created = await mod.post('/api/admin/content/pros', { ownerId, organizationName: 'Atelier Concept Dentaire', data: proData() });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const [org] = await db.select().from(organizations).where(eq(organizations.id, created.body.organizationId));
    expect(org!.type).toBe('design_firm');
    expect((await db.select().from(memberships).where(eq(memberships.organizationId, org!.id)))[0]!.userId).toBe(ownerId);
    // Le professionnel retrouve sa fiche dans son espace
    expect((await pro.get('/api/pros/me/profiles')).body.items.map((p: { id: string }) => p.id)).toContain(id);
    // Une seule fiche par structure
    expect((await mod.post('/api/admin/content/pros', { organizationId: org!.id, data: proData() })).body.code).toBe('PROFILE_EXISTS');

    // Portfolio : ajout, ordre, suppression
    const up = await mod.a.post(`/api/admin/content/pros/${id}/photos`).set('X-CSRF-Token', mod.csrf).attach('photos', await jpeg(), 'a.jpg').attach('photos', await jpeg(), 'b.jpg').field('captions', 'Salle de soins').field('captions', 'Accueil');
    expect(up.status).toBe(201);
    const [a, b] = up.body.items as { id: string }[];
    await mod.post(`/api/admin/content/pros/${id}/photos/order`, { ids: [b!.id, a!.id] }).expect(204);
    expect((await mod.post(`/api/admin/content/pros/${id}/photos/order`, { ids: [b!.id] })).body.code).toBe('INVALID_ORDER');
    await send(mod, 'delete', `/api/admin/content/pros/${id}/photos/${a!.id}`).expect(204);
    const detail = await mod.get(`/api/admin/content/pros/${id}`);
    expect(detail.body.photoItems).toHaveLength(1);
    expect(detail.body.photoItems[0].caption).toBe('Accueil');
    expect(detail.body.members[0].email).toBe('archi@example.ma');

    // Publication : visible sur l'annuaire public
    expect((await mod.post(`/api/admin/content/pros/${id}/status`, { action: 'publish' })).body.status).toBe('published');
    expect((await (await agent()).get(`/api/pros/${created.body.slug}`)).status).toBe(200);
    // Modification par l'équipe : reste publiée (pas de remodération), journal avant/après
    const upd = await send(mod, 'patch', `/api/admin/content/pros/${id}`, { data: { headline: 'Conception de cabinets dentaires ergonomiques', priceMaxMad: 3500 } });
    expect(upd.body.status).toBe('published');
    expect((await send(mod, 'patch', `/api/admin/content/pros/${id}`, { data: { priceMinMad: 9000 } })).body.code).toBe('INVALID_PRICE');
    expect((await send(mod, 'patch', `/api/admin/content/pros/${id}`, { data: { status: 'published' } })).status).toBe(400);
    const hist = await mod.get(`/api/admin/content/history?targetType=pro_profile&targetId=${id}`);
    const u = hist.body.items.find((h: { action: string }) => h.action === 'pro_profile.updated_by_staff');
    expect(u.meta.before.headline).toBe('Conception de cabinets dentaires clés en main');
    expect(u.meta.after.priceMaxMad).toBe(3500);
    // Correction demandée (motif obligatoire), notification au professionnel
    expect((await mod.post(`/api/admin/content/pros/${id}/status`, { action: 'request_changes' })).status).toBe(400);
    expect((await mod.post(`/api/admin/content/pros/${id}/status`, { action: 'request_changes', reason: 'Ajoutez vos références' })).body.status).toBe('rejected');
    expect((await pro.get('/api/notifications')).body.items.some((n: { title: string }) => n.title === 'Votre fiche doit être modifiée')).toBe(true);
    await mod.post(`/api/admin/content/pros/${id}/status`, { action: 'publish' }).expect(200);

    // Export CSV (filtres appliqués)
    const csv = await mod.get('/api/admin/content/pros/export.csv?rubric=design');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Atelier Concept Dentaire');
    expect((await mod.get('/api/admin/content/pros/export.csv?rubric=build')).text).not.toContain('Atelier Concept Dentaire');

    // Corbeille : retirée de l'annuaire, le pro ne peut pas la renvoyer, restauration à l'identique
    await send(mod, 'delete', `/api/admin/content/pros/${id}`, { reason: 'Doublon' }).expect(200);
    expect((await (await agent()).get(`/api/pros/${created.body.slug}`)).status).toBe(404);
    expect((await mod.get('/api/admin/content/pros')).body.items.map((p: { id: string }) => p.id)).not.toContain(id);
    expect((await mod.get('/api/admin/content/pros?trash=only')).body.items.map((p: { id: string }) => p.id)).toContain(id);
    expect((await mod.post(`/api/admin/content/pros/${id}/status`, { action: 'publish' })).body.code).toBe('IN_TRASH');
    const trash = await mod.get('/api/admin/content/trash?type=pro_profile');
    expect(trash.body.items[0].title).toBe('Atelier Concept Dentaire');
    await mod.post(`/api/admin/content/trash/${trash.body.items[0].id}/restore`).expect(200);
    expect((await db.select().from(proProfiles).where(eq(proProfiles.id, id)))[0]!.status).toBe('published');

    // Actions groupées puis suppression définitive (super admin) : photos et fiche effacées, structure conservée
    const bulk = await mod.post('/api/admin/content/pros/bulk', { ids: [id, '00000000-0000-4000-8000-000000000000'], action: 'trash' });
    expect(bulk.body).toMatchObject({ done: 1, failed: 1 });
    const [t] = await db.select().from(contentTrash).where(eq(contentTrash.targetId, id));
    expect((await send(mod, 'delete', `/api/admin/content/trash/${t!.id}`)).status).toBe(403);
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await send(admin, 'delete', `/api/admin/content/trash/${t!.id}`).expect(200);
    expect(await db.select().from(proProfiles).where(eq(proProfiles.id, id))).toHaveLength(0);
    expect(await db.select().from(organizations).where(eq(organizations.id, org!.id))).toHaveLength(1);
  });

  it('création sur une structure existante (Travaux) ; une structure non professionnelle est refusée', async () => {
    await registeredAgent();
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const cabinet = (await db.select().from(organizations))[0]!;
    expect((await mod.post('/api/admin/content/pros', { organizationId: cabinet.id, data: proData() })).body.code).toBe('ORG_TYPE');
    const [org] = await db.insert(organizations).values({ type: 'contractor', name: 'Batiplus Médical', city: 'Rabat' }).returning();
    const trade = Object.keys((await (await agent()).get('/api/pros/meta')).body.buildTrades)[0]!;
    const r = await mod.post('/api/admin/content/pros', { organizationId: org!.id, data: proData({ rubrics: ['build'], services: [trade] }) });
    expect(r.status).toBe(201);
    expect(r.body.organizationId).toBe(org!.id);
  });
});

describe('Comptes clients et structures', () => {
  it('création au nom d’un client avec invitation (mot de passe choisi par le client), modification, désactivation, réactivation, historique', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect((await mod.post('/api/admin/accounts/users', { email: 'dr.hind@example.ma', firstName: 'Hind', lastName: 'Alaoui', phone: '0612345679', accountType: 'practitioner' })).body.code).toBe('ORGANIZATION_REQUIRED');
    const created = await mod.post('/api/admin/accounts/users', { email: 'dr.hind@example.ma', firstName: 'Hind', lastName: 'Alaoui', phone: '0612345679', accountType: 'practitioner', organizationName: 'Cabinet Hind', city: 'Rabat' });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect((await mod.post('/api/admin/accounts/users', { email: 'DR.HIND@example.ma', firstName: 'H', lastName: 'A', phone: '0612345679', accountType: 'candidate' })).body.code).toBe('EMAIL_TAKEN');
    // Invitation reçue : le client choisit son mot de passe avec le code, puis se connecte
    const mail = devOutbox.find((m) => m.to === 'dr.hind@example.ma');
    expect(mail?.tag).toBe('account_invite');
    expect(mail?.html).toContain('/mot-de-passe-oublie?email=');
    const client = await agent();
    await client.post('/api/auth/reset-password', { email: 'dr.hind@example.ma', code: lastOtpFor('dr.hind@example.ma'), password: 'NouveauMotDePasse2026' }).expect(200);
    expect((await login(client, 'dr.hind@example.ma', 'NouveauMotDePasse2026')).status).toBe(200);
    // Structure créée, propriétaire = le client
    const detail = await mod.get(`/api/admin/accounts/users/${id}`);
    expect(detail.body.organizationItems[0]).toMatchObject({ name: 'Cabinet Hind', type: 'cabinet', role: 'owner' });
    expect(detail.body.passwordHash).toBeUndefined();

    // Modification des coordonnées (journal avant/après) ; adresse déjà prise refusée
    await registeredAgent();
    expect((await send(mod, 'patch', `/api/admin/accounts/users/${id}`, { email: 'dr.amal@example.ma' })).body.code).toBe('EMAIL_TAKEN');
    await send(mod, 'patch', `/api/admin/accounts/users/${id}`, { phone: '0698765432', lastName: 'Alaoui Idrissi' }).expect(200);
    const [row] = await db.select().from(users).where(eq(users.id, id));
    expect(row!.phone).toBe('+212698765432');
    const hist = await mod.get(`/api/admin/accounts/users/${id}/history`);
    const upd = hist.body.items.find((h: { action: string }) => h.action === 'user.updated_by_staff');
    expect(upd.meta.after).toMatchObject({ lastName: 'Alaoui Idrissi', phone: '+212698765432' });

    // Désactivation : sessions fermées, connexion refusée ; réactivation
    await mod.post(`/api/admin/accounts/users/${id}/status`, { status: 'disabled', reason: 'Demande du client' }).expect(204);
    expect((await client.get('/api/auth/me')).status).toBe(401);
    expect((await login(await agent(), 'dr.hind@example.ma', 'NouveauMotDePasse2026')).status).not.toBe(200);
    await mod.post(`/api/admin/accounts/users/${id}/status`, { status: 'active' }).expect(204);
    expect((await login(await agent(), 'dr.hind@example.ma', 'NouveauMotDePasse2026')).status).toBe(200);

    // Invitation renvoyée
    devOutbox.length = 0;
    await mod.post(`/api/admin/accounts/users/${id}/invite`, {}).expect(204);
    expect(devOutbox.some((m) => m.to === 'dr.hind@example.ma')).toBe(true);

    // Les comptes de l'équipe ne sont pas gérés ici
    expect((await mod.get(`/api/admin/accounts/users/${mod.id}`)).status).toBe(404);
    expect((await mod.get('/api/admin/accounts/users')).body.items.map((u: { id: string }) => u.id)).not.toContain(mod.id);
    // Export CSV des lignes cochées
    const csv = await mod.get(`/api/admin/accounts/users/export.csv?ids=${id}`);
    expect(csv.text).toContain('dr.hind@example.ma');
    expect(csv.text).not.toContain('dr.amal@example.ma');
  });

  it('droit à l’effacement (loi 09-08) par le super admin : confirmation par l’adresse, anonymisation, annonces retirées', async () => {
    const dr = await registeredAgent();
    const id = await userId('dr.amal@example.ma');
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    expect((await admin.post(`/api/admin/accounts/users/${id}/erase`, { confirmEmail: 'autre@example.ma', reason: 'Demande écrite du client' })).body.code).toBe('CONFIRMATION_MISMATCH');
    expect((await admin.post(`/api/admin/accounts/users/${id}/erase`, { confirmEmail: 'dr.amal@example.ma' })).status).toBe(400);
    await admin.post(`/api/admin/accounts/users/${id}/erase`, { confirmEmail: 'dr.amal@example.ma', reason: 'Demande écrite du client' }).expect(200);
    const [u] = await db.select().from(users).where(eq(users.id, id));
    expect(u!.email).toBe(`supprime-${id}@wisal.invalid`);
    expect(u!.status).toBe('disabled');
    expect((await dr.get('/api/auth/me')).status).toBe(401);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'account.deleted'));
    expect(log!.actorId).toBe(admin.id);
    expect((log!.meta as { byStaff: boolean }).byStaff).toBe(true);
    // Anonymisé : exclu de la liste par défaut, plus modifiable
    expect((await admin.get('/api/admin/accounts/users')).body.items.map((x: { id: string }) => x.id)).not.toContain(id);
    expect((await send(admin, 'patch', `/api/admin/accounts/users/${id}`, { firstName: 'Amal' })).body.code).toBe('ERASED');
  });

  it('structures : création pour un client, modification, membres et transfert de propriété (droits OpenFGA suivis)', async () => {
    await registeredAgent();
    await registeredAgent({ email: 'assist@example.ma', accountType: 'candidate', organizationName: undefined });
    const amal = await userId('dr.amal@example.ma');
    const assist = await userId('assist@example.ma');
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const c = await mod.post('/api/admin/accounts/organizations', { ownerId: amal, type: 'cabinet', name: 'Cabinet Amal Annexe', city: 'Casablanca' });
    expect(c.status).toBe(201);
    const orgId = c.body.id as string;
    await send(mod, 'patch', `/api/admin/accounts/organizations/${orgId}`, { name: 'Cabinet Amal Maârif', city: null }).expect(200);
    // Nouveau membre : invité (invitations.test.ts), puis géré par l'équipe
    await send(mod, 'put', `/api/admin/accounts/organizations/${orgId}/members`, { userId: assist, role: 'member' }).expect(202);
    await joinOrg(orgId, 'assist@example.ma', 'member');
    expect((await send(mod, 'put', `/api/admin/accounts/organizations/${orgId}/members`, { userId: amal, role: 'member' })).body.code).toBe('OWNER_REQUIRED');
    await send(mod, 'put', `/api/admin/accounts/organizations/${orgId}/members`, { userId: assist, role: 'owner' }).expect(204);
    const detail = await mod.get(`/api/admin/accounts/organizations/${orgId}`);
    const roles = Object.fromEntries(detail.body.memberItems.map((m: { email: string; role: string }) => [m.email, m.role]));
    expect(roles).toEqual({ 'dr.amal@example.ma': 'admin', 'assist@example.ma': 'owner' });
    expect(detail.body.name).toBe('Cabinet Amal Maârif');
    expect((await send(mod, 'delete', `/api/admin/accounts/organizations/${orgId}/members/${assist}`)).body.code).toBe('OWNER_REMOVAL');
    await send(mod, 'delete', `/api/admin/accounts/organizations/${orgId}/members/${amal}`).expect(204);
    await flushOutbox();
    const hist = await mod.get(`/api/admin/content/history?targetType=organization&targetId=${orgId}`);
    expect(hist.body.items.map((h: { action: string }) => h.action)).toEqual(expect.arrayContaining(['organization.created_by_staff', 'organization.updated_by_staff', 'organization.member_set_by_staff', 'organization.member_removed_by_staff']));
    const csv = await mod.get('/api/admin/accounts/organizations/export.csv?q=Maârif');
    expect(csv.text).toContain('Cabinet Amal Maârif');
  });
});

describe('Équipement, Fournitures, Campus : revente au nom d’un praticien et corbeille', () => {
  it('revente préparée par l’équipe, envoyée en vérification ; produit à la corbeille, restauré, purgé (fichiers effacés)', async () => {
    const dr = await registeredAgent();
    await registeredAgent({ email: 'proprio@example.ma', accountType: 'owner', organizationName: undefined });
    const editor = await staffAgent('omar@wisal.ma', 'editor');
    const [cat] = await db.select().from(equipCategories).limit(1);
    const body = { categoryId: cat!.id, name: 'Autoclave classe B 18 L', description: 'Autoclave entretenu chaque année, carnet de maintenance disponible, cause déménagement.', condition: 'used', basePrice: 22_000, yearOfPurchase: 2021 };
    expect((await editor.post('/api/admin/equip/resales', { ...body, ownerId: await userId('proprio@example.ma') })).body.code).toBe('OWNER_TYPE');
    const r = await editor.post('/api/admin/equip/resales', { ...body, ownerId: await userId('dr.amal@example.ma') });
    expect(r.status).toBe(201);
    const id = r.body.id as string;
    const [p] = await db.select().from(products).where(eq(products.id, id));
    expect(p).toMatchObject({ sellerType: 'practitioner', sellerId: await userId('dr.amal@example.ma'), status: 'draft' });
    expect((p!.specs as Record<string, string>)['Année d’achat']).toBe('2021');
    expect((await dr.get('/api/equip/my-resales')).body.items.map((x: { id: string }) => x.id)).toContain(id);
    expect((await editor.post(`/api/admin/equip/resales/${id}/submit`)).body.code).toBe('PHOTO_REQUIRED');
    await editor.a.post(`/api/admin/equip/products/${id}/photos`).set('X-CSRF-Token', editor.csrf).attach('photos', await jpeg(), 'a.jpg').attach('photos', await jpeg(), 'b.jpg').expect(201);
    expect((await editor.post(`/api/admin/equip/resales/${id}/submit`)).body.status).toBe('pending_review');

    // Corbeille : hors liste, visible dans la corbeille, restauration au statut d'origine
    await send(editor, 'delete', `/api/admin/equip/products/${id}`, { reason: 'Matériel vendu' }).expect(200);
    expect((await db.select().from(products).where(eq(products.id, id)))[0]!.status).toBe('archived');
    expect((await editor.get('/api/admin/equip/products')).body.items.map((x: { id: string }) => x.id)).not.toContain(id);
    expect((await editor.get('/api/admin/equip/products?trash=only')).body.items.map((x: { id: string }) => x.id)).toContain(id);
    await editor.post(`/api/admin/equip/products/${id}/restore`).expect(200);
    expect((await db.select().from(products).where(eq(products.id, id)))[0]!.status).toBe('pending_review');
    // Purge automatique après 30 jours
    await send(editor, 'delete', `/api/admin/equip/products/${id}`).expect(200);
    await db.update(contentTrash).set({ purgeAfter: new Date(Date.now() - 1000) });
    expect(await purgeExpiredTrash(db)).toEqual({ purged: 1, kept: 0 });
    expect(await db.select().from(products).where(eq(products.id, id))).toHaveLength(0);
    expect(await db.select().from(productPhotos).where(eq(productPhotos.productId, id))).toHaveLength(0);
  });

  it('Fournitures et Campus : suppression = corbeille restaurable (plus de suppression définitive immédiate)', async () => {
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const editor = await staffAgent('omar@wisal.ma', 'editor');
    const p = await sales.post('/api/admin/supply/products', { name: 'Gants nitrile', status: 'active', variants: [{ sku: 'G-M', label: 'M', priceCents: 12000, stock: 20 }] });
    expect(p.status).toBe(201);
    const del = await send(sales, 'delete', `/api/admin/supply/products/${p.body.id}`);
    expect(del.body).toMatchObject({ inTrash: true, status: 'archived' });
    expect((await sales.get('/api/admin/supply/products')).body.items.map((x: { id: string }) => x.id)).not.toContain(p.body.id);
    expect((await sales.get('/api/admin/supply/products?trash=only')).body.items.map((x: { id: string }) => x.id)).toContain(p.body.id);
    await sales.post(`/api/admin/supply/products/${p.body.id}/restore`).expect(200);
    expect((await db.select().from(supplyProducts).where(eq(supplyProducts.id, p.body.id)))[0]!.status).toBe('active');

    const soon = new Date(Date.now() + 10 * 24 * 3600_000).toISOString();
    const e = await editor.post('/api/admin/campus/events', { title: 'Forum des métiers dentaires', kind: 'fair', description: 'Rencontres entre étudiants et cabinets recruteurs.', city: 'Rabat', startsAt: soon, status: 'published' });
    await send(editor, 'delete', `/api/admin/campus/events/${e.body.id}`, { reason: 'Annulé par l’organisateur' }).expect(200);
    expect((await (await agent()).get(`/api/campus/events/${e.body.slug}`)).status).toBe(404);
    const list = await editor.get('/api/admin/campus/events');
    expect(list.body.items.find((x: { id: string }) => x.id === e.body.id).trashId).toBeTruthy();
    // Restauration depuis la corbeille commune (modération ou rédaction)
    const t = await editor.get('/api/admin/content/trash?type=campus_event');
    await editor.post(`/api/admin/content/trash/${t.body.items[0].id}/restore`).expect(200);
    expect((await db.select().from(campusEvents).where(eq(campusEvents.id, e.body.id)))[0]!.status).toBe('published');
    const hist = await editor.get(`/api/admin/content/history?targetType=campus_event&targetId=${e.body.id}`);
    expect(hist.body.items.map((h: { action: string }) => h.action)).toEqual(expect.arrayContaining(['campus.event_trashed', 'campus.event_restored']));
  });
});

describe('Exports CSV, actions groupées et journal', () => {
  it('CRM : export filtré ou sélection, attribution groupée', async () => {
    const dr = await registeredAgent();
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const lead = { rubric: 'finance', type: 'demande_financement', city: 'Casablanca', message: 'Financement d’un fauteuil.', data: { montant: 350000, objet: 'equipement' }, partnerConsent: true };
    const l1 = await dr.post('/api/leads', lead);
    const l2 = await dr.post('/api/leads', { ...lead, city: 'Rabat' });
    expect(l1.status).toBe(201);
    const ids = (await db.execute<{ id: string }>(sql`select id from leads order by created_at`)).rows.map((r) => r.id);
    const bulk = await sales.post('/api/admin/ops/leads/bulk', { ids, action: 'assign', assigneeId: sales.id });
    expect(bulk.body).toMatchObject({ done: 2, failed: 0 });
    const csv = await sales.get('/api/admin/ops/leads/export.csv?assignee=' + sales.id);
    expect(csv.text.split('\r\n').filter(Boolean)).toHaveLength(3);
    expect(csv.text).toContain(l2.body.reference);
    const one = await sales.get(`/api/admin/ops/leads/export.csv?ids=${ids[0]}`);
    expect(one.text.split('\r\n').filter(Boolean)).toHaveLength(2);
    expect((await sales.get('/api/admin/ops/leads/export.csv?ids=pas-un-uuid')).status).toBe(400);
    const stage = await sales.post('/api/admin/ops/leads/bulk', { ids, action: 'stage', stage: 'lost' });
    expect(stage.body.failed).toBe(2); // motif de perte obligatoire : refus ligne par ligne
  });

  it('inscriptions Academy et candidatures : liste, export minimisé ; paiements : export', async () => {
    await registeredAgent();
    await registeredAgent({ email: 'cand@example.ma', accountType: 'candidate', organizationName: undefined });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const amal = await userId('dr.amal@example.ma');
    const [course] = await db.insert(academyCourses).values({ slug: 'implanto-bases', title: 'Implantologie : les bases', summary: 'Résumé', description: 'Description', theme: 'implantologie', format: 'elearning', createdById: mod.id } as typeof academyCourses.$inferInsert).returning();
    await db.insert(academyRegistrations).values({ courseId: course!.id, userId: amal, status: 'confirmed' });
    const list = await mod.get('/api/admin/ops/academy-registrations?q=Implanto');
    expect(list.body.total).toBe(1);
    expect(list.body.items[0]).toMatchObject({ courseTitle: 'Implantologie : les bases', organizationName: 'Wisal', participantEmail: 'dr.amal@example.ma' });
    expect((await mod.get('/api/admin/ops/academy-registrations/export.csv')).text).toContain('Implantologie : les bases');
    // Formation proposée par Wisal : la modération la gère aussi (admin-04 du 19/12 : droit « contenus de Wisal »)
    const b = await mod.post('/api/admin/ops/academy-registrations/bulk', { ids: [list.body.items[0].id], status: 'cancelled' });
    expect(b.body.done).toBe(1);
    // … mais pas un commercial (route réservée à la modération)
    const salesB = await (await staffAgent('karim2@wisal.ma', 'sales')).post('/api/admin/ops/academy-registrations/bulk', { ids: [list.body.items[0].id], status: 'confirmed' });
    expect(salesB.status).toBe(403);

    const [org] = await db.select().from(organizations).limit(1);
    const [job] = await db.insert(listings).values({ rubric: 'career', transaction: 'cdi', category: 'assistant', title: 'Assistante dentaire', description: 'Poste à pourvoir', city: 'Casablanca', ownerId: amal, organizationId: org!.id, slug: 'assistante-dentaire-x', status: 'published' } as typeof listings.$inferInsert).returning();
    await db.insert(jobApplications).values({ listingId: job!.id, candidateId: await userId('cand@example.ma'), cvDocumentId: randomUUID(), coverLetter: 'Lettre très personnelle', recruiterNote: 'Note interne' } as typeof jobApplications.$inferInsert);
    const apps = await mod.get('/api/admin/ops/job-applications');
    expect(apps.body.items[0]).toMatchObject({ listingTitle: 'Assistante dentaire', candidateEmail: 'cand@example.ma' });
    expect(JSON.stringify(apps.body)).not.toContain('Lettre très personnelle');
    const appsCsv = await mod.get('/api/admin/ops/job-applications/export.csv');
    expect(appsCsv.text).toContain('Assistante dentaire');
    expect(appsCsv.text).not.toContain('Lettre très personnelle');
    expect(appsCsv.text).not.toContain('Note interne');

    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const pay = await sales.get('/api/admin/ops/payments/export.csv?status=paid');
    expect(pay.text.startsWith('\uFEFFRéférence')).toBe(true);
    // Chaque export est tracé (filtres, sans les données)
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'payment.exported')))).toHaveLength(1);
  });

  it('journal global filtré pour la modération : sans IP, données personnelles masquées, actions de sécurité exclues', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await registeredAgent();
    const orgId = (await db.select().from(organizations))[0]!.id;
    await send(dr, 'patch', `/api/account/organizations/${orgId}`, { city: 'Rabat' }).expect(200);
    const created = await mod.post('/api/admin/accounts/users', { email: 'dr.hind@example.ma', firstName: 'Hind', lastName: 'Alaoui', phone: '0612345679', accountType: 'candidate', sendInvite: false });
    await send(mod, 'patch', `/api/admin/accounts/users/${created.body.id}`, { email: 'hind.alaoui@example.ma' }).expect(200);
    const j = await mod.get('/api/admin/journal?byStaff=true');
    expect(j.status).toBe(200);
    const text = JSON.stringify(j.body);
    expect(text).not.toContain('hind.alaoui@example.ma');
    expect(text).not.toContain('"ip"');
    expect(j.body.items.find((i: { action: string }) => i.action === 'user.updated_by_staff').meta.after.email).toBe('[masqué]');
    const all = await mod.get('/api/admin/journal?limit=200');
    expect(all.body.items.some((i: { action: string }) => i.action.startsWith('auth.') || i.action.startsWith('mfa.') || i.action.startsWith('staff.'))).toBe(false);
    expect((await mod.get('/api/admin/journal?action=auth.')).status).toBe(403);
    // Auteur client désigné sans son nom
    const amal = await userId('dr.amal@example.ma');
    const byClient = all.body.items.filter((i: { actorId: string }) => i.actorId === amal);
    expect(byClient.length).toBeGreaterThan(0);
    expect(byClient.every((i: { actorName: string }) => i.actorName === 'Client')).toBe(true);
    expect(sanitizeMeta({ before: { phone: '+212600000000', title: 'ok' }, nested: [{ token: 'x' }] })).toEqual({ before: { phone: '[masqué]', title: 'ok' }, nested: [{ token: '[masqué]' }] });
  });
});
