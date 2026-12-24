import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { consentTexts, emailDeliveries, leadConsents, leadEvents, leadRoutingRules, leads, listings, memberships, notifications, organizationInvitations, organizations, partners, proProfiles, projectForwards, staffNotifications, users } from '../src/db/schema.js';
import type { Queue } from 'bullmq';
import { reconcilierEmails } from '../src/modules/emails/emails.reprise.js';
import { repairDepartedMembers } from '../src/modules/organizations/organizations.members.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { deliverMail, devOutbox, type Mail } from '../src/shared/email/mailer.js';
import { contenuGarde, priorityFor } from '../src/shared/email/policy.js';
import { makeListing } from './annonces.helpers.js';
import { acceptPros, agent, flushOutbox, joinOrg, registeredAgent, resetDb, staffAgent, verrouTenu } from './helpers.js';
import { during } from './simultane.js';

/** Accords et invitations, contrôle A21 du 24/12/2026 (U1 à U9). */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const uid = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const send = (ag: Ag, method: 'patch' | 'put' | 'delete', url: string, body: object = {}) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body);
const invite = { name: 'Yasmine Alaoui', email: 'yasmine@example.ma', phone: '0661223344' };
const demande = (over: object = {}) => ({ rubric: 'finance', type: 'demande_financement', city: 'Casablanca', message: 'Un fauteuil.', data: {}, ...over });
const brief = (over: object = {}) => ({ rubric: 'design', city: 'Casablanca', message: 'Appelez-moi au 0612345678.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, ...over });

async function pro(email: string, name: string) {
  const p = await registeredAgent({ email });
  const { id } = (await p.post('/api/pros/me/profiles', { organizationName: name, rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] })).body as { id: string };
  const [row] = await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, id)).returning();
  await flushOutbox();
  return { ...p, id, orgId: row!.organizationId };
}
const vendeur = async () => {
  const s = await staffAgent('karim@wisal.ma', 'sales');
  await db.insert(leadRoutingRules).values((['finance', 'transfer', 'design'] as const).map((rubric) => ({ rubric, assigneeIds: [s.id] })));
  const partenaire = async (name: string, over: object = {}) => (await s.post('/api/admin/partners', { name, rubrics: ['finance', 'transfer'], ...over }).expect(201)).body.id as string;
  const modifier = (id: string, body: object) => send(s, 'patch', `/api/admin/partners/${id}`, body);
  return { ...s, partenaire, modifier };
};
type Offre = { id: string; name: string; version: string; text: string };
const offres = async (rubric = 'finance') => (await (await agent()).get(`/api/consents/partners?rubric=${rubric}`).expect(200)).body.partners as Offre[];
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];

describe('un accord vaut pour l’entité montrée, jamais pour une autre (U1)', () => {
  async function projet() {
    const s = await vendeur();
    const [a, b] = [await pro('a@example.ma', 'Atelier A'), await pro('b@example.ma', 'Studio B')];
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    const { id } = (await dr.post('/api/projects', brief()).expect(201)).body as { id: string };
    await s.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [a.id] }).expect(201);
    await acceptPros(id);
    await s.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [b.id] }).expect(201);
    const lit = async (p: { id: string } & Ag) => {
      const [f] = await db.select().from(projectForwards).where(eq(projectForwards.profileId, p.id));
      return ((await p.get(`/api/pros/me/requests/${f!.id}`)).body.contact?.email ?? null) as string | null;
    };
    const [partenaireA] = await db.select().from(partners).where(eq(partners.organizationId, a.orgId));
    return { s, a, b, dr, id, lit, partenaireA: partenaireA! };
  }

  it('nom et structure figés dès le premier accord, même retiré ; désactiver et changer les rubriques restent possibles', async () => {
    const { s, a, b, dr, id, lit, partenaireA } = await projet();
    expect([await lit(a), await lit(b)]).toEqual(['dr@example.ma', null]);
    await db.delete(partners).where(eq(partners.organizationId, b.orgId)); // sinon la structure de B est déjà prise
    expect(code(await s.modifier(partenaireA.id, { organizationId: b.orgId }))).toEqual([409, 'PARTNER_ACCEPTED']);
    const [f] = await db.select().from(projectForwards).where(eq(projectForwards.profileId, a.id));
    await send(dr, 'delete', `/api/projects/mine/${id}/professionals/${f!.id}/consent`).expect(204);
    for (const body of [{ organizationId: b.orgId }, { organizationId: null }, { name: 'Autre nom' }]) expect(code(await s.modifier(partenaireA.id, body)), JSON.stringify(body)).toEqual([409, 'PARTNER_ACCEPTED']);
    await s.modifier(partenaireA.id, { name: partenaireA.name, organizationId: a.orgId, rubrics: ['finance'], active: false }).expect(200);
    expect((await s.get('/api/admin/partners')).body.items[0]).toMatchObject({ accepted: true, activeConsents: 0 });
  });

  it('seconde barrière : structure changée directement en base, le nouveau n’ouvre rien et l’ancien se ferme', async () => {
    const { a, b, dr, id, lit, partenaireA } = await projet();
    await db.delete(partners).where(eq(partners.organizationId, b.orgId));
    await db.update(partners).set({ organizationId: b.orgId }).where(eq(partners.id, partenaireA.id));
    expect([await lit(a), await lit(b)]).toEqual([null, null]);
    expect((await dr.get(`/api/projects/mine/${id}`)).body.professionals.map((p: { consentAt: string | null }) => p.consentAt)).toEqual([null, null]);
  });

  it('au même instant : l’accord attend le changement et le client doit relire ; le changement attend l’accord et est refusé', async () => {
    const s = await vendeur();
    const id = await s.partenaire('Banque Atlas');
    const [o] = await offres();
    const dr = await registeredAgent();
    const envoi = () => dr.post('/api/leads', demande({ partnerConsents: [{ partnerId: id, consentVersion: o!.version }] })).then((r) => r);
    const tard = await during((tx) => tx.update(partners).set({ name: 'Crédit Autre' }).where(eq(partners.id, id)), envoi);
    expect(code(tard)).toEqual([409, 'CONSENT_TEXT_CHANGED']);
    await db.update(partners).set({ name: 'Banque Atlas' });
    const [lead] = await db.insert(leads).values({ ...(await modele()), requesterId: await uid('dr.amal@example.ma') }).returning();
    await db.insert(consentTexts).values({ version: 'a'.repeat(64), kind: 'partner_share', body: 't' });
    const refus = await during((tx) => tx.insert(leadConsents).values({ leadId: lead!.id, partnerId: id, partnerName: 'Banque Atlas', textVersion: 'a'.repeat(64), origin: 'form' }), () => s.modifier(id, { name: 'Crédit Autre' }).then((r) => r));
    expect(code(refus)).toEqual([409, 'PARTNER_ACCEPTED']);
  });
});

async function modele() {
  const [stage] = (await db.execute<{ id: string }>(sql`select id from lead_stages where key = 'new'`)).rows;
  return { reference: `T-${Math.random()}`, rubric: 'finance' as const, type: 'demande_financement', stageId: stage!.id, slaDueAt: new Date() };
}

describe('la preuve est ce que le client a lu : texte et nom (U2)', () => {
  it('chaque partenaire a son texte et son empreinte ; renommé, ou empreinte d’un autre : 409', async () => {
    const s = await vendeur();
    const [atlas, rif] = [await s.partenaire('Banque Atlas'), await s.partenaire('Leasing du Rif')];
    const [oa, or] = await offres();
    expect([oa, or]).toMatchObject([{ id: atlas, name: 'Banque Atlas', text: expect.stringContaining('Banque Atlas') }, { id: rif, name: 'Leasing du Rif' }]);
    expect(oa!.version).not.toBe(or!.version);
    const dr = await registeredAgent();
    const envoi = (...c: [string, string][]) => dr.post('/api/leads', demande({ partnerConsents: c.map(([partnerId, consentVersion]) => ({ partnerId, consentVersion })) }));
    expect(code(await envoi([atlas, or!.version]))).toEqual([409, 'CONSENT_TEXT_CHANGED']);
    await s.modifier(atlas, { name: 'Crédit Tout Autre' }).expect(200);
    expect(code(await envoi([atlas, oa!.version], [rif, or!.version]))).toEqual([409, 'CONSENT_TEXT_CHANGED']);
    expect([await db.select().from(leads), await db.select().from(leadConsents)]).toEqual([[], []]);
    const [relu] = await offres();
    await envoi([atlas, relu!.version], [rif, or!.version]).expect(201);
    const [c] = await db.select().from(leadConsents).where(eq(leadConsents.partnerId, atlas));
    expect(c).toMatchObject({ partnerName: 'Crédit Tout Autre', textVersion: relu!.version });
    expect((await db.select().from(consentTexts).where(eq(consentTexts.version, relu!.version)))[0]!.body).toBe(relu!.text);
  });

  it('professionnel qui change de nom : le client voit le nom qui sera gardé ; accepté, il ne bouge plus', async () => {
    const s = await vendeur();
    const p = await pro('archi@example.ma', 'Atelier A');
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    const { id } = (await dr.post('/api/projects', brief())).body as { id: string };
    await s.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [p.id] }).expect(201);
    const vu = async () => (await dr.get(`/api/projects/mine/${id}`)).body.professionals[0] as { forwardId: string; name: string; consent: { name: string; version: string; text: string } };
    const avant = await vu();
    const renommer = (name: string) => send(p, 'patch', `/api/account/organizations/${p.orgId}`, { name }).expect(200);
    await renommer('Groupe Tout Nouveau');
    const url = `/api/projects/mine/${id}/professionals/${avant.forwardId}/consent`;
    expect(code(await dr.post(url, { consentVersion: avant.consent.version }))).toEqual([409, 'CONSENT_TEXT_CHANGED']);
    const relu = await vu();
    expect(relu).toMatchObject({ name: 'Groupe Tout Nouveau', consent: { name: 'Groupe Tout Nouveau', text: expect.stringContaining('Groupe Tout Nouveau') } });
    await dr.post(url, { consentVersion: relu.consent.version }).expect(204);
    expect((await db.select().from(leadConsents))[0]).toMatchObject({ partnerName: 'Groupe Tout Nouveau', textVersion: relu.consent.version });
    await renommer('Encore Autre');
    // Nom gardé, et nom actuel de la structure qui lira les coordonnées (W1)
    expect((await vu()).consent.name).toBe('Groupe Tout Nouveau, structure Encore Autre');
    expect((await db.select().from(partners))[0]!.name).toBe('Groupe Tout Nouveau');
  });

  it('professionnel souhaité dans le formulaire : même règle, avant tout accord', async () => {
    const p = await pro('archi@example.ma', 'Atelier A');
    const dr = await registeredAgent({ email: 'dr@example.ma' });
    const lu = async () => (await (await agent()).get(`/api/consents/professionals?profileId=${p.id}`).expect(200)).body.items as { profileId: string; name: string; version: string }[];
    const [o] = await lu();
    expect(o).toMatchObject({ profileId: p.id, name: 'Atelier A' });
    expect(await db.select().from(partners)).toEqual([]); // une lecture n'écrit rien
    await db.update(organizations).set({ name: 'Atelier B' }).where(eq(organizations.id, p.orgId));
    const envoi = (version: string) => dr.post('/api/projects', brief({ wishedProfileIds: [p.id], professionalConsents: [{ profileId: p.id, consentVersion: version }] }));
    expect(code(await envoi(o!.version))).toEqual([409, 'CONSENT_TEXT_CHANGED']);
    await envoi((await lu())[0]!.version).expect(201);
    expect((await db.select().from(leadConsents))[0]!.partnerName).toBe('Atelier B');
  });
});

describe('liens signés illisibles dans l’admin (U3)', () => {
  it('accusé et demande d’accord : aperçu et renvoi sans jeton ; l’e-mail repris ou renvoyé porte un lien qui marche', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const s = await vendeur();
    const atlas = await s.partenaire('Banque Atlas');
    const v = await agent();
    await v.post('/api/leads', demande({ rubric: 'transfer', type: 'cession_cabinet', ...invite })).expect(201);
    const [lead] = await db.select().from(leads);
    await s.post(`/api/admin/crm/leads/${lead!.id}/consent-requests`, { partnerId: atlas }).expect(202);
    const jeton = (html: string) => /\/accords#([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/.exec(html)?.[1];
    const lignes = await db.select().from(emailDeliveries).where(sql`${emailDeliveries.template} in ('guest_lead_ack', 'consent_request')`);
    expect(lignes).toHaveLength(2);
    const partis = [...devOutbox];
    for (const l of lignes) {
      expect(jeton(partis.find((m) => m.tag === l.template)!.html), l.template).toBeTruthy();
      const vu = (await boss.get(`/api/admin/emails/deliveries/${l.id}/content`).expect(200)).body;
      expect([jeton(JSON.stringify(vu)), jeton(JSON.stringify(l.payload))]).toEqual([undefined, undefined]);
      devOutbox.length = 0;
      expect(JSON.stringify((await boss.post(`/api/admin/emails/deliveries/${l.id}/resend`)).body)).not.toMatch(/accords#[\w-]+\./);
      const token = jeton(devOutbox[0]!.html)!;
      expect((await v.post('/api/consents/link/view', { token })).status).toBe(200);
    }
    // Tâche perdue par Redis : reprise depuis le journal
    await db.update(emailDeliveries).set({ status: 'queued' }).where(eq(emailDeliveries.id, lignes[0]!.id));
    const repris: Mail[] = [];
    await reconcilierEmails(db, { getJob: async () => undefined, add: async (_n: string, m: Mail) => void repris.push(m) } as unknown as Queue, new Date(Date.now() + 3600_000));
    expect((await v.post('/api/consents/link/view', { token: jeton(repris.find((m) => m.deliveryId === lignes[0]!.id)!.html) })).status).toBe(200);
    // Adresse de la demande changée : le renvoi à l'ancienne ne donne plus de lien
    await db.update(leads).set({ guestEmail: 'autre@example.ma' });
    devOutbox.length = 0;
    await boss.post(`/api/admin/emails/deliveries/${lignes[0]!.id}/resend`);
    expect(jeton(devOutbox[0]!.html)).toBeUndefined();
  });

  it('invitation dans une structure : envoyée même en retard (7 jours), prioritaire, contenu jamais gardé', async () => {
    await registeredAgent();
    const [l] = await db.insert(emailDeliveries).values({ template: 'organization_invite', recipients: ['salma@example.ma'], subject: 's', status: 'queued', createdAt: new Date(Date.now() - 3 * 3600_000) }).returning();
    const mail = { to: 'salma@example.ma', subject: 's', html: '<p>lien</p>', text: 'lien', tag: 'organization_invite' };
    expect((await deliverMail({ ...mail, deliveryId: l!.id })).status).toBe('sent');
    expect([contenuGarde(mail.tag), priorityFor(mail.tag)]).toEqual([false, 'critical']);
  });

  it('confirmation de la newsletter : contenu jamais gardé', async () => {
    await (await agent()).post('/api/newsletter/subscribe', { email: 'lectrice@example.ma' }).expect(202);
    const [l] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'newsletter_confirm'));
    expect(l!.payload).toBeNull();
  });
});

it('projet transmis avant les accords nommés : le client peut accepter le professionnel qu’il voit (U4)', async () => {
  const s = await vendeur();
  const p = await pro('archi@example.ma', 'Atelier A');
  const dr = await registeredAgent({ email: 'dr@example.ma' });
  const { id } = (await dr.post('/api/projects', brief())).body as { id: string };
  const [f] = await db.insert(projectForwards).values({ requestId: id, profileId: p.id, forwardedById: s.id }).returning();
  const [vu] = (await dr.get(`/api/projects/mine/${id}`)).body.professionals;
  const accepter = (version: string) => dr.post(`/api/projects/mine/${id}/professionals/${f!.id}/consent`, { consentVersion: version });
  await accepter(vu.consent.version).expect(204);
  expect((await p.get(`/api/pros/me/requests/${f!.id}`)).body.contact.email).toBe('dr@example.ma');
});

describe('invitations (U5, U6, U7)', () => {
  const jeton = (email: string) => /\/invitation#([A-Za-z0-9_-]+)/.exec([...devOutbox].reverse().find((m) => m.to === email && m.tag === 'organization_invite')!.html)![1]!;
  const personne = (email: string) => registeredAgent({ email, accountType: 'candidate', organizationName: undefined });
  async function cabinet(email = 'dr.amal@example.ma', name = 'Cabinet Amal') {
    const ag = await registeredAgent({ email, organizationName: name });
    const [org] = await db.select().from(organizations).where(eq(organizations.name, name));
    const inviter = (to: string, role = 'member') => ag.post(`/api/account/organizations/${org!.id}/members`, { email: to, role }).expect(202);
    return { ...ag, id: await uid(email), orgId: org!.id, inviter };
  }
  const accepter = (ag: Ag, token: string) => ag.post('/api/invitations/accept', { token });

  it('propriété transférée : l’invitation d’administrateur de l’ancien propriétaire tombe, celle d’un membre reste', async () => {
    const c = await cabinet();
    const [salma, nora] = [await personne('salma@example.ma'), await personne('nora@example.ma')];
    await personne('karim@example.ma');
    await joinOrg(c.orgId, 'karim@example.ma', 'admin');
    await c.inviter('salma@example.ma', 'admin');
    await c.inviter('nora@example.ma');
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await send(boss as Ag, 'put', `/api/admin/accounts/organizations/${c.orgId}/members`, { userId: await uid('karim@example.ma'), role: 'owner' }).expect((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300));
    expect(code(await accepter(salma, jeton('salma@example.ma')))).toEqual([400, 'INVITATION_INVALID']);
    await accepter(nora, jeton('nora@example.ma')).expect(200);
  });

  it('renvoi impossible (destinataire saturé par d’autres) : l’ancien lien marche encore, la réponse ne dit rien', async () => {
    await setSetting(db, 'organizations.invitationLimits', { perDay: 20, open: 50, perAddress: 3, perRecipient: 1 }, null as unknown as string);
    const c = await cabinet();
    const salma = await personne('salma@example.ma');
    await c.inviter('salma@example.ma');
    const token = jeton('salma@example.ma');
    devOutbox.length = 0;
    await c.inviter('salma@example.ma', 'admin');
    expect(devOutbox).toEqual([]);
    await accepter(salma, token).expect(200);
    expect((await db.select().from(memberships).where(and(eq(memberships.organizationId, c.orgId), eq(memberships.userId, await uid('salma@example.ma')))))[0]!.role).toBe('admin');
  });

  it.each(['écran de l’équipe', 'écran des comptes', 'directement en base'] as const)('inviteur désactivé (%s) : son invitation ne vaut plus rien', async (par) => {
    const c = await cabinet();
    const salma = await personne('salma@example.ma');
    await c.inviter('salma@example.ma');
    const token = jeton('salma@example.ma');
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    if (par === 'directement en base') await db.update(users).set({ status: 'disabled' }).where(eq(users.id, c.id));
    else await boss.post(par === 'écran de l’équipe' ? `/api/admin/users/${c.id}/status` : `/api/admin/accounts/users/${c.id}/status`, { status: 'disabled', reason: 'Abus signalé.' }).expect((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300));
    if (par !== 'directement en base') expect((await db.select().from(organizationInvitations))[0]!.cancelledAt).toBeInstanceOf(Date);
    expect(code(await (await agent()).post('/api/invitations/view', { token }))).toEqual([400, 'INVITATION_INVALID']);
    expect(code(await accepter(salma, token))).toEqual([400, 'INVITATION_INVALID']);
  });

  it('compte supprimé : son nom quitte les notifications de l’équipe et des responsables (U8)', async () => {
    const s = await vendeur();
    const c = await cabinet();
    const salma = await registeredAgent({ email: 'salma@example.ma', accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName: 'Benjelloun' });
    await c.inviter('salma@example.ma');
    await accepter(salma, jeton('salma@example.ma')).expect(200);
    await salma.post('/api/leads', demande()).expect(201);
    // Nom corrigé après la demande : l'ancien ne doit pas rester non plus
    await send(salma, 'patch', '/api/account/profile', { lastName: 'Tazi' }).expect(200);
    const reste = async () => JSON.stringify([await db.select().from(staffNotifications), await db.select().from(notifications)]);
    expect(await reste()).toContain('Benjelloun');
    await send(salma, 'delete', '/api/account', { password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);
    expect(await reste()).not.toMatch(/Benjelloun|Tazi/);
    expect(await db.select().from(notifications).where(eq(notifications.userId, s.id))).not.toEqual([]);
  });
});

it('annonce mise en attente sous l’ancien format : reprise par structures-reprise, sans effet au second passage (U9)', async () => {
  await registeredAgent();
  const owner = await uid('dr.amal@example.ma');
  const [org] = await db.select().from(organizations);
  const since = '2026-12-23T10:00:00.000Z';
  const l = await makeListing(owner, { rubric: 'transfer', status: 'archived', organizationId: null, details: { chairs: 2, decisionEnAttente: { organizationId: org!.id, memberId: owner, since } } });
  const row = async () => (await db.select().from(listings).where(eq(listings.id, l.id)))[0]!;
  expect((await repairDepartedMembers(db, { apply: false })).enAttente).toBe(1);
  expect((await row()).heldAt).toBeNull();
  expect((await repairDepartedMembers(db, { apply: true })).enAttente).toBe(1);
  expect(await row()).toMatchObject({ heldAt: new Date(since), heldOrganizationId: org!.id, details: { chairs: 2 } });
  expect((await row()).details).not.toHaveProperty('decisionEnAttente');
  expect((await repairDepartedMembers(db, { apply: true })).enAttente).toBe(0);
});

it('demande renvoyée et transmission au même professionnel, au même instant : aucun interblocage', async () => {
  const s = await vendeur();
  const p = await pro('archi@example.ma', 'Atelier A');
  const dr = await registeredAgent({ email: 'dr@example.ma' });
  const corps = brief({ wishedProfileIds: [p.id] });
  const { id } = (await dr.post('/api/projects', corps).expect(201)).body as { id: string };
  const [o] = (await (await agent()).get(`/api/consents/professionals?profileId=${p.id}`)).body.items as { version: string }[];
  const [a, b] = await verrouTenu(
    (k) => k.query('select 1 from organizations where id = $1 for update', [p.orgId]),
    async () => {
      const renvoi = dr.post('/api/projects', { ...corps, professionalConsents: [{ profileId: p.id, consentVersion: o!.version }] }).then((r) => r);
      await new Promise((ok) => setTimeout(ok, 1200)); // le renvoi crée le partenaire avant que la transmission ne prenne la demande
      const transmission = s.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [p.id] }).then((r) => r);
      return Promise.all([renvoi, transmission]);
    },
    undefined,
    2,
  );
  expect([a.status, b.status]).toEqual([201, 201]);
  expect(a.body.id).toBe(id);
  expect(await db.select().from(leadEvents).where(sql`${leadEvents.meta}->>'kind' = 'consent_granted'`)).toHaveLength(1);
});
