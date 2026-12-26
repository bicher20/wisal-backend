import { and, eq, inArray, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { compterFautives, refuserFautives, REGLES_DURCISSEMENT } from '../src/db/durcissement.js';
import { auditLogs, automationSends, candidateProfiles, cmsPages, creditPackOrders, documents, jobApplications, labOrders, labProfiles, leadEvents, leads, leadStages, listings, notifications, organizations, payments, supplyFlashSales, supplyPromoCodes, users } from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
import { runRule } from '../src/modules/automations/automations.service.js';
import { storeDocument } from '../src/modules/documents/documents.service.js';
import { createLead } from '../src/modules/leads/leads.service.js';
import { storage } from '../src/shared/storage/storage.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Comptes, demandes et promotions : suites sans migration (lot B5, étape 3). */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const put = (ag: Ag, url: string, body: object) => ag.a.put(url).set('X-CSRF-Token', ag.csrf).send(body);
const remove = (ag: Ag) => ag.a.delete('/api/account').set('X-CSRF-Token', ag.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' });
const D = 86_400_000;
const lead = (over: Record<string, unknown> = {}) => ({ rubric: 'finance' as const, type: 'demande_financement', message: `Demande ${Math.random()}`, data: {}, source: {}, partnerConsent: false, ...over });
const annonce = (ownerId: string, slug: string, over: object = {}) => ({ rubric: 'immo' as const, transaction: 'rent', category: 'medical_floor', status: 'published' as const, title: `Annonce ${slug}`, slug, description: 'd', city: 'Rabat', ownerId, publishedAt: new Date(), expiresAt: new Date(Date.now() + 10 * D), ...over });
const pdf = (n: string) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n% ${n}\n%%EOF`);

describe('droit commercial retiré : les demandes ouvertes sont libérées', () => {
  async function equipe() {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const a = await staffAgent('a@wisal.ma', 'sales');
    await registeredAgent();
    const l = await createLead(db, await userId('dr.amal@example.ma'), lead());
    await db.update(leads).set({ assigneeId: a.id }).where(eq(leads.id, l.id));
    const assignee = async () => (await db.select().from(leads).where(eq(leads.id, l.id)))[0]!.assigneeId;
    const role = async (key: string) => (await admin.post('/api/admin/roles', { key, name: `Rôle ${key}`, relations: ['sales'] })).body.id as string;
    const acces = (relations: string[], roleIds: string[]) => put(admin, `/api/admin/staff/${a.id}/access`, { relations, roleIds }).then((r) => expect(r.status).toBe(204));
    return { admin, a, l, assignee, role, acces };
  }

  it('gardées tant qu’un autre accès donne le droit ; libérées avec une trace quand le dernier disparaît, par la personne ou par le rôle', async () => {
    const { admin, a, l, assignee, role, acces } = await equipe();
    const r = await role('commercial');
    await acces(['staff'], [r]);
    expect(await assignee()).toBe(a.id);
    await put(admin, `/api/admin/roles/${r}`, { key: 'commercial', name: 'Rôle commercial', relations: ['editor'] }).then((x) => expect(x.status).toBe(200));
    expect(await assignee()).toBeNull();
    const events = await db.select().from(leadEvents).where(and(eq(leadEvents.leadId, l.id), eq(leadEvents.type, 'assigned')));
    expect(events.at(-1)!.meta).toMatchObject({ from: a.id, to: null, reason: 'access_removed' });

    await acces(['sales'], []);
    await db.update(leads).set({ assigneeId: a.id }).where(eq(leads.id, l.id));
    await acces(['editor'], []);
    expect(await assignee()).toBeNull();
  });

  it('deux retraits simultanés (la personne, le rôle) ne laissent pas la demande à quelqu’un sans droit', async () => {
    const { admin, a, assignee, role, acces } = await equipe();
    const [r1, r2] = [await role('un'), await role('deux')];
    await acces(['staff'], [r1, r2]);
    const { updateStaffAccess, upsertRole } = await import('../src/modules/admin/admin.service.js');
    await during(
      (tx) => updateStaffAccess(tx as never, a.id, { relations: ['staff'], roleIds: [r2] }, admin.id),
      () => upsertRole(db, { key: 'deux', name: 'Rôle deux', relations: ['editor'] }, admin.id, r2),
    );
    expect(await assignee()).toBeNull();
  });
});

it('contact d’annonce renvoyé : une notification et un contact comptés ; une autre personne en ajoute', async () => {
  await registeredAgent({ email: 'proprio@example.ma' });
  const ownerId = await userId('proprio@example.ma');
  const [l] = await db.insert(listings).values(annonce(ownerId, 'a')).returning();
  const etat = async () => [(await db.select().from(notifications).where(and(eq(notifications.userId, ownerId), eq(notifications.type, 'listing.contact')))).length, (await db.select().from(listings).where(eq(listings.id, l!.id)))[0]!.contactsCount];
  const dr = await registeredAgent();
  const contact = (ag: Ag, message: string) => ag.post(`/api/immo/listings/${l!.id}/contact`, { message });
  await contact(dr, 'Bonjour, le local est-il toujours disponible ?').expect(201);
  await contact(dr, 'Je peux visiter samedi matin si possible.').expect(201);
  expect(await etat()).toEqual([1, 1]);
  await contact(await registeredAgent({ email: 'dr.nora@example.ma' }), 'Bonjour, le local est-il toujours disponible ?').expect(201);
  expect(await etat()).toEqual([2, 2]);
});

describe('automatisations : les sujets déjà traités ne cachent pas les suivants', () => {
  it('brouillons abandonnés : 1200 déjà relancés, le suivant reçoit son message', async () => {
    await registeredAgent();
    const ownerId = await userId('dr.amal@example.ma');
    const brouillon = (i: number, jours: number) => annonce(ownerId, `b-${i}`, { status: 'draft', createdAt: new Date(Date.now() - jours * D), updatedAt: new Date(Date.now() - jours * D) });
    const traites = await db.insert(listings).values(Array.from({ length: 1200 }, (_, i) => brouillon(i, 5))).returning({ id: listings.id });
    await db.insert(automationSends).values(traites.map((r) => ({ ruleKey: 'draft_abandoned', subjectKey: `brouillon:${r.id}`, status: 'sent' as const, meta: { listingId: r.id } })));
    await db.insert(listings).values(brouillon(1200, 4));
    expect(await runRule(db, 'draft_abandoned')).toMatchObject({ sent: 1 });
    expect(await runRule(db, 'draft_abandoned')).toMatchObject({ sent: 0 });
  });

  it('profils incomplets : 1200 profils complets ne cachent pas l’incomplet', async () => {
    await registeredAgent();
    const [modele] = await db.select().from(users);
    const at = new Date(Date.now() - 20 * D);
    const personne = (i: number) => ({ email: `c${i}@example.ma`, passwordHash: modele!.passwordHash, firstName: 'C', lastName: String(i), phone: '+212600000000', accountType: 'candidate' as const, status: 'active' as const, referralCode: `REF${i}`, createdAt: at });
    const complets = await db.insert(users).values(Array.from({ length: 1200 }, (_, i) => personne(i))).returning({ id: users.id });
    await db.insert(candidateProfiles).values(complets.map((r) => ({ userId: r.id, headline: 'h', profession: 'dental_assistant', experienceLevel: 'confirmed' as const, yearsExperience: 3, city: 'Rabat', cvDocumentId: r.id, skills: ['x'], summary: 's', isStudent: true })));
    await db.insert(users).values(personne(1200));
    expect(await runRule(db, 'profile_incomplete')).toMatchObject({ candidates: 1 });
  });
});

it('brouillon abandonné ou version restaurée depuis un écran périmé : 409, le travail de l’autre est gardé ; sans `base` : comme avant', async () => {
  const a = await staffAgent('redaction@wisal.ma', 'editor');
  const b = await staffAgent('redaction2@wisal.ma', 'editor');
  const cree = await a.post('/api/admin/cms/pages', { type: 'article', slug: 'essai', title: 'Essai', blocks: [] });
  expect(cree.status, JSON.stringify(cree.body)).toBe(201);
  const url = `/api/admin/cms/pages/${cree.body.id}`;
  const lire = async () => (await db.select().from(cmsPages).where(eq(cmsPages.id, cree.body.id)))[0]!;
  const etat = async () => ({ version: (await lire()).version, draftUpdatedAt: (await lire()).draftUpdatedAt?.toISOString() ?? null });
  const abandon = (ag: Ag, q: object) => ag.a.delete(`${url}/draft`).query(q).set('X-CSRF-Token', ag.csrf);
  const perime = await etat();
  await put(a as Ag, `${url}/draft`, { title: 'Travail de A' }).then((r) => expect(r.status).toBe(200));

  const r = await abandon(b as Ag, { version: perime.version });
  expect([r.status, r.body.code]).toEqual([409, 'PAGE_CHANGED']);
  for (const to of ['draft', 'live']) expect((await b.post(`${url}/versions/1/restore?to=${to}`, { base: perime })).status).toBe(409);
  expect((await lire()).draft).toMatchObject({ title: 'Travail de A' });
  // Une base incomplète est refusée, jamais ignorée
  expect((await abandon(b as Ag, { draftUpdatedAt: (await etat()).draftUpdatedAt })).status).toBe(400);

  const frais = await etat();
  expect((await abandon(b as Ag, { version: frais.version, draftUpdatedAt: frais.draftUpdatedAt })).status).toBe(200);
  expect((await lire()).draft).toBeNull();
  expect((await b.post(`${url}/versions/1/restore?to=draft`, { base: await etat() })).status).toBe(200);
  expect((await abandon(a as Ag, {})).status).toBe(200);
  expect((await a.post(`${url}/versions/1/restore`)).status).toBe(200);
});

describe('compte supprimé : pièces, candidatures, coordonnées (A11-4, A04-7)', () => {
  const existe = (key: string) => storage.exists('private', key);

  async function dossier() {
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    const drId = await userId('dr@example.ma');
    await registeredAgent({ email: 'tiers@example.ma' });
    const tiersId = await userId('tiers@example.ma');
    const l = await createLead(db, drId, lead());
    const autre = await createLead(db, tiersId, lead());
    const labOrg = (await db.insert(organizations).values({ type: 'lab', name: 'Labo Atlas' }).returning())[0]!;
    await db.insert(labProfiles).values({ organizationId: labOrg.id, slug: 'atlas', published: true });
    const bon = (reference: string, status: 'delivered' | 'in_production') => ({ reference, status, labOrganizationId: labOrg.id, dentistId: drId, patientRef: 'AB-01', workType: 'couronne' });
    const [fini, enCours] = await db.insert(labOrders).values([bon('LAB-1', 'delivered'), bon('LAB-2', 'in_production')]).returning();
    const [cession] = await db.insert(listings).values(annonce(drId, 'cession', { rubric: 'transfer', transaction: 'full_sale', category: 'general' })).returning();
    const [offre] = await db.insert(listings).values(annonce(tiersId, 'offre', { rubric: 'career', transaction: 'cdi', category: 'dental_assistant' })).returning();
    const piece = async (contextType: string, contextId: string, uploadedById = drId, contenu = `${contextType}${contextId}`) =>
      storeDocument(db, { contextType, contextId, buffer: pdf(contenu), originalName: 'piece.pdf', uploadedById });
    const docs = {
      financement: await piece('lead', l.id),
      cession: await piece('data_room', cession!.id),
      laboFini: await piece('lab_order', fini!.id),
      laboEnCours: await piece('lab_order', enCours!.id),
      cv: await piece('career_application', offre!.id),
      partage: await piece('lead', l.id, drId, 'même fichier'),
      duTiers: await piece('lead', autre.id, tiersId, 'même fichier'),
    };
    await db.insert(jobApplications).values({ listingId: offre!.id, candidateId: drId, status: 'viewed', coverLetter: 'Ma lettre', cvDocumentId: docs.cv.id });
    return { dr, drId, tiersId, l, docs, enCours: enCours!, offre: offre! };
  }
  const restants = async (docs: Record<string, { id: string }>) => {
    const ids = new Set((await db.select({ id: documents.id }).from(documents)).map((d) => d.id));
    return Object.entries(docs).filter(([, d]) => ids.has(d.id)).map(([k]) => k);
  };

  it('pièces effacées, sauf bon en cours et fichier partagé ; candidature effacée, recruteur prévenu sans nom ; coordonnées saisies vidées', async () => {
    const { dr, drId, tiersId, l, docs, enCours, offre } = await dossier();
    expect(docs.partage.storageKey).toBe(docs.duTiers.storageKey);
    await db.update(leads).set({ guestName: 'Dr Amal', guestEmail: 'dr@example.ma', guestPhone: '+212611111111' }).where(eq(leads.id, l.id));
    const [stage] = await db.select().from(leadStages).where(eq(leadStages.key, 'new'));
    await db.insert(leads).values({ reference: 'T-1', rubric: 'immo', type: 'x', stageId: stage!.id, slaDueAt: new Date(), data: {}, source: {}, guestName: 'Dr Amal', guestEmail: 'dr@example.ma', guestPhone: '+212611111111' });

    await remove(dr).expect(204);
    expect(await restants(docs)).toEqual(['laboEnCours', 'duTiers']);
    for (const k of ['financement', 'cession', 'laboFini', 'cv'] as const) expect(await existe(docs[k].storageKey), k).toBe(false);
    expect(await existe(docs.duTiers.storageKey)).toBe(true);
    expect(await existe(docs.laboEnCours.storageKey)).toBe(true);

    expect(await db.select().from(jobApplications)).toEqual([]);
    const [n] = await db.select().from(notifications).where(and(eq(notifications.userId, tiersId), eq(notifications.type, 'career.application_erased')));
    expect(n!.body).toContain(offre.title);
    expect(`${n!.title} ${n!.body}`).not.toMatch(/Amal/);
    const invites = await db.select().from(leads).where(sql`${leads.guestName} is not null or ${leads.guestPhone} is not null or ${leads.guestEmail} = 'dr@example.ma'`);
    expect(invites).toEqual([]);
    expect((await db.select().from(leads).where(eq(leads.reference, 'T-1')))[0]!.guestEmail).toBe(`supprime-${drId}@wisal.invalid`);

    // Fin du bon : ses pièces partent au passage de la nuit
    await db.update(labOrders).set({ status: 'delivered' }).where(eq(labOrders.id, enCours.id));
    await purgeExpiredTrash(db);
    expect(await restants(docs)).toEqual(['duTiers']);
    expect(await existe(docs.laboEnCours.storageKey)).toBe(false);
  });

  it('effacement d’un fichier en échec : le compte est supprimé, le fichier part au passage suivant, une seule fois', async () => {
    const { dr, docs } = await dossier();
    const vrai = storage.delete.bind(storage);
    const panne = vi.spyOn(storage, 'delete').mockImplementation(async (v, k) => {
      if (k === docs.financement.storageKey) throw new Error('disque en lecture seule');
      return vrai(v, k);
    });
    try {
      await remove(dr).expect(204);
    } finally {
      panne.mockRestore();
    }
    expect(await restants(docs)).toEqual(['laboEnCours', 'duTiers']);
    expect([await existe(docs.financement.storageKey), await existe(docs.cv.storageKey)]).toEqual([true, false]);
    await purgeExpiredTrash(db);
    expect(await existe(docs.financement.storageKey)).toBe(false);
    const suivi = vi.spyOn(storage, 'delete');
    await purgeExpiredTrash(db);
    expect(suivi).not.toHaveBeenCalled();
    suivi.mockRestore();
  });

  it('suppression refusée par la base : ni ligne, ni fichier, ni candidature perdus', async () => {
    const { dr, docs } = await dossier();
    const profil = await storeDocument(db, { contextType: 'career_cv', contextId: await userId('dr@example.ma'), buffer: pdf('cv profil'), originalName: 'cv.pdf', uploadedById: await userId('dr@example.ma') });
    await db.insert(candidateProfiles).values({ userId: await userId('dr@example.ma'), headline: 'h', profession: 'dental_assistant', experienceLevel: 'confirmed', yearsExperience: 3, city: 'Rabat', cvDocumentId: profil.id });
    await db.execute(sql`alter table users add constraint essai_echec check (last_name <> 'supprimé') not valid`);
    try {
      expect((await remove(dr)).status).toBe(500);
    } finally {
      await db.execute(sql`alter table users drop constraint essai_echec`);
    }
    expect(await restants({ ...docs, profil })).toHaveLength(8);
    expect(await existe(profil.storageKey)).toBe(true);
    expect(await db.select().from(jobApplications)).toHaveLength(1);
  });

  it('compte supprimé avant cette règle : repris par le passage de la nuit', async () => {
    const { drId, docs } = await dossier();
    await db.update(users).set({ status: 'disabled', deletionRequestedAt: new Date(), email: `supprime-${drId}@wisal.invalid` }).where(eq(users.id, drId));
    await purgeExpiredTrash(db);
    expect(await restants(docs)).toEqual(['laboEnCours', 'duTiers']);
    expect(await db.select().from(jobApplications)).toEqual([]);
  });
});

it('export du compte : bons et messages, projets, documents, échanges avec l’équipe, commandes (A04-7)', async () => {
  const lab = await registeredAgent({ email: 'labo@atlas.ma', accountType: 'lab', organizationName: 'Labo Atlas' });
  const orgId = (await lab.get('/api/auth/me')).body.organizations[0].id as string;
  await db.update(organizations).set({ verificationStatus: 'approved' }).where(eq(organizations.id, orgId));
  await db.insert(labProfiles).values({ organizationId: orgId, slug: 'atlas', workTypes: ['couronne'], materials: ['zircone'], published: true });
  await flushOutbox();
  const dr = await registeredAgent();
  const bon = await dr.post('/api/lab/orders', { labOrganizationId: orgId, patientRef: 'AB-0142', workType: 'couronne', teeth: [16], material: 'zircone', shadeSystem: 'vita_classical', shade: 'A2', dueDate: null, notes: '' });
  await flushOutbox();
  await lab.post(`/api/lab/orders/${bon.body.id}/messages`, { body: 'Teinte à confirmer.' }).expect(201);
  await dr.post('/api/projects', { rubric: 'design', city: 'Casablanca', message: 'Deux fauteuils à aménager.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, partnerConsent: false }).expect(201);
  await storeDocument(db, { contextType: 'lab_order', contextId: bon.body.id, buffer: pdf('x'), originalName: 'empreinte.pdf', uploadedById: await userId('dr.amal@example.ma') });
  const data = (await dr.get('/api/account/export').expect(200)).body;
  expect(data.labOrders).toMatchObject([{ patientRef: 'AB-0142', lab: 'Labo Atlas', messages: [{ fromLab: true, body: 'Teinte à confirmer.' }] }]);
  expect(data.projects).toMatchObject([{ rubric: 'design', message: 'Deux fauteuils à aménager.', quotes: [] }]);
  expect(data.documents).toMatchObject([{ contextType: 'lab_order', filename: 'empreinte.pdf' }]);
  expect(data).toMatchObject({ conversations: [], supplyOrders: [], supplyQuotes: [] });
  expect(JSON.stringify(data.documents)).not.toMatch(/storageKey|sha256/);
  // L'export lit sans rien changer : le message du laboratoire reste « non lu »
  expect((await dr.get('/api/lab/orders?as=dentist')).body.items[0].unreadMessages).toBe(1);
});

describe('avant la migration de durcissement (A08-6)', () => {
  it('code promo : le message suit la règle refusée par la base', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const corps = (over: object = {}) => ({ code: 'RENTREE', kind: 'percent', value: 10, maxUses: 5, ...over });
    const cree = await boss.post('/api/admin/supply/promos', corps());
    expect(cree.status, JSON.stringify(cree.body)).toBe(201);
    await db.update(supplyPromoCodes).set({ usedCount: 3 }).where(eq(supplyPromoCodes.id, cree.body.id));
    const url = `/api/admin/supply/promos/${cree.body.id}`;
    const cap = await put(boss as Ag, url, corps({ maxUses: 2 }));
    expect([cap.status, cap.body.code]).toEqual([400, 'INVALID_PROMO']);
    expect(cap.body.message).toContain('plafond d’utilisations');
    await db.execute(sql`alter table supply_promo_codes add constraint essai_valeur check (value <> 77)`);
    try {
      const r = await put(boss as Ag, url, corps({ value: 77 }));
      expect([r.status, r.body.code]).toEqual([400, 'INVALID_PROMO']);
      expect(r.body.message).not.toContain('plafond');
    } finally {
      await db.execute(sql`alter table supply_promo_codes drop constraint essai_valeur`);
    }
  });

  /** Base d'avant la migration 0061 : sans ses contraintes, remises ensuite. */
  async function sansContraintes(essai: () => Promise<void>) {
    for (const r of REGLES_DURCISSEMENT) await db.execute(sql.raw(`alter table ${r.table} drop constraint ${r.nom}`));
    try {
      await essai();
    } finally {
      await db.delete(supplyFlashSales);
      await db.delete(supplyPromoCodes);
      for (const r of REGLES_DURCISSEMENT) await db.execute(sql.raw(`alter table ${r.table} add constraint ${r.nom} check (${r.regle})`));
    }
  }

  it('la base refuse une ligne hors de chaque règle, et accepte une valeur absente', async () => {
    const debut = new Date();
    const flash = (over: object) => db.insert(supplyFlashSales).values({ name: 'F', discountPercent: 10, startsAt: debut, endsAt: new Date(debut.getTime() + D), ...over });
    const code = (over: object) => db.insert(supplyPromoCodes).values({ code: `C${Math.random()}`, kind: 'percent', value: 10, ...over });
    const refus = (nom: string) => ({ cause: { code: '23514', constraint: nom } });
    for (const v of [0, 91]) await expect(flash({ discountPercent: v })).rejects.toMatchObject(refus('supply_flash_sales_discount_ck'));
    await expect(flash({ endsAt: debut })).rejects.toMatchObject(refus('supply_flash_sales_dates_ck'));
    await expect(code({ value: 0 })).rejects.toMatchObject(refus('supply_promo_codes_value_ck'));
    await expect(code({ value: 91 })).rejects.toMatchObject(refus('supply_promo_codes_percent_ck'));
    await expect(code({ startsAt: debut, expiresAt: debut })).rejects.toMatchObject(refus('supply_promo_codes_dates_ck'));
    await expect(code({ minSubtotalCents: -1 })).rejects.toMatchObject(refus('supply_promo_codes_min_ck'));
    await registeredAgent();
    const moi = await userId('dr.amal@example.ma');
    await expect(db.insert(listings).values(annonce(moi, 'prix', { price: -1 }))).rejects.toMatchObject(refus('listings_price_ck'));
    await expect(db.insert(listings).values(annonce(moi, 'surface', { surfaceM2: -1 }))).rejects.toMatchObject(refus('listings_surface_ck'));
    const pack = (over: object) => db.insert(creditPackOrders).values({ userId: moi, packKey: 'p', label: 'P', credits: 1, priceCents: 0, ...over });
    await expect(pack({ credits: 0 })).rejects.toMatchObject(refus('credit_pack_orders_credits_ck'));
    await expect(pack({ priceCents: -1 })).rejects.toMatchObject(refus('credit_pack_orders_price_ck'));
    await expect(pack({ status: 'inconnu' })).rejects.toMatchObject(refus('credit_pack_orders_status_ck'));
    await expect(db.insert(payments).values({ reference: 'R1', payableType: 'credit_pack', payableId: moi, payerEmail: 'a@example.ma', amountCents: 1, currency: 'EUR', expiresAt: debut })).rejects.toMatchObject(refus('payments_currency_ck'));
    await code({});
    await db.insert(listings).values(annonce(moi, 'sans-prix'));
    await db.delete(supplyPromoCodes);
  });

  it('mise à jour : une ligne fautive l’arrête avant la première instruction, avec sa table, sa règle et son identifiant', async () => {
    await sansContraintes(async () => {
      const [f] = await db.insert(supplyPromoCodes).values({ code: 'TROP', kind: 'percent', value: 95 }).returning();
      await expect(refuserFautives(db)).rejects.toThrow(new RegExp(`supply_promo_codes : 1 ligne.*supply_promo_codes_percent_ck.*${f!.id}`));
      await db.delete(supplyPromoCodes);
      await expect(refuserFautives(db)).resolves.toBeUndefined();
    });
    await expect(refuserFautives(db)).resolves.toBeUndefined();
  });

  it('comptage : chaque règle est lisible, les lignes fautives sont nommées, rien n’est modifié', () => sansContraintes(async () => {
    const saines = await compterFautives(db);
    expect(saines).toHaveLength(REGLES_DURCISSEMENT.length);
    expect(saines.filter((r) => r.fautives)).toEqual([]);
    const debut = new Date();
    const [f] = await db.insert(supplyFlashSales).values({ name: 'Inversée', discountPercent: 95, startsAt: debut, endsAt: new Date(debut.getTime() - D) }).returning();
    await db.insert(supplyPromoCodes).values([{ code: 'TROP', kind: 'percent', value: 95 }, { code: 'FIXE', kind: 'fixed', value: 5000 }]);
    const r = Object.fromEntries((await compterFautives(db)).filter((x) => x.fautives).map((x) => [x.nom, x]));
    expect(Object.keys(r).sort()).toEqual(['supply_flash_sales_dates_ck', 'supply_flash_sales_discount_ck', 'supply_promo_codes_percent_ck']);
    expect(r.supply_flash_sales_dates_ck).toMatchObject({ table: 'supply_flash_sales', fautives: 1, exemples: [f!.id] });
    expect(await db.select().from(auditLogs).where(inArray(auditLogs.targetType, ['supply_flash_sale']))).toEqual([]);
  }));
});
