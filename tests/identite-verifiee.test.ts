import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, adCampaigns, equipCategories, products, emailDeliveries, leadConsents, leads, memberships, organizations, partners, proProfiles, staffNotifications, users } from '../src/db/schema.js';
import { anonymizeAccount } from '../src/modules/account/account.service.js';
import { deliverMail, devOutbox } from '../src/shared/email/mailer.js';
import { account, jpeg, makeListing, reload } from './annonces.helpers.js';
import { agent, flushOutbox, joinOrg, login, registeredAgent, resetDb, staffAgent, validUser, verrouTenu } from './helpers.js';

/** Identité vérifiée puis modifiée (H1), décisions sur la version lue, et suites du contrôle A21 (W1 à W7). */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const send = (ag: Ag, method: 'patch' | 'put', url: string, body: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body);
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const orgDe = async (userId: string) => (await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, userId)))[0]!.id;

describe('structure vérifiée puis modifiée (H1)', () => {
  async function verifiee() {
    const dr = await account('dr.amal@example.ma', { organizationName: 'Cabinet Agdal', city: 'Rabat' });
    const id = await orgDe(dr.id);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const file = async () => (await mod.get('/api/admin/organizations?status=pending')).body.items as { id: string; updatedAt: string; previous: object | null }[];
    const decider = (body: object = {}) => mod.post(`/api/admin/organizations/${id}/decision`, { decision: 'approve', ...body });
    await decider().expect(200);
    const modifier = (body: object) => send(dr, 'patch', `/api/account/organizations/${id}`, body);
    const statut = async () => (await db.select().from(organizations).where(eq(organizations.id, id)))[0]!.verificationStatus;
    return { dr, id, mod, file, decider, modifier, statut };
  }

  it('nom ou ville changés par la personne : à vérifier de nouveau, publication modérée ; l’équipe lit l’avant et l’après', async () => {
    const s = await verifiee();
    const enLigne = await makeListing(s.dr.id, { organizationId: s.id });
    // Même nom : rien ne change
    expect((await s.modifier({ name: 'Cabinet Agdal', city: 'Rabat' }).expect(200)).body).toMatchObject({ verificationStatus: 'approved' });
    expect((await s.modifier({ name: 'Clinique Internationale' }).expect(200)).body).toMatchObject({ verificationStatus: 'pending' });
    await s.modifier({ city: 'Casablanca' }).expect(200);
    expect(await s.file()).toMatchObject([{ id: s.id, name: 'Clinique Internationale', city: 'Casablanca', previous: { name: 'Cabinet Agdal', city: 'Rabat' } }]);
    expect((await db.select().from(staffNotifications)).filter((n) => (n.payload as { kind?: string }).kind === 'identity_changed')).toHaveLength(1);
    // Déjà en ligne : y reste, sans badge ; modifiée, elle repasse en vérification
    expect((await reload(enLigne.id)).status).toBe('published');
    expect((await (await agent()).get(`/api/immo/listings/${enLigne.slug}`)).body.verified).toBe(false);
    await send(s.dr, 'patch', `/api/immo/my-listings/${enLigne.id}`, { title: 'Plateau médical lumineux' }).expect(200);
    expect((await reload(enLigne.id)).status).toBe('pending_review');
    await s.decider().expect(200);
    expect(await s.file()).toEqual([]);
  });

  it('décision sur la version lue : 409 si la structure a changé ; correction par l’équipe : rien n’est relancé', async () => {
    const s = await verifiee();
    await s.modifier({ name: 'Clinique Un' }).expect(200);
    const [lu] = await s.file();
    await s.modifier({ name: 'Clinique Deux' }).expect(200);
    expect(code(await s.decider({ updatedAt: lu!.updatedAt }))).toEqual([409, 'ORGANIZATION_CHANGED']);
    await s.decider({ updatedAt: (await s.file())[0]!.updatedAt }).expect(200);
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await send(boss as Ag, 'patch', `/api/admin/accounts/organizations/${s.id}`, { name: 'Clinique Trois' }).expect(200);
    expect(await s.statut()).toBe('approved');
  });
});

describe('praticien vérifié puis modifié (H1)', () => {
  it('nom, prénom ou numéro : à vérifier de nouveau ; le téléphone, non ; décision sur la version lue', async () => {
    const dr = await account('dr.amal@example.ma', { firstName: 'Amal', lastName: 'Bennani', city: 'Rabat' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const file = async () => (await mod.get('/api/admin/verifications')).body.items as { id: string; updatedAt: string; city: string | null; previous: object | null }[];
    const decider = (body: object = {}) => mod.post(`/api/admin/verifications/${dr.id}`, { decision: 'approve', ...body });
    const numero = (professionalNumber: string) => dr.post('/api/account/verification', { professionalNumber });
    const statut = async () => (await db.select().from(users).where(eq(users.id, dr.id)))[0]!.professionalVerification;
    await numero('ORD-1').expect(202);
    const [lu] = await file();
    await numero('ORD-2').expect(202);
    expect(code(await decider({ updatedAt: lu!.updatedAt }))).toEqual([409, 'VERIFICATION_CHANGED']);
    // Une connexion entre-temps ne change pas la version
    const [relu] = await file();
    expect(relu).toMatchObject({ city: 'Rabat', previous: null });
    await login(await agent(), 'dr.amal@example.ma', 'MotDePasse2026');
    await decider({ updatedAt: relu!.updatedAt }).expect(204);
    expect(code(await numero('ORD-2'))).toEqual([409, 'ALREADY_VERIFIED']);
    await send(dr, 'patch', '/api/account/profile', { phone: '0661223345', lastName: 'Bennani' }).expect(200);
    expect(await statut()).toBe('approved');
    expect((await send(dr, 'patch', '/api/account/profile', { lastName: 'Tazi' }).expect(200)).body.professionalVerification).toBe('pending');
    expect(await file()).toMatchObject([{ id: dr.id, lastName: 'Tazi', previous: { firstName: 'Amal', lastName: 'Bennani', professionalNumber: 'ORD-2' } }]);
    await decider().expect(204);
    await numero('ORD-3').expect(202);
    expect(await statut()).toBe('pending');
    expect(await file()).toMatchObject([{ professionalNumber: 'ORD-3', previous: { lastName: 'Tazi', professionalNumber: 'ORD-2' } }]);
    // Ville d'exercice : celle de son cabinet
    await decider().expect(204);
    await send(dr, 'patch', `/api/account/organizations/${await orgDe(dr.id)}`, { city: 'Casablanca' }).expect(200);
    expect(await file()).toMatchObject([{ city: 'Casablanca', previous: { city: 'Rabat' } }]);
  });
});

describe('précisions du contrôle A21 (X1 à X5)', () => {
  const statutDe = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!.professionalVerification;
  const avis = async (kind: string) => (await db.select().from(staffNotifications)).filter((n) => (n.payload as { kind?: string }).kind === kind).length;

  it('ville du cabinet changée pendant l’attente : la version lue par l’équipe ne vaut plus (X1)', async () => {
    const dr = await account('dr.amal@example.ma', { city: 'Rabat' });
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const file = async () => (await mod.get('/api/admin/verifications')).body.items as { updatedAt: string; city: string }[];
    await dr.post('/api/account/verification', { professionalNumber: 'ORD-1' }).expect(202);
    const [lu] = await file();
    await send(dr, 'patch', `/api/account/organizations/${await orgDe(dr.id)}`, { city: 'Marrakech' }).expect(200);
    const decider = (updatedAt: string) => mod.post(`/api/admin/verifications/${dr.id}`, { decision: 'approve', updatedAt });
    expect(code(await decider(lu!.updatedAt))).toEqual([409, 'VERIFICATION_CHANGED']);
    const [relu] = await file();
    expect(relu!.city).toBe('Marrakech');
    await decider(relu!.updatedAt).expect(204);
  });

  it('autres champs venus d’une autre table : nom de la structure (fiche professionnelle, formation), nom du vendeur (revente) (X1)', async () => {
    const u = await account('organisme@example.ma', { accountType: 'training_org', organizationName: 'Implanto Academy' });
    const orgId = await orgDe(u.id);
    const [c] = await db.insert(academyCourses).values({ slug: 'guidee', title: 'Chirurgie guidée', summary: 's', description: 'd', theme: 'implantologie', format: 'in_person', durationHours: 7, organizationId: orgId, createdById: u.id, status: 'pending_review' } as typeof academyCourses.$inferInsert).returning();
    const [f] = await db.insert(proProfiles).values({ organizationId: orgId, slug: 'f', rubrics: ['design'], headline: 'h', status: 'pending' } as typeof proProfiles.$inferInsert).returning();
    const [cat] = await db.select().from(equipCategories).limit(1);
    const [p] = await db.insert(products).values({ name: 'Autoclave', slug: 'a', description: '', categoryId: cat!.id, sku: 'A-1', sellerType: 'practitioner', sellerId: u.id, status: 'pending_review' } as typeof products.$inferInsert).returning();
    await send(u, 'patch', `/api/account/organizations/${orgId}`, { name: 'Groupe Formation' }).expect(200);
    await send(u, 'patch', '/api/account/profile', { lastName: 'Autre' }).expect(200);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const decider = (url: string, row: { updatedAt: Date }) => mod.post(url, { decision: 'approve', updatedAt: row.updatedAt.toISOString() });
    expect([code(await decider(`/api/admin/academy/courses/${c!.id}/decision`, c!)), code(await decider(`/api/admin/designbuild/profiles/${f!.id}/moderate`, f!)), code(await decider(`/api/admin/equip/resales/${p!.id}/verify`, p!))]).toEqual([[409, 'COURSE_CHANGED'], [409, 'PROFILE_CHANGED'], [409, 'RESALE_CHANGED']]);
  });

  it('casse, accents seuls, espaces en trop : même identité, nouvelle écriture gardée (X2)', async () => {
    const dr = await account('dr.amal@example.ma', { firstName: 'Amal', lastName: 'Bénnani', organizationName: 'Cabinet Agdal', city: 'Salé' });
    const id = await orgDe(dr.id);
    await db.update(organizations).set({ verificationStatus: 'approved', verifiedAt: new Date() });
    await db.update(users).set({ professionalVerification: 'approved', professionalNumber: 'ORD-1' }).where(eq(users.id, dr.id));
    await send(dr, 'patch', `/api/account/organizations/${id}`, { name: 'CABINET  agdal', city: 'SALE' }).expect(200);
    await send(dr, 'patch', '/api/account/profile', { firstName: 'AMAL', lastName: 'Bennani' }).expect(200);
    expect(code(await dr.post('/api/account/verification', { professionalNumber: 'ord - 1' }))).toEqual([409, 'ALREADY_VERIFIED']);
    const [o] = await db.select().from(organizations).where(eq(organizations.id, id));
    expect([o!.verificationStatus, o!.name, o!.city, await statutDe(dr.id)]).toEqual(['approved', 'CABINET agdal', 'SALE', 'approved']);
    expect((await db.select().from(users).where(eq(users.id, dr.id)))[0]!.firstName).toBe('AMAL');
  });

  it('déménagement : un cabinet et un laboratoire sont à vérifier de nouveau, un fournisseur garde son badge et l’équipe est avisée (X3)', async () => {
    const statuts: string[] = [];
    for (const [accountType, email] of [['practitioner', 'dr@example.ma'], ['lab', 'labo@example.ma'], ['supplier', 'fournisseur@example.ma']] as const) {
      const u = await account(email, { accountType, organizationName: `Structure ${accountType}`, city: 'Rabat' });
      const id = await orgDe(u.id);
      await db.update(organizations).set({ verificationStatus: 'approved', verifiedAt: new Date() }).where(eq(organizations.id, id));
      statuts.push((await send(u, 'patch', `/api/account/organizations/${id}`, { city: 'Tanger' }).expect(200)).body.verificationStatus);
    }
    expect(statuts).toEqual(['pending', 'pending', 'approved']);
    expect(await avis('identity_notice')).toBe(1);
  });

  it('premier cabinet ajouté après la vérification : badge gardé, équipe avisée ; un second ne dit rien (X4)', async () => {
    const dr = await account('dr.amal@example.ma');
    await db.delete(memberships).where(eq(memberships.userId, dr.id));
    await db.update(users).set({ professionalVerification: 'approved', professionalNumber: 'ORD-1' }).where(eq(users.id, dr.id));
    const creer = (name: string, city: string) => dr.post('/api/account/organizations', { type: 'cabinet', name, city }).expect(201);
    await creer('Cabinet Un', 'Rabat');
    expect([await statutDe(dr.id), await avis('identity_notice'), await avis('identity_changed')]).toEqual(['approved', 1, 0]);
    await creer('Cabinet Deux', 'Tanger');
    expect([await statutDe(dr.id), await avis('identity_notice')]).toEqual(['approved', 1]);
  });

  it('nom de structure mêlant deux alphabets : refusé partout, comme pour un partenaire (X5)', async () => {
    const dr = await account('dr.amal@example.ma');
    const faux = 'Bаnque Atlas'; // « а » cyrillique
    const id = await orgDe(dr.id);
    expect(code(await send(dr, 'patch', `/api/account/organizations/${id}`, { name: faux }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(code(await dr.post('/api/account/organizations', { type: 'cabinet', name: faux }))).toEqual([400, 'VALIDATION_ERROR']);
    const inscription = await (await agent()).post('/api/auth/register', validUser({ email: 'faux@example.ma', organizationName: faux }));
    expect(code(inscription)).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('dernières précisions du contrôle A21 (Y1 à Y5)', () => {
  const mdp = 'MotDePasse2026';
  const compte = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
  const enAttente = (id: string) => db.update(users).set({ professionalVerification: 'pending', professionalNumber: 'ORD-1' }).where(eq(users.id, id));
  const fiche = async (orgId: string, status: 'pending' | 'suspended' = 'pending') => (await db.insert(proProfiles).values({ organizationId: orgId, slug: `f-${Math.random()}`, rubrics: ['design'], headline: 'h', status } as typeof proProfiles.$inferInsert).returning())[0]!;
  const notifier = (userId: string) => [`insert into notifications (user_id, type, title) values ($1, 'x', 'x')`, [userId]] as const;

  it('vendeur qui change de nom pendant la décision sur sa revente : aucun interblocage (Y1)', async () => {
    const u = await account('vendeur@example.ma');
    const [cat] = await db.select().from(equipCategories).limit(1);
    const [p] = await db.insert(products).values({ name: 'Autoclave', slug: 'a', description: '', categoryId: cat!.id, sku: 'A-1', sellerType: 'practitioner', sellerId: u.id, status: 'pending_review' } as typeof products.$inferInsert).returning();
    // Verrous de verifyResale : la revente, puis l'avis au vendeur
    const r = await verrouTenu(
      (k) => k.query('select 1 from products where id = $1 for update', [p!.id]),
      () => send(u, 'patch', '/api/account/profile', { lastName: 'Nouveau' }).then((x) => x),
      (k) => k.query(...(notifier(u.id) as unknown as [string, unknown[]])),
    );
    expect(r.status).toBe(200);
  });

  it('cabinet qui change de nom et de ville pendant la décision sur sa fiche : aucun interblocage (Y1)', async () => {
    const dr = await account('dr.amal@example.ma', { city: 'Rabat' });
    const orgId = await orgDe(dr.id);
    await enAttente(dr.id);
    const f = await fiche(orgId);
    const r = await verrouTenu(
      (k) => k.query('select 1 from pro_profiles where id = $1 for update', [f.id]),
      () => send(dr, 'patch', `/api/account/organizations/${orgId}`, { name: 'Cabinet Neuf', city: 'Tanger' }).then((x) => x),
      (k) => k.query(...(notifier(dr.id) as unknown as [string, unknown[]])),
    );
    expect(r.status).toBe(200);
  });

  it('même numéro, profil identique, mot de passe : la version lue reste bonne ; téléphone : non (Y2)', async () => {
    const dr = await account('dr.amal@example.ma', { firstName: 'Amal', lastName: 'Bennani' });
    await enAttente(dr.id);
    const lu = (await compte(dr.id)).updatedAt;
    await dr.post('/api/account/verification', { professionalNumber: 'ORD-1' }).expect(202);
    await send(dr, 'patch', '/api/account/profile', { firstName: 'Amal', lastName: 'Bennani' }).expect(200);
    await dr.post('/api/account/password', { currentPassword: mdp, newPassword: 'AutreMotDePasse2026' }).expect((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300));
    expect((await compte(dr.id)).updatedAt).toEqual(lu);
    await send(dr, 'patch', '/api/account/profile', { phone: '0661999999' }).expect(200);
    expect((await compte(dr.id)).updatedAt).not.toEqual(lu);
  });

  it('changement fait par un collègue : version changée aussi, sans relancer la vérification (Y3)', async () => {
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    const dr = await account('dr.amal@example.ma', { city: 'Rabat' });
    const associe = await account('associe@example.ma', { city: 'Rabat' });
    const orgId = await orgDe(dr.id);
    await enAttente(dr.id);
    let f = await fiche(orgId);
    const relire = async () => (await db.select().from(proProfiles).where(eq(proProfiles.id, f.id)))[0]!;
    const refus = async () => {
      const [a, b] = [await boss.post(`/api/admin/designbuild/profiles/${f.id}/moderate`, { decision: 'approve', updatedAt: f.updatedAt.toISOString() }), await boss.post(`/api/admin/verifications/${dr.id}`, { decision: 'approve', updatedAt: lu.toISOString() })];
      return [a.body.code, b.body.code];
    };
    let lu = (await compte(dr.id)).updatedAt;
    await send(boss, 'patch', `/api/admin/accounts/organizations/${orgId}`, { name: 'Cabinet Corrigé', city: 'Tanger' }).expect(200);
    expect(await refus()).toEqual(['PROFILE_CHANGED', 'VERIFICATION_CHANGED']);
    // Photo ajoutée puis retirée par l'équipe
    f = await relire();
    await boss.a.post(`/api/admin/content/pros/${f.id}/photos`).set('X-CSRF-Token', boss.csrf).attach('photos', await jpeg(), 'p.jpg').expect((r) => expect(r.status, JSON.stringify(r.body)).toBe(201));
    expect((await refus())[0]).toBe('PROFILE_CHANGED');
    // Cabinet passé à l'associé : la ville d'exercice de l'ancien propriétaire n'est plus celle-là
    lu = (await compte(dr.id)).updatedAt;
    await joinOrg(orgId, 'associe@example.ma', 'admin');
    await send(boss, 'put', `/api/admin/accounts/organizations/${orgId}/members`, { userId: associe.id, role: 'owner' }).expect(204);
    expect((await refus())[1]).toBe('VERIFICATION_CHANGED');
    // Praticien vérifié : une correction de l'équipe ne relance rien
    await db.update(users).set({ professionalVerification: 'approved' }).where(eq(users.id, associe.id));
    await send(boss, 'patch', `/api/admin/accounts/organizations/${await orgDe(associe.id)}`, { city: 'Oujda' }).expect(200);
    expect((await compte(associe.id)).professionalVerification).toBe('approved');
  });

  it('fiche professionnelle suspendue puis structure renommée : la version lue ne vaut plus (Y4)', async () => {
    const dr = await account('dr.amal@example.ma');
    const orgId = await orgDe(dr.id);
    const f = await fiche(orgId, 'suspended');
    await send(dr, 'patch', `/api/account/organizations/${orgId}`, { name: 'Cabinet Neuf' }).expect(200);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    expect(code(await mod.post(`/api/admin/designbuild/profiles/${f.id}/moderate`, { decision: 'approve', updatedAt: f.updatedAt.toISOString() }))).toEqual([409, 'PROFILE_CHANGED']);
  });

  it('lettres barrées retirées, lettres de fantaisie refusées ; accent seul : badge gardé, équipe avisée (Y5)', async () => {
    const dr = await account('dr.amal@example.ma', { firstName: 'Rose', lastName: 'Bennani', organizationName: 'Cabinet Agdal' });
    const orgId = await orgDe(dr.id);
    await db.update(organizations).set({ verificationStatus: 'approved', verifiedAt: new Date() });
    await db.update(users).set({ professionalVerification: 'approved' }).where(eq(users.id, dr.id));
    const nommer = async (name: string) => { const r = await send(dr, 'patch', `/api/account/organizations/${orgId}`, { name }); return [r.status, r.body.name ?? r.body.code]; };
    expect(await nommer('C\u0336a\u0336b\u0336inet A\u0308gdal')).toEqual([200, 'Cabinet Ägdal']);
    expect(await nommer('𝓒𝓪𝓫𝓲𝓷𝓮𝓽 Ⓐgdal')).toEqual([200, 'Cabinet Agdal']);
    expect(await nommer('ᴄᴀʙɪɴᴇᴛ Agdal')).toEqual([400, 'VALIDATION_ERROR']);
    // Noms d'ici et d'ailleurs : acceptés
    for (const n of ['Clinique Łódź', 'Aẓẓayri Ɣer', 'عيادة أكدال', 'Σωτήρ']) expect((await nommer(n))[0], n).toBe(200);
    expect(code(await send(dr, 'patch', '/api/account/profile', { lastName: 'ʙennani' }))).toEqual([400, 'VALIDATION_ERROR']);
    const avis = async () => (await db.select().from(staffNotifications)).filter((n) => (n.payload as { kind?: string }).kind === 'identity_notice').length;
    const avant = await avis();
    await send(dr, 'patch', '/api/account/profile', { firstName: 'Rosé' }).expect(200);
    expect([(await compte(dr.id)).professionalVerification, (await avis()) - avant]).toEqual(['approved', 1]);
    await send(dr, 'patch', '/api/account/profile', { firstName: 'ROSÉ' }).expect(200);
    expect((await avis()) - avant).toBe(1);
  });
});

it('formation modifiée depuis sa lecture : 409 COURSE_CHANGED ; à jour ou ancien admin : décidée', async () => {
  const u = await account('organisme@example.ma', { accountType: 'training_org', organizationName: 'Implanto Academy' });
  const [c] = await db.insert(academyCourses).values({ slug: 'guidee', title: 'Chirurgie guidée', summary: 's', description: 'd', theme: 'implantologie', format: 'in_person', durationHours: 7, organizationId: await orgDe(u.id), createdById: u.id, status: 'pending_review' } as typeof academyCourses.$inferInsert).returning();
  const mod = await staffAgent('nadia@wisal.ma', 'moderator');
  const decider = (body: object) => mod.post(`/api/admin/academy/courses/${c!.id}/decision`, { decision: 'approve', ...body });
  const lu = c!.updatedAt.toISOString();
  await flushOutbox();
  await send(u, 'patch', `/api/academy/manage/courses/${c!.id}`, { title: 'Chirurgie guidée avancée' }).expect(200);
  expect(code(await decider({ updatedAt: lu }))).toEqual([409, 'COURSE_CHANGED']);
  const [now] = await db.select().from(academyCourses);
  await decider({ updatedAt: now!.updatedAt.toISOString() }).expect(200);
});

it('équipement, publicités, À la une : décision sur la version lue', async () => {
  const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
  const o = await account('proprio@example.ma');
  const l = await makeListing(o.id);
  const [cat] = await db.select().from(equipCategories).limit(1);
  const [p] = await db.insert(products).values({ name: 'Fauteuil', slug: 'fauteuil', description: '', categoryId: cat!.id, sku: 'F-1' } as typeof products.$inferInsert).returning();
  const [c] = await db.insert(adCampaigns).values({ advertiserName: 'Pub', placement: 'home', title: 'T', href: 'https://exemple.ma', startsAt: new Date(), endsAt: new Date(Date.now() + 86_400_000) }).returning();
  const m = (await boss.post('/api/admin/promotions', { listingId: l.id, kind: 'editorial', priority: 1, startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString() })).body as { id: string; updatedAt: string };
  const vieux = new Date(Date.now() - 60_000).toISOString();
  const statut = (updatedAt: string) => boss.post(`/api/admin/equip/products/${p!.id}/status`, { status: 'published', updatedAt });
  const pub = (updatedAt: string) => send(boss, 'patch', `/api/admin/ads/${c!.id}`, { active: false, updatedAt });
  const une = (updatedAt: string) => send(boss, 'patch', `/api/admin/promotions/${m.id}`, { status: 'paused', updatedAt });
  expect([code(await statut(vieux)), code(await pub(vieux)), code(await une(vieux))]).toEqual([[409, 'PRODUCT_CHANGED'], [409, 'CAMPAIGN_CHANGED'], [409, 'PROMOTION_CHANGED']]);
  // Affichages : la publicité n'a pas changé pour l'équipe
  await (await agent()).get('/api/ads?placement=home');
  await statut(p!.updatedAt.toISOString()).expect(200);
  await pub(c!.updatedAt.toISOString()).expect(200);
  await une(m.updatedAt).expect(200);
  // Dates incohérentes : refusées sans rien écrire
  expect(code(await send(boss, 'patch', `/api/admin/ads/${c!.id}`, { endsAt: '2020-01-01T00:00:00Z' }))).toEqual([400, 'INVALID_DATES']);
  expect((await db.select().from(adCampaigns))[0]!.endsAt).toEqual(c!.endsAt);
});

describe('suites du contrôle A21', () => {
  async function pro(email: string, name: string) {
    const p = await registeredAgent({ email });
    const { id } = (await p.post('/api/pros/me/profiles', { organizationName: name, rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] })).body as { id: string };
    const [row] = await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, id)).returning();
    await flushOutbox();
    return { ...p, id, orgId: row!.organizationId };
  }
  const brief = (over: object = {}) => ({ rubric: 'design', city: 'Casablanca', message: 'Appelez-moi.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, ...over });
  const offres = async (rubric: string) => (await (await agent()).get(`/api/consents/partners?rubric=${rubric}`)).body.partners as { id: string; name: string; version: string; text: string }[];

  it('partenaire lié à une structure : le client lit le nom de la structure qui recevra ses coordonnées (W1)', async () => {
    const s = await staffAgent('karim@wisal.ma', 'sales');
    const b = await pro('b@example.ma', 'Studio B');
    const { id } = (await s.post('/api/admin/partners', { name: 'Banque Atlas', rubrics: ['design'], organizationId: b.orgId }).expect(201)).body;
    const [o] = await offres('design');
    expect(o).toMatchObject({ id, name: 'Banque Atlas, structure Studio B', text: expect.stringContaining('Banque Atlas, structure Studio B') });
    expect((await (await agent()).get(`/api/consents/professionals?profileId=${b.id}`)).body.items[0].version).toBe(o!.version);
    await db.update(organizations).set({ name: 'Studio Bis' }).where(eq(organizations.id, b.orgId));
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    const envoi = (version: string) => dr.post('/api/projects', brief({ partnerConsents: [{ partnerId: id, consentVersion: version }] }));
    expect(code(await envoi(o!.version))).toEqual([409, 'CONSENT_TEXT_CHANGED']);
    await envoi((await offres('design'))[0]!.version).expect(201);
    expect((await db.select().from(leadConsents))[0]!.partnerName).toBe('Banque Atlas, structure Studio Bis');
  });

  it('lien dans l’objet d’un modèle : refusé à l’enregistrement, et masqué dans le journal (W2)', async () => {
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    const r = await send(boss, 'put', '/api/admin/cms/email-templates/guest_lead_ack', { subject: 'Demande {{reference}} {{consentLink}}', body: '<p>{{name}} {{reference}} {{link}}</p>' });
    expect(code(r)).toEqual([400, 'INVALID_TEMPLATE']);
    const v = await agent();
    await v.post('/api/leads', { rubric: 'transfer', type: 'cession_cabinet', city: 'Rabat', name: 'Yasmine', email: 'yasmine@example.ma', phone: '0661223344' }).expect(201);
    const mail = devOutbox.find((m) => m.tag === 'guest_lead_ack')!;
    const lien = /\/accords#[\w-]+\.[\w-]+/.exec(mail.html)![0];
    const { sendMail } = await import('../src/shared/email/mailer.js');
    await sendMail({ to: 'yasmine@example.ma', subject: `Votre demande ${lien}`, html: '<p>x</p>', text: 'x', tag: 'guest_lead_ack' });
    expect(JSON.stringify(await db.select().from(emailDeliveries))).not.toMatch(/accords#[\w-]+\.[\w-]+/);
  });

  it('professionnel désactivé comme partenaire : ni proposé, ni accepté dans le formulaire (W3)', async () => {
    const p = await pro('archi@example.ma', 'Atelier A');
    const lire = async () => (await (await agent()).get(`/api/consents/professionals?profileId=${p.id}`)).body.items as { version: string }[];
    const [o] = await lire();
    await db.insert(partners).values({ name: 'Atelier A', organizationId: p.orgId, rubrics: [], active: false });
    expect(await lire()).toEqual([]);
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    const r = await dr.post('/api/projects', brief({ wishedProfileIds: [p.id], professionalConsents: [{ profileId: p.id, consentVersion: o!.version }] }));
    expect(code(r)).toEqual([400, 'PARTNER_UNAVAILABLE']);
    expect(await db.select().from(leads)).toEqual([]);
  });

  it('invitation de structure restée 7 jours en attente : jamais envoyée (W4)', async () => {
    const [l] = await db.insert(emailDeliveries).values({ template: 'organization_invite', recipients: ['salma@example.ma'], subject: 's', status: 'deferred', createdAt: new Date(Date.now() - 7 * 86_400_000) }).returning();
    devOutbox.length = 0;
    expect((await deliverMail({ to: 'salma@example.ma', subject: 's', html: '<p>lien</p>', text: 'lien', tag: 'organization_invite', deliveryId: l!.id })).status).toBe('failed');
    expect(devOutbox).toEqual([]);
    expect((await db.select().from(emailDeliveries))[0]!.status).toBe('failed');
  });

  it('adresse changée puis compte supprimé : ni l’ancienne adresse, ni le prénom ne restent au journal des e-mails (W5)', async () => {
    const s = await staffAgent('karim@wisal.ma', 'sales');
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    const dr = await account('ancienne@example.ma', { firstName: 'Ghita' });
    const { id } = (await dr.post('/api/leads', { rubric: 'finance', type: 'demande_financement' })).body;
    const partenaire = (await s.post('/api/admin/partners', { name: 'Banque Atlas', rubrics: ['finance'] })).body.id;
    await s.post(`/api/admin/crm/leads/${id}/consent-requests`, { partnerId: partenaire }).expect(202);
    // Demande d'un visiteur à la même adresse, sans lien avec ce compte : gardée
    await db.insert(emailDeliveries).values({ template: 'consent_request', recipients: ['ancienne@example.ma'], subject: 'Votre accord est demandé pour la demande WSL-2026-AUTRE', status: 'sent', payload: { subject: 'x', html: 'x', text: 'x' } });
    await send(boss, 'patch', `/api/admin/accounts/users/${dr.id}`, { email: 'nouvelle@example.ma' }).expect(200);
    const lignes = () => db.select().from(emailDeliveries);
    expect((await lignes()).filter((l) => l.recipients.includes('ancienne@example.ma')).map((l) => l.template)).toEqual(expect.arrayContaining(['consent_request', 'account_email_changed']));
    const [u] = await db.select().from(users).where(eq(users.id, dr.id));
    await anonymizeAccount(db, u!, u!.id);
    const reste = (await lignes()).filter((l) => l.recipients.includes('ancienne@example.ma'));
    expect(reste.map((l) => l.subject)).toEqual(['Votre accord est demandé pour la demande WSL-2026-AUTRE']);
    expect(JSON.stringify(await lignes())).not.toContain('Ghita');
  });

  it('noms de partenaires presque identiques : espaces et caractères invisibles normalisés, alphabets mêlés refusés (W7)', async () => {
    const s = await staffAgent('karim@wisal.ma', 'sales');
    const creer = (name: string) => s.post('/api/admin/partners', { name, rubrics: [] });
    expect((await creer('  Banque\u00a0 Atlas\u200b ').expect(201)).body.name).toBe('Banque Atlas');
    expect(code(await creer('Banque  Atlas'))).toEqual([409, 'PARTNER_EXISTS']);
    expect(code(await creer('Bаnque Atlas'))).toEqual([400, 'VALIDATION_ERROR']); // « а » cyrillique
    expect((await creer('بنك أطلس Atlas')).status).toBe(201);
    expect((await creer('\u200b\u200b')).status).toBe(400);
  });
});
