import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { consentTexts, leadConsents, leadEvents, leadRoutingRules, leads, notifications, partners, proProfiles, projectForwards, staffNotifications, users } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

/** Accords de partage par partenaire nommé (A06-1, décision du 24/12/2026). */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const del = (ag: Ag, url: string) => ag.a.delete(url).set('X-CSRF-Token', ag.csrf);
const demande = (over: object = {}) => ({ rubric: 'finance', type: 'demande_financement', city: 'Casablanca', message: `Fauteuil ${Math.random()}`, data: {}, ...over });
const invite = { name: 'Yasmine Alaoui', email: 'yasmine@example.ma', phone: '0661223344' };

/** Deux banques proposées en financement ; un commercial reçoit les demandes. */
async function scene() {
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  await db.insert(leadRoutingRules).values((['finance', 'transfer', 'design'] as const).map((rubric) => ({ rubric, assigneeIds: [sales.id] })));
  const cree = async (body: object) => (await sales.post('/api/admin/partners', body).expect(201)).body.id as string;
  const atlas = await cree({ name: 'Banque Atlas', rubrics: ['finance', 'transfer'] });
  const rif = await cree({ name: 'Leasing du Rif', rubrics: ['finance'] });
  const offre = async (rubric = 'finance') => {
    const { partners: items } = (await (await agent()).get(`/api/consents/partners?rubric=${rubric}`).expect(200)).body as { partners: { id: string; name: string; version: string; text: string }[] };
    const v = (id: string) => items.find((p) => p.id === id)?.version ?? 'a'.repeat(64);
    /** Partenaires cochés, chacun avec l'empreinte lue. */
    const coche = (...ids: string[]) => ({ partnerConsents: ids.map((partnerId) => ({ partnerId, consentVersion: v(partnerId) })) });
    return { partners: items, v, coche };
  };
  const transmettre = (id: string, body: object = {}) => sales.post(`/api/admin/crm/leads/${id}/activities`, { type: 'transferred_to_partner', body: 'Dossier envoyé', ...body });
  return { sales, atlas, rif, offre, transmettre };
}

describe('formulaire', () => {
  it('montre les partenaires actifs de la rubrique et le texte ; la preuve garde le partenaire, le texte exact, la date et l’origine', async () => {
    const s = await scene();
    const o = await s.offre();
    expect(o.partners).toMatchObject([{ id: s.atlas, name: 'Banque Atlas', text: expect.stringContaining('Banque Atlas') }, { id: s.rif, name: 'Leasing du Rif' }]);
    expect((await s.offre('immo')).partners).toEqual([]);
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/leads', demande(o.coche(s.atlas))).expect(201)).body;
    const [c] = await db.select().from(leadConsents);
    expect(c).toMatchObject({ leadId: id, partnerId: s.atlas, partnerName: 'Banque Atlas', textVersion: o.v(s.atlas), origin: 'form', grantedById: await userId('dr.amal@example.ma'), withdrawnAt: null });
    expect((await db.select().from(consentTexts))[0]).toMatchObject({ version: o.v(s.atlas), kind: 'partner_share', body: o.partners[0]!.text });

    expect((await s.transmettre(id, { partnerId: s.rif })).body.code).toBe('NO_PARTNER_CONSENT');
    await s.transmettre(id, { partnerId: s.atlas }).expect(201);
    const [e] = await db.select().from(leadEvents).where(eq(leadEvents.type, 'transferred_to_partner'));
    expect(e!.meta).toMatchObject({ partnerId: s.atlas, partnerName: 'Banque Atlas' });
  });

  it('texte changé, partenaire inactif ou hors rubrique : refusé, aucune demande créée', async () => {
    const s = await scene();
    const o = await s.offre();
    const dr = await registeredAgent();
    const code = async (body: object) => { const r = await dr.post('/api/leads', demande(body)); return [r.status, r.body.code]; };
    expect(await code({ partnerConsents: [{ partnerId: s.atlas, consentVersion: 'a'.repeat(64) }] })).toEqual([409, 'CONSENT_TEXT_CHANGED']);
    expect(await code({ partnerConsents: [{ partnerId: s.atlas }] })).toEqual([400, 'VALIDATION_ERROR']);
    await s.sales.a.patch(`/api/admin/partners/${s.atlas}`).set('X-CSRF-Token', s.sales.csrf).send({ active: false }).expect(200);
    expect(await code(o.coche(s.atlas))).toEqual([400, 'PARTNER_UNAVAILABLE']);
    expect(await code({ rubric: 'transfer', type: 'cession_cabinet', ...o.coche(s.rif) })).toEqual([400, 'PARTNER_UNAVAILABLE']);
    expect(await db.select().from(leads)).toEqual([]);
  });

  it('ancien site (accord général) : demande acceptée, mais plus aucune transmission', async () => {
    const s = await scene();
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/leads', demande({ partnerConsent: true })).expect(201)).body;
    expect((await s.transmettre(id)).body.code).toBe('NO_PARTNER_CONSENT');
    expect((await s.sales.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'transferred' })).body.code).toBe('NO_PARTNER_CONSENT');
    expect((await s.sales.get(`/api/admin/crm/leads/${id}`)).body).toMatchObject({ partnerConsentAt: expect.any(String), consents: [] });
  });

  it('ancien admin, sans nommer le partenaire : accepté s’il n’y en a qu’un, sinon il faut le dire', async () => {
    const s = await scene();
    const o = await s.offre();
    const dr = await registeredAgent();
    const creer = async (partnerIds: string[]) => (await dr.post('/api/leads', demande(o.coche(...partnerIds))).expect(201)).body.id as string;
    const [un, deux] = [await creer([s.atlas]), await creer([s.atlas, s.rif])];
    const etape = (id: string, over = {}) => s.sales.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'transferred', ...over });
    await etape(un).expect(200);
    expect((await etape(deux)).body.code).toBe('PARTNER_REQUIRED');
    await etape(deux, { partnerId: s.rif }).expect(200);
  });

  it('demande renvoyée : le dernier choix compte, partenaire par partenaire', async () => {
    const s = await scene();
    const o = await s.offre();
    const dr = await registeredAgent();
    const corps = demande();
    const envoi = async (partnerIds: string[]) => (await dr.post('/api/leads', { ...corps, ...o.coche(...partnerIds) }).expect(201)).body.id as string;
    const id = await envoi([s.atlas]);
    expect(await envoi([s.rif])).toBe(id);
    const etat = await db.select().from(leadConsents).orderBy(leadConsents.partnerName);
    expect(etat.map((c) => [c.partnerName, c.withdrawnAt !== null])).toEqual([['Banque Atlas', true], ['Leasing du Rif', false]]);
  });
});

describe('retrait et demande d’accord', () => {
  it('espace client : retrait immédiat, équipe prévenue si c’était transmis ; nouvel accord seulement s’il est proposé', async () => {
    const s = await scene();
    const o = await s.offre();
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/leads', demande({ ...o.coche(s.atlas), partnerConsent: true }))).body;
    await s.transmettre(id).expect(201);
    const url = `/api/leads/mine/${id}/consents`;
    expect((await dr.get(`/api/leads/mine/${id}`)).body).toMatchObject({ consents: [{ partnerId: s.atlas, partnerName: 'Banque Atlas', withdrawnAt: null }], consentRequests: [], generalConsentAt: expect.any(String) });
    const autre = await registeredAgent({ email: 'autre@example.ma' });
    expect((await del(autre, `${url}/${s.atlas}`)).status).toBe(404);

    await del(dr, `${url}/${s.atlas}`).expect(204);
    await del(dr, `${url}/${s.atlas}`).expect(204);
    expect((await s.transmettre(id, { partnerId: s.atlas })).body.code).toBe('NO_PARTNER_CONSENT');
    const alertes = await db.select().from(staffNotifications).where(sql`${staffNotifications.payload}->>'kind' = 'consent_withdrawn'`);
    expect(alertes).toHaveLength(1);
    expect(alertes[0]!.payload).toMatchObject({ leadId: id, partnerId: s.atlas });

    const accord = (partnerId: string) => dr.post(url, { partnerId, consentVersion: o.v(partnerId) });
    await accord(s.atlas).expect(204);
    expect(await db.select().from(leadConsents)).toHaveLength(2);
    expect((await db.select().from(leadConsents).where(sql`${leadConsents.withdrawnAt} is null`))[0]!.origin).toBe('space');
    // Tout retirer : l'ancien accord général aussi, sa date reste dans l'historique
    await del(dr, url).expect(204);
    expect((await db.select().from(leads))[0]!.partnerConsentAt).toBeNull();
    expect((await db.select().from(leadEvents)).map((e) => e.meta)).toContainEqual(expect.objectContaining({ kind: 'consent_withdrawn', generalConsentAt: expect.any(String) }));
  });

  it('partenaire ajouté plus tard : l’équipe demande, le client accepte ; une demande par jour', async () => {
    const s = await scene();
    const dr = await registeredAgent();
    const { id } = (await dr.post('/api/leads', demande())).body;
    const cih = (await s.sales.post('/api/admin/partners', { name: 'Banque Nord', rubrics: [] }).expect(201)).body.id as string;
    const o = await s.offre();
    expect((await dr.post(`/api/leads/mine/${id}/consents`, { partnerId: cih, consentVersion: o.v(cih) })).body.code).toBe('PARTNER_UNAVAILABLE');
    devOutbox.length = 0;
    const demander = () => s.sales.post(`/api/admin/crm/leads/${id}/consent-requests`, { partnerId: cih });
    await demander().expect(202);
    expect((await demander()).body.code).toBe('ALREADY_REQUESTED');
    expect(devOutbox.filter((m) => m.to === 'dr.amal@example.ma' && m.tag === 'consent_request')).toHaveLength(1);
    const [lu] = (await dr.get(`/api/leads/mine/${id}`)).body.consentRequests;
    expect(lu).toMatchObject({ partnerId: cih, partnerName: 'Banque Nord', text: expect.stringContaining('Banque Nord') });
    await dr.post(`/api/leads/mine/${id}/consents`, { partnerId: cih, consentVersion: lu.version }).expect(204);
    expect((await dr.get(`/api/leads/mine/${id}`)).body.consentRequests).toEqual([]);
    expect(await db.select().from(notifications).where(eq(notifications.type, 'lead.consent_given'))).toHaveLength(1);
    await s.transmettre(id, { partnerId: cih }).expect(201);
  });

  it('visiteur sans compte : lien signé de l’accusé de réception, sans connexion ; un lien altéré ou périmé ne donne rien', async () => {
    const s = await scene();
    const o = await s.offre('transfer');
    devOutbox.length = 0;
    const v = await agent();
    await v.post('/api/leads', { rubric: 'transfer', type: 'cession_cabinet', city: 'Rabat', message: 'Je cède.', ...invite, ...o.coche(s.atlas) }).expect(201);
    const mail = devOutbox.find((m) => m.tag === 'guest_lead_ack')!;
    const token = /\/accords#([A-Za-z0-9_.-]+)/.exec(mail.html)![1]!;
    const vue = (await v.post('/api/consents/link/view', { token }).expect(200)).body;
    expect(vue).toMatchObject({ consents: [{ partnerId: s.atlas, withdrawnAt: null, offer: null }] });
    expect(JSON.stringify(vue)).not.toMatch(/Yasmine|yasmine|0661223344|Je cède/);
    expect((await v.post('/api/consents/link/view', { token: `${token.slice(0, -2)}xx` })).body.code).toBe('LINK_INVALID');
    await v.post('/api/consents/link/withdraw', { token, partnerId: s.atlas }).expect(204);
    const [c] = await db.select().from(leadConsents);
    expect(c!.withdrawnAt).toBeInstanceOf(Date);
    expect((await v.post('/api/consents/link/view', { token })).body.consents[0].offer.version).toBe(o.v(s.atlas));
    await v.post('/api/consents/link/grant', { token, partnerId: s.atlas, consentVersion: o.v(s.atlas) }).expect(204);
    expect((await db.select().from(leadConsents).where(sql`${leadConsents.withdrawnAt} is null`))[0]).toMatchObject({ origin: 'email_link', grantedById: null });
    // L'adresse de la demande a changé (compte supprimé) : le lien ne vaut plus rien
    await db.update(leads).set({ guestEmail: 'supprime@wisal.invalid' });
    expect((await v.post('/api/consents/link/view', { token })).body.code).toBe('LINK_INVALID');
  });
});

describe('professionnel choisi après la demande (Aménagement, Travaux)', () => {
  async function pro(email = 'archi@example.ma', name = 'Atelier Concept') {
    const p = await registeredAgent({ email });
    const r = await p.post('/api/pros/me/profiles', { organizationName: name, rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] });
    await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, r.body.id));
    await flushOutbox();
    return { ...p, id: r.body.id as string, uid: await userId(email) };
  }
  const brief = (over: object = {}) => ({ rubric: 'design', city: 'Casablanca', message: 'Appelez-moi au 0612345678.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, ...over });

  it('transmis sans rien de personnel ; ouvert quand le client accepte ce professionnel ; refermé au retrait', async () => {
    const s = await scene();
    const [p, q] = [await pro(), await pro('btp@example.ma', 'Studio Deux')];
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    // Un accord général ancien n'ouvre rien
    const { id } = (await dr.post('/api/projects', brief({ partnerConsent: true })).expect(201)).body;
    devOutbox.length = 0;
    await s.sales.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [p.id, q.id] }).expect(201);
    expect(devOutbox.filter((m) => m.tag === 'consent_request' && m.to === 'dr@example.ma')).toHaveLength(1);
    const forward = async (profileId: string) => (await db.select().from(projectForwards).where(eq(projectForwards.profileId, profileId)))[0]!.id;
    const vu = async (ag: Ag, f: string) => { const { contact, message } = (await ag.get(`/api/pros/me/requests/${f}`).expect(200)).body; return [contact?.email ?? null, message]; };
    const [fp, fq] = [await forward(p.id), await forward(q.id)];
    expect(await vu(p, fp)).toEqual([null, null]);

    const mien = (await dr.get(`/api/projects/mine/${id}`)).body;
    expect(mien.professionals).toEqual([{ forwardId: fp, name: 'Atelier Concept', slug: expect.any(String), consentAt: null, consent: expect.objectContaining({ name: 'Atelier Concept' }), canConsent: true }, { forwardId: fq, name: 'Studio Deux', slug: expect.any(String), consentAt: null, consent: expect.objectContaining({ name: 'Studio Deux' }), canConsent: true }]);
    const url = `/api/projects/mine/${id}/professionals/${fp}/consent`;
    await dr.post(url, { consentVersion: mien.professionals[0].consent.version }).expect(204);
    expect(await vu(p, fp)).toEqual(['dr@example.ma', 'Appelez-moi au 0612345678.']);
    expect(await vu(q, fq)).toEqual([null, null]);
    expect(await db.select().from(notifications).where(and(eq(notifications.userId, p.uid), eq(notifications.type, 'project.contact_opened')))).toHaveLength(1);

    await del(dr, url).expect(204);
    expect(await vu(p, fp)).toEqual([null, null]);
    // Accepté après la transmission : il a pu lire les coordonnées, l'équipe le prévient aussi (K3)
    expect(await db.select().from(staffNotifications).where(sql`${staffNotifications.payload}->>'kind' = 'consent_withdrawn'`)).toHaveLength(1);
    // Un professionnel accepté ne devient pas un partenaire proposé dans les formulaires
    expect((await s.offre('design')).partners).toEqual([]);
    expect((await db.select().from(partners).where(eq(partners.name, 'Atelier Concept')))[0]!.rubrics).toEqual([]);
  });

  it('professionnel souhaité et accepté dès le formulaire : ouvert à la transmission', async () => {
    const s = await scene();
    const p = await pro();
    const { version } = (await (await agent()).get(`/api/consents/professionals?profileId=${p.id}`).expect(200)).body.items[0];
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    const { id } = (await dr.post('/api/projects', brief({ wishedProfileIds: [p.id], professionalConsents: [{ profileId: p.id, consentVersion: version }] })).expect(201)).body;
    await s.sales.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [p.id] }).expect(201);
    const [f] = await db.select().from(projectForwards);
    expect((await p.get(`/api/pros/me/requests/${f!.id}`)).body.contact.email).toBe('dr@example.ma');
    expect((await dr.post('/api/projects', brief({ message: 'Autre', professionalConsents: [{ profileId: p.id, consentVersion: version }] }))).status).toBe(400);
  });
});

it('retrait après une transmission, par l’étape ou par l’activité : l’équipe est chargée une fois de prévenir ce partenaire (A22, K3)', async () => {
  const s = await scene();
  const o = await s.offre();
  const dr = await registeredAgent();
  const { id } = (await dr.post('/api/leads', demande(o.coche(s.atlas, s.rif))).expect(201)).body;
  const url = `/api/leads/mine/${id}/consents`;
  const alertes = async () => (await db.select().from(staffNotifications).where(sql`${staffNotifications.payload}->>'kind' = 'consent_withdrawn'`)).map((n) => (n.payload as { partnerId: string }).partnerId);
  await s.sales.post(`/api/admin/crm/leads/${id}/stage`, { stage: 'transferred', partnerId: s.atlas }).expect(200);
  // Jamais transmis à ce partenaire : personne à prévenir
  await del(dr, `${url}/${s.rif}`).expect(204);
  expect(await alertes()).toEqual([]);
  await s.transmettre(id, { partnerId: s.atlas }).expect(201);
  await del(dr, `${url}/${s.atlas}`).expect(204);
  expect(await alertes()).toEqual([s.atlas]);
  // Accord redonné puis retiré sans nouvelle transmission : déjà prévenu
  await dr.post(url, { partnerId: s.atlas, consentVersion: o.v(s.atlas) }).expect(204);
  await del(dr, `${url}/${s.atlas}`).expect(204);
  expect(await alertes()).toEqual([s.atlas]);
});

it('demander un accord à un client sans adresse utilisable : refus clair, aucune trace', async () => {
  const s = await scene();
  const v = await agent();
  await v.post('/api/leads', { rubric: 'transfer', type: 'cession_cabinet', city: 'Rabat', message: 'Je cède.', ...invite }).expect(201);
  // Adresse effacée avec le compte
  const [lead] = await db.update(leads).set({ guestEmail: 'supprime-1@wisal.invalid' }).returning();
  const demander = () => s.sales.post(`/api/admin/crm/leads/${lead!.id}/consent-requests`, { partnerId: s.atlas });
  for (let i = 0; i < 2; i++) {
    const r = await demander();
    expect([r.status, r.body.code]).toEqual([409, 'NO_CLIENT_EMAIL']);
  }
  expect(await db.select().from(leadEvents).where(sql`${leadEvents.meta}->>'kind' = 'consent_requested'`)).toEqual([]);
});

it('lier un partenaire à une structure : un commercial la cherche par nom ou ville, sans rien lire d’autre', async () => {
  const s = await scene();
  await registeredAgent({ organizationName: 'Cabinet Agdal', city: 'Rabat' });
  const chercher = (ag: Ag, q: string) => ag.get(`/api/admin/partners/organizations?q=${encodeURIComponent(q)}`);
  for (const q of ['agdal', 'Rabat']) expect((await chercher(s.sales as Ag, q).expect(200)).body.items).toEqual([{ id: expect.any(String), name: 'Cabinet Agdal', city: 'Rabat' }]);
  expect((await chercher(s.sales as Ag, 'a')).status).toBe(400);
  const redac = await staffAgent('r@wisal.ma', 'editor');
  expect((await chercher(redac as Ag, 'agdal')).status).toBe(403);
});

it('partenaires : nom unique, réservé aux commerciaux ; compte supprimé : accords retirés, export complet avant', async () => {
  const s = await scene();
  expect((await s.sales.post('/api/admin/partners', { name: 'banque atlas', rubrics: [] })).body.code).toBe('PARTNER_EXISTS');
  const redac = await staffAgent('r@wisal.ma', 'editor');
  expect((await redac.get('/api/admin/partners')).status).toBe(403);
  expect((await s.sales.get('/api/admin/partners')).body.items.map((p: { name: string }) => p.name)).toEqual(['Banque Atlas', 'Leasing du Rif']);
  const o = await s.offre();
  const dr = await registeredAgent();
  await dr.post('/api/leads', demande(o.coche(s.atlas))).expect(201);
  expect((await dr.get('/api/account/export')).body.requests[0].consents).toMatchObject([{ partnerName: 'Banque Atlas' }]);
  await del(dr, '/api/account').send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);
  expect((await db.select().from(leadConsents))[0]!.withdrawnAt).toBeInstanceOf(Date);
});
