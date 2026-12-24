import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, academyRegistrations, academySessions, accessRequests, adCampaigns, auditLogs, consentTexts, crmLabels, documents, equipCategories, labOrders, leads, memberships, organizations, products, savedSearches, supplyFlashSales, supplyProducts, supplyPromoCodes, users } from '../src/db/schema.js';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { enqueueTuples, orgRef } from '../src/modules/authz/authz.service.js';
import { runAlerts } from '../src/modules/alerts/alerts.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { NDA_VERSION } from '../src/modules/transfer/transfer.nda.js';
import { account, jpeg, makeListing, reload } from './annonces.helpers.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Suites des accords (lot B5, seconde remise) : une cause par test. */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const send = (ag: Ag, method: 'patch' | 'put', url: string, body: object) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body);
const H = 3600_000;
const inconnu = '00000000-0000-4000-8000-000000000000';

describe('formation : preuve que la personne a lu à qui vont ses coordonnées', () => {
  async function formation() {
    const u = await account('organisme@example.ma', { accountType: 'training_org', organizationName: 'Implanto Academy' });
    const [org] = await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, u.id));
    const [c] = await db.insert(academyCourses).values({ slug: 'chirurgie-guidee', title: 'Chirurgie guidée', summary: 's', description: 'd', theme: 'implantologie', format: 'in_person', durationHours: 7, organizationId: org!.id, createdById: u.id, status: 'published', publishedAt: new Date() } as typeof academyCourses.$inferInsert).returning();
    const [s] = await db.insert(academySessions).values({ courseId: c!.id, startsAt: new Date(Date.now() + 240 * H), endsAt: new Date(Date.now() + 246 * H), city: 'Rabat', capacity: 3, price: 0 } as typeof academySessions.$inferInsert).returning();
    return { url: `/api/academy/sessions/${s!.id}/register`, avis: `/api/academy/courses/${c!.id}/contact-notice`, orgId: org!.id };
  }
  it('texte, nom de l’organisme et date gardés ; organisme renommé depuis : 409, aucune place prise ; ancien site : inscription acceptée sans preuve', async () => {
    const { url, avis, orgId } = await formation();
    const dr = await registeredAgent();
    const avant = await dr.get(avis);
    expect(avant.body).toMatchObject({ name: 'Implanto Academy', text: expect.stringContaining('transmis à Implanto Academy') });
    await db.update(organizations).set({ name: 'Groupe Formation' }).where(eq(organizations.id, orgId));
    const lu = await dr.get(avis);
    expect(lu.body.name).toBe('Groupe Formation');
    const vieux = await dr.post(url, { contactNoticeVersion: avant.body.version });
    expect([vieux.status, vieux.body.code]).toEqual([409, 'CONSENT_TEXT_CHANGED']);
    expect((await db.select().from(academySessions))[0]!.seatsTaken).toBe(0);
    expect((await dr.post(url, { contactNoticeVersion: lu.body.version })).status).toBe(201);
    const [r] = await db.select().from(academyRegistrations);
    expect(r).toMatchObject({ contactNoticeVersion: lu.body.version, contactNoticeAt: expect.any(Date) });
    expect(await db.select().from(consentTexts)).toMatchObject([{ version: lu.body.version, kind: 'academy_contact', body: lu.body.text }]);
    expect((await dr.get('/api/account/export')).body.academyRegistrations).toMatchObject([{ contactNoticeVersion: lu.body.version, contactNoticeAt: expect.any(String) }]);

    const autre = await registeredAgent({ email: 'autre@example.ma' });
    expect((await autre.post(url, {})).status).toBe(201);
    expect((await db.select().from(academyRegistrations).where(eq(academyRegistrations.userId, (await db.select().from(users).where(eq(users.email, 'autre@example.ma')))[0]!.id)))[0]).toMatchObject({ contactNoticeVersion: null, contactNoticeAt: null });
  });
});

describe('cession : étapes d’une demande d’accès', () => {
  async function room() {
    const seller = await account('cedant@example.ma');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const buyer = await account('repreneur@example.ma', { accountType: 'buyer', organizationName: undefined });
    const l = await makeListing(seller.id, { rubric: 'transfer' });
    const { body } = await buyer.post(`/api/transfer/listings/${l.id}/access`, { message: 'Chirurgien-dentiste, projet d’installation à Casablanca.', acceptNda: true, ndaVersion: NDA_VERSION });
    const staff = (decision: string) => sales.post(`/api/admin/transfer/access-requests/${body.id}`, { decision });
    const decide = (decision: string) => seller.post(`/api/transfer/my-listings/${l.id}/access-requests/${body.id}`, { decision });
    const vue = async () => (await seller.get('/api/transfer/my-access-requests')).body.items[0];
    const row = async () => (await db.select().from(accessRequests))[0]!;
    return { seller, sales, l, staff, decide, vue, row };
  }

  it('l’adresse IP et le navigateur du repreneur ne sont pas renvoyés au commercial', async () => {
    const { staff } = await room();
    const r = await staff('prequalify');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'prequalified' });
    expect(JSON.stringify(r.body)).not.toMatch(/nda(Ip|UserAgent)/);
  });

  it.each(['équipe', 'cédant'] as const)('fermé par : %s ; distinct d’un refus, même sans le journal', async (qui) => {
    const { staff, decide, vue, row } = await room();
    await staff('prequalify').expect(200);
    const { prequalifiedAt } = await row();
    expect(prequalifiedAt).toBeInstanceOf(Date);
    await decide('approve').expect(200);
    expect(await vue()).toMatchObject({ status: 'approved', closedBy: null, revokedAt: null, prequalifiedAt: prequalifiedAt!.toISOString() });
    await (qui === 'équipe' ? staff('revoke') : decide('revoke')).expect(200);
    // Journal purgé au bout de sa durée : les dates suffisent
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local wisal.audit_purge = 'on'`);
      await tx.delete(auditLogs);
    });
    expect(await vue()).toMatchObject({ status: 'declined', closedBy: qui === 'équipe' ? 'team' : 'seller', revokedAt: expect.any(String), reopenable: qui === 'cédant' });
    expect((await row()).prequalifiedAt).toEqual(prequalifiedAt);
    await (qui === 'équipe' ? staff('reopen') : decide('reopen')).expect(200);
    expect(await vue()).toMatchObject({ status: 'approved', closedBy: null, revokedAt: null });
  });

  it('refusé : ni fermé ni rouvrable, visible du cédant sans le journal', async () => {
    const { staff, decide, vue } = await room();
    await staff('prequalify').expect(200);
    await decide('decline').expect(200);
    await db.update(accessRequests).set({ decidedById: inconnu });
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local wisal.audit_purge = 'on'`);
      await tx.delete(auditLogs);
    });
    expect(await vue()).toMatchObject({ status: 'declined', closedBy: null, revokedAt: null, reopenable: false });
  });
});

it('motif de vente : absent de toute réponse publique, donné avec le dossier ouvert (A20, C5)', async () => {
  const seller = await account('cedant@example.ma');
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  const buyer = await account('repreneur@example.ma', { accountType: 'buyer', organizationName: undefined });
  const l = await makeListing(seller.id, { rubric: 'transfer', title: 'Cabinet à céder', details: { chairs: 2, reason: 'health', priceVisible: true }, publishedAt: new Date() });
  await db.insert(savedSearches).values({ userId: buyer.id, name: 'Cessions', rubric: 'transfer', filters: {}, lastRunAt: new Date(Date.now() - 48 * H) } as typeof savedSearches.$inferInsert);
  await buyer.post(`/api/favorites/${l.id}`);
  const { body } = await buyer.post(`/api/transfer/listings/${l.id}/access`, { message: 'Chirurgien-dentiste, projet d’installation à Casablanca.', acceptNda: true, ndaVersion: NDA_VERSION });
  await sales.post(`/api/admin/transfer/access-requests/${body.id}`, { decision: 'prequalify' }).expect(200);
  devOutbox.length = 0;
  await runAlerts(db);
  const fiche = `/api/transfer/listings/${l.slug}`;
  const vues: [string, unknown][] = [['e-mails', devOutbox]];
  for (const url of [fiche, '/api/transfer/listings', '/api/search?q=cabinet', '/api/seo/sitemap', '/api/transfer/sitemap', '/api/account/favorites', '/api/favorites', '/api/transfer/my-requests', '/api/notifications', '/api/promotions/featured'])
    for (const ag of [buyer, await registeredAgent({ email: `v${vues.length}@example.ma` })]) vues.push([url, (await ag.get(url)).body]);
  expect(vues.filter(([, v]) => /health|"reason"|"saleReason"/.test(JSON.stringify(v))).map(([u]) => u)).toEqual([]);
  expect(vues.find(([u]) => u === fiche)![1]).toMatchObject({ details: { chairs: 2, priceVisible: true } });
  // Le cédant et l'équipe le lisent toujours
  expect((await seller.get(fiche)).body.details.reason).toBe('health');
  const dossier = () => buyer.get(`/api/transfer/listings/${l.id}/documents`);
  expect((await dossier()).status).toBe(403);
  await seller.post(`/api/transfer/my-listings/${l.id}/access-requests/${body.id}`, { decision: 'approve' }).expect(200);
  await flushOutbox();
  expect((await dossier()).body).toMatchObject({ role: 'viewer', saleReason: 'health' });
});

describe('codes promo et ventes flash : deux personnes modifient en même temps', () => {
  const promo = { code: 'RENTREE', kind: 'percent', value: 10 };
  it('code promo : 409 PROMO_CHANGED, rien d’écrasé ; sans revision, comme avant', async () => {
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    const cree = (await boss.post('/api/admin/supply/promos', promo)).body;
    expect(cree.revision).toBe(1);
    const url = `/api/admin/supply/promos/${cree.id}`;
    expect((await send(boss, 'put', url, { ...promo, value: 20, revision: 1 })).body).toMatchObject({ value: 20, revision: 2 });
    const tard = await send(boss, 'put', url, { ...promo, value: 30, revision: 1 });
    expect([tard.status, tard.body.code]).toEqual([409, 'PROMO_CHANGED']);
    expect((await send(boss, 'put', url, { ...promo, value: 40 })).body).toMatchObject({ value: 40, revision: 3 });
    // Un client utilise le code : l'équipe n'est pas gênée
    await db.update(supplyPromoCodes).set({ usedCount: 1 });
    await send(boss, 'put', url, { ...promo, value: 50, revision: 3 }).expect(200);
    expect((await send(boss, 'put', `/api/admin/supply/promos/${inconnu}`, { ...promo, revision: 1 })).status).toBe(404);
  });

  it('vente flash : 409 FLASH_SALE_CHANGED, liste de produits comprise, même pendant l’autre écriture', async () => {
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    const [p] = await db.insert(supplyProducts).values({ name: 'Gants', slug: 'gants', description: '' } as typeof supplyProducts.$inferInsert).returning();
    const corps = (over: object = {}) => ({ name: 'Semaine gants', discountPercent: 10, startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 24 * H).toISOString(), productIds: [p!.id], ...over });
    const cree = (await boss.post('/api/admin/supply/flash-sales', corps())).body;
    const url = `/api/admin/supply/flash-sales/${cree.id}`;
    expect((await send(boss, 'put', url, corps({ discountPercent: 20, revision: 1 }))).body).toMatchObject({ discountPercent: 20, revision: 2 });
    const r = await during(
      (tx) => tx.update(supplyFlashSales).set({ discountPercent: 30, revision: 3 }).where(eq(supplyFlashSales.id, cree.id)),
      () => send(boss, 'put', url, corps({ discountPercent: 40, revision: 2 })).then((x) => x),
    );
    expect([r.status, r.body.code]).toEqual([409, 'FLASH_SALE_CHANGED']);
    expect((await boss.get('/api/admin/supply/flash-sales')).body.items[0]).toMatchObject({ discountPercent: 30, revision: 3 });
  });
});

describe('céder son cabinet : au nom de qui', () => {
  const corps = { rubric: 'transfer', type: 'cession_cabinet', city: 'Rabat', message: 'Je souhaite céder.', data: { transaction: 'full_sale', organizationName: 'Faux nom', onBehalfOf: 'organization' } };
  const data = async (reference: string) => (await db.select().from(leads).where(eq(leads.reference, reference)))[0]!.data as Record<string, unknown>;
  it('structure vérifiée et nommée pour l’équipe ; en son nom ; absent, comme avant ; structure d’un autre refusée', async () => {
    const dr = await account('cedant@example.ma', { organizationName: 'Cabinet Agdal' });
    const [m] = await db.select().from(memberships).where(eq(memberships.userId, dr.id));
    const envoi = (body: object, ag: Ag = dr) => ag.post('/api/leads', { ...corps, ...body });
    const r = await envoi({ organizationId: m!.organizationId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await data(r.body.reference)).toEqual({ transaction: 'full_sale', onBehalfOf: 'organization', organizationId: m!.organizationId, organizationName: 'Cabinet Agdal' });
    expect(await data((await envoi({ organizationId: null })).body.reference)).toEqual({ transaction: 'full_sale', onBehalfOf: 'self' });
    // Nom envoyé par le navigateur : jamais présenté à l'équipe comme vérifié
    expect(await data((await envoi({})).body.reference)).toEqual({ transaction: 'full_sale' });
    const tiers = await registeredAgent({ email: 'tiers@example.ma' });
    expect((await envoi({ organizationId: m!.organizationId }, tiers)).status).toBe(403);
    expect((await dr.post('/api/leads', { rubric: 'finance', type: 'demande_financement', organizationId: null })).status).toBe(400);
  });
});

describe('bon de laboratoire : pièces que je peux retirer', () => {
  it('removable suit la règle du retrait : son côté, bon ni livré ni annulé', async () => {
    const dr = await account('dentiste@example.ma');
    const labo = await account('labo@example.ma', { accountType: 'lab', organizationName: 'Labo Atlas' });
    await flushOutbox();
    const [org] = await db.select().from(organizations).where(eq(organizations.name, 'Labo Atlas'));
    const [o] = await db.insert(labOrders).values({ reference: 'BT-1', labOrganizationId: org!.id, dentistId: dr.id, patientRef: 'AB-0142', workType: 'couronne' }).returning();
    await enqueueTuples(db, { writes: [{ user: orgRef(org!.id), relation: 'lab', object: `lab_order:${o!.id}` }] });
    await flushOutbox();
    const doc = (filename: string, uploadedById: string) => ({ contextType: 'lab_order', contextId: o!.id, storageKey: filename, filename, mime: 'application/pdf', sizeBytes: 1, sha256: filename, uploadedById });
    await db.insert(documents).values([doc('cabinet.pdf', dr.id), doc('labo.pdf', labo.id)]);
    const vu = async (ag: Ag) => Object.fromEntries((await ag.get(`/api/lab/orders/${o!.id}`)).body.files.map((f: { filename: string; removable: boolean }) => [f.filename, f.removable]));
    expect(await vu(dr)).toEqual({ 'cabinet.pdf': true, 'labo.pdf': false });
    expect(await vu(labo)).toEqual({ 'cabinet.pdf': false, 'labo.pdf': true });
    expect(JSON.stringify((await dr.get(`/api/lab/orders/${o!.id}`)).body.files)).not.toContain('uploadedById');
    await db.update(labOrders).set({ status: 'delivered' });
    expect(await vu(dr)).toEqual({ 'cabinet.pdf': false, 'labo.pdf': false });
  });
});

describe('fiche professionnelle : modération de la version affichée', () => {
  it('fiche ou photos changées depuis l’affichage : 409 PROFILE_CHANGED ; à jour, ou ancien admin : décidée', async () => {
    const pro = await account('archi@example.ma');
    const { id } = (await pro.post('/api/pros/me/profiles', { organizationName: 'Atelier Concept', rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', description: 'Conception de cabinets dentaires conformes et ergonomiques.', services: ['space_planning'], cities: ['Rabat'], priceMinMad: 1500, priceMaxMad: 4000, priceUnit: 'per_m2', yearsExperience: 10 })).body;
    const photos = `/api/pros/me/profiles/${id}/photos`;
    const photo = async () => pro.a.post(photos).set('X-CSRF-Token', pro.csrf).attach('photos', await jpeg(), 'p.jpg').expect(201);
    const { items } = (await photo()).body;
    await pro.post(`/api/pros/me/profiles/${id}/submit`).expect(200);
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const vue = async () => (await mod.get('/api/admin/designbuild/profiles?status=pending')).body.items[0].updatedAt as string;
    const decider = (body: object) => mod.post(`/api/admin/designbuild/profiles/${id}/moderate`, { decision: 'approve', ...body });
    const refus = async (updatedAt: string) => {
      const r = await decider({ updatedAt });
      expect([r.status, r.body.code]).toEqual([409, 'PROFILE_CHANGED']);
    };
    let lu = await vue();
    await photo();
    await refus(lu);
    lu = await vue();
    await pro.send('delete', `${photos}/${items[0].id}`).expect(204);
    await refus(lu);
    lu = await vue();
    await send(pro, 'patch', `/api/pros/me/profiles/${id}`, { headline: 'Cabinets dentaires et médicaux' }).expect(200);
    await refus(lu);
    await decider({ updatedAt: await vue() }).expect(200);
    await decider({ decision: 'suspend', reason: 'Vérification.' }).expect(200);
  });
});

describe('champs vidés et prix', () => {
  it('emploi : null vide un champ facultatif ; un champ indispensable reste exigé', async () => {
    const dr = await account('employeur@example.ma');
    const l = await makeListing(dr.id, { rubric: 'career', status: 'draft', district: 'Agdal', price: 9000, details: { experienceLevel: 'junior', schedule: 'full_time', salaryPeriod: 'month', salaryMax: 12_000, startDate: '2027-01-04', endDate: '2027-06-30', daysPerWeek: 5 } });
    const url = `/api/career/my-jobs/${l.id}`;
    const r = await send(dr, 'patch', url, { district: null, price: null, details: { salaryMax: null, startDate: null, endDate: null, daysPerWeek: null } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const u = await reload(l.id);
    expect([u.district, u.price, u.details]).toEqual([null, null, { experienceLevel: 'junior', schedule: 'full_time', salaryPeriod: 'month' }]);
    for (const body of [{ title: null }, { city: null }, { tags: null }, { details: { schedule: null } }, { details: { salaryVisible: null } }]) expect((await send(dr, 'patch', url, body)).status, JSON.stringify(body)).toBe(400);
  });

  it('immobilier : un prix envoyé avec une unité vidée est refusé sur le champ', async () => {
    const o = await account('proprio@example.ma');
    const l = await makeListing(o.id);
    const r = await send(o, 'patch', `/api/immo/my-listings/${l.id}`, { price: 15_000, priceUnit: null });
    expect([r.status, r.body.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(JSON.stringify(r.body.details)).toContain('priceUnit');
    expect((await reload(l.id)).price).toBe(10_000);
  });
});

it('modification sans aucun champ : 400, jamais 500 (six routes)', async () => {
  const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
  const dr = await account('dr@example.ma');
  const [alerte] = await db.insert(savedSearches).values({ userId: dr.id, name: 'Rabat', rubric: 'immo', filters: {} } as typeof savedSearches.$inferInsert).returning();
  const [pub] = await db.insert(adCampaigns).values({ advertiserName: 'Pub', placement: 'home', title: 'T', href: 'https://exemple.ma', startsAt: new Date(), endsAt: new Date(Date.now() + H) }).returning();
  const [etiquette] = await db.insert(crmLabels).values({ name: 'VIP', color: 'blue' }).returning();
  const [ec] = await db.select().from(equipCategories).limit(1);
  const [fauteuil] = await db.insert(products).values({ name: 'Fauteuil', slug: 'fauteuil', description: '', categoryId: ec!.id, sku: 'F-1' } as typeof products.$inferInsert).returning();
  const [gants] = await db.insert(supplyProducts).values({ name: 'Gants', slug: 'gants', description: '' } as typeof supplyProducts.$inferInsert).returning();
  const routes: [Ag, string][] = [
    [dr, '/api/account/profile'],
    [dr, `/api/alerts/${alerte!.id}`],
    [boss, `/api/admin/ads/${pub!.id}`],
    [boss, `/api/admin/crm-labels/${etiquette!.id}`],
    [boss, `/api/admin/equip/products/${fauteuil!.id}`],
    [boss, `/api/admin/supply/products/${gants!.id}`],
  ];
  for (const [ag, url] of routes) expect([url, (await send(ag, 'patch', url, {})).status]).toEqual([url, 400]);
  // Seules les étiquettes de recherche changent : accepté
  expect((await send(boss, 'patch', `/api/admin/supply/products/${gants!.id}`, { tags: [] })).status).toBe(200);
});

it('textes du site (F2 et F3, suites) : toutes les clés sont modifiables dans l’admin', () => {
  const cles = [
    'vide.non_actualise',
    ...['au_nom_de_qui', 'en_mon_nom', 'consequence_structure', 'consequence_moi', 'consequence_generale', 'choisissez_au_nom_de_qui'].map((k) => `form.publication.${k}`),
    'form.immo.brouillon_garde_jusqu_a_deconnexion',
    ...['retirer', 'retirer_nom', 'retirer_question', 'retirer_texte', 'retiree', 'retrait_indisponible'].map((k) => `espace.pieces.${k}`),
    'espace.projets.photo_fiche_en_verification',
    ...['deconnexion_autres_texte', 'deconnexion_autres_titre', 'deconnexion_brouillon_question', 'deconnexion_brouillon_texte', 'deconnexion_echec_texte', 'deconnexion_echec_titre', 'fermer', 'rester_connecte', 'se_reconnecter'].map((k) => `site.commun.${k}`),
    ...['envoi_trop_long', 'saisie_autre_champ', 'saisie_incomplete', 'saisie_retrouvee', 'saisie_retrouvee_accords', 'saisie_retrouvee_fichiers', 'session_avait_expire'].map((k) => `site.commun.${k}`),
    ...['afficher_photo', 'agrandir', 'carrousel', 'choisir_une_photo', 'dezoomer', 'diapositive', 'fermer', 'miniatures', 'nombre_photos', 'plein_ecran', 'plus_photos', 'position', 'precedente', 'suivante', 'voir_toutes', 'zoomer'].map((k) => `site.galerie.${k}`),
    'site.cession.photos_du_cabinet', 'site.cession.photo_d_illustration_du_cabinet_v', 'site.immo.photos_length',
  ];
  // Accords, invitations, équipe et identité vérifiée (lot F3)
  cles.push(
    ...['aucun', 'demande', 'donne_le', 'donner', 'donner_a', 'etat_inconnu', 'general', 'pas_donne', 'professionnels', 'professionnels_aide', 'recharger', 'recharger_echec', 'retire_le', 'retirer', 'retirer_a', 'retirer_question', 'retirer_texte', 'titre', 'tout_retirer', 'tout_retirer_question', 'tout_retirer_texte'].map((k) => `espace.accords.${k}`),
    ...['annuler_invitation', 'annuler_invitation_a', 'annuler_question', 'annuler_texte', 'aucune_invitation', 'aucune_structure', 'aucune_structure_texte', 'email', 'enregistrer', 'envoyer', 'et_recruteur', 'expiree', 'identite_laboratoire', 'identite_praticien', 'identite_question', 'identite_texte', 'invitation_enregistree', 'invitations', 'inviter', 'inviter_aide', 'nom_et_ville', 'nom_structure', 'nommer_recruteur', 'nommer_recruteur_nom', 'recruteur_aide', 'renvoyer', 'renvoyer_a', 'retirer', 'retirer_nom', 'retirer_question', 'retirer_recruteur', 'retirer_recruteur_nom', 'retirer_texte', 'role', 'sous_titre', 'structure_enregistree', 'titre', 'valable', 'verification_en_cours', 'ville', 'vous'].map((k) => `espace.equipe.${k}`),
    ...['equipe'].map((k) => `espace.menu.${k}`),
    ...['identite_verifiee_confirmer', 'identite_verifiee_question', 'identite_verifiee_texte'].map((k) => `espace.profil.${k}`),
    ...['aide', 'aucun', 'relire', 'remplace', 'titre'].map((k) => `form.accord.${k}`),
    ...['au_nom_de_qui', 'choisissez_au_nom_de_qui', 'motif_confidentiel'].map((k) => `form.cession.${k}`),
    ...['professionnels_sans_coordonnees'].map((k) => `form.projet.${k}`),
    ...['intro', 'lien_absent', 'reference', 'titre'].map((k) => `site.accords.${k}`),
    ...['coordonnees_destinataires'].map((k) => `site.equipement.${k}`),
    ...['pas_encore_inscrit'].map((k) => `site.formation.${k}`),
    ...['coordonnees_destinataires'].map((k) => `site.immo.${k}`),
    ...['acceptee', 'accepter', 'changer_de_compte', 'compte', 'creer_un_compte', 'lien_absent', 'meme_adresse', 'ne_pas_rejoindre', 'ouvrir_mon_espace', 'refusee', 'role_et_date', 'texte', 'titre'].map((k) => `site.invitation.${k}`),
  );
  expect(cles.filter((k) => !CONTENT_INDEX.has(k))).toEqual([]);
  expect(CONTENT_INDEX.get('site.commun.saisie_retrouvee_accords')).toMatchObject({ default: 'Vos accords sont à donner de nouveau : ce choix vous appartient.' });
});
