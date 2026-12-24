import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, leadConsents, leadEvents, leadRoutingRules, leads, notifications, organizations, partners, proProfiles, projectForwards, staffNotifications } from '../src/db/schema.js';
import { updateOrg } from '../src/modules/admin-content/admin-accounts.service.js';
import { ensurePartner } from '../src/modules/consents/consents.service.js';
import { decide } from '../src/modules/organizations/organizations.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { acceptPros, agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Structure renommée après un accord (décision du 24/12/2026) : le nouveau client lit le nom actuel, l'accord donné reste valable. */
beforeEach(resetDb);
type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const brief = { rubric: 'design', city: 'Casablanca', message: 'Appelez-moi.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] } };
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];

async function decor() {
  const boss = await staffAgent('sara@wisal.ma', 'super_admin');
  await db.insert(leadRoutingRules).values({ rubric: 'design', assigneeIds: [boss.id] });
  const pro = await registeredAgent({ email: 'pro@example.ma' });
  const { id: profil } = (await pro.post('/api/pros/me/profiles', { organizationName: 'Studio A', rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] })).body as { id: string };
  const [p] = await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, profil)).returning();
  await flushOutbox();
  const dr = await registeredAgent({ email: 'dr@example.ma' });
  const orgId = p!.organizationId;
  const projet = async (ag: Ag = dr) => (await ag.post('/api/projects', brief).expect(201)).body.id as string;
  const transmettre = (id: string) => boss.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [profil] }).expect(201);
  const contact = async (requestId: string) => {
    const [f] = await db.select().from(projectForwards).where(eq(projectForwards.requestId, requestId));
    return ((await pro.get(`/api/pros/me/requests/${f!.id}`)).body.contact?.email ?? null) as string | null;
  };
  const vu = async (ag: Ag, id: string) => (await ag.get(`/api/projects/mine/${id}`)).body.professionals[0] as { forwardId: string; consentAt: string | null; consent: { name: string; version: string } | null };
  const liste = async () => (await db.select().from(partners).where(eq(partners.organizationId, orgId)).orderBy(partners.createdAt)).map((x) => [x.name, x.active]);
  const renommer = (name: string) => updateOrg(db, orgId, { name }, boss.id);
  return { boss, pro, dr, orgId, profil, projet, transmettre, contact, vu, liste, renommer };
}

describe('professionnel accepté, puis structure renommée par l’équipe', () => {
  it('ancien partenaire désactivé, nouveau au nom actuel ; l’accord donné ne change pas et ouvre toujours les coordonnées', async () => {
    const d = await decor();
    const p1 = await d.projet();
    await d.transmettre(p1);
    await acceptPros(p1);
    const [avant] = await db.select().from(leadConsents);
    expect(await d.contact(p1)).toBe('dr@example.ma');
    await d.renommer('Studio B');
    expect(await d.liste()).toEqual([['Studio A', false], ['Studio B', true]]);
    expect(await db.select().from(leadConsents)).toEqual([avant]);
    expect(await d.contact(p1)).toBe('dr@example.ma');
    expect((await d.vu(d.dr, p1)).consentAt).not.toBeNull();
    const [trace] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'partner.replaced'));
    expect(trace!.meta).toMatchObject({ replaces: avant!.partnerId, name: 'Studio B', formerName: 'Studio A' });

    // Transmettre de nouveau ne redemande rien : la structure est déjà acceptée pour cette demande
    devOutbox.length = 0;
    await d.transmettre(p1);
    expect(devOutbox.filter((m) => m.tag === 'consent_request')).toEqual([]);

    // Le client suivant lit le nom actuel, et son accord le porte
    const offre = (await (await agent()).get(`/api/consents/professionals?profileId=${d.profil}`)).body.items[0];
    expect(offre.name).toBe('Studio B');
    const autre = await registeredAgent({ email: 'autre@example.ma', organizationName: 'Autre cabinet' });
    const p2 = await d.projet(autre);
    await d.transmettre(p2);
    expect(await d.contact(p2)).toBeNull();
    const v = await d.vu(autre, p2);
    await autre.post(`/api/projects/mine/${p2}/professionals/${v.forwardId}/consent`, { consentVersion: v.consent!.version }).expect(204);
    expect((await db.select().from(leadConsents)).map((c) => c.partnerName).sort()).toEqual(['Studio A', 'Studio B']);
    expect(await d.contact(p2)).toBe('autre@example.ma');
  });

  it('retrait de l’accord donné sous l’ancien nom : coordonnées refermées, équipe chargée de prévenir la structure', async () => {
    const d = await decor();
    const p1 = await d.projet();
    await d.transmettre(p1);
    await acceptPros(p1);
    await d.renommer('Studio B');
    const [c] = await db.select().from(leadConsents);
    const actuel = await ensurePartner(db, d.orgId);
    await db.insert(leadEvents).values({ leadId: c!.leadId, type: 'transferred_to_partner', meta: { partnerId: actuel.id, partnerName: actuel.name } });
    const { forwardId } = await d.vu(d.dr, p1);
    await d.dr.a.delete(`/api/projects/mine/${p1}/professionals/${forwardId}/consent`).set('X-CSRF-Token', d.dr.csrf).send({}).expect(204);
    expect((await db.select().from(leadConsents))[0]!.withdrawnAt).not.toBeNull();
    expect(await d.contact(p1)).toBeNull();
    const avis = (await db.select().from(staffNotifications)).filter((n) => (n.payload as { kind?: string }).kind === 'consent_withdrawn');
    expect(avis).toHaveLength(1);
  });

  it('retour à l’ancien nom : le premier partenaire est rouvert, jamais deux actifs', async () => {
    const d = await decor();
    const p1 = await d.projet();
    await d.transmettre(p1);
    await acceptPros(p1);
    await d.renommer('Studio B');
    const autre = await registeredAgent({ email: 'autre@example.ma', organizationName: 'Autre cabinet' });
    const p2 = await d.projet(autre);
    await d.transmettre(p2);
    await acceptPros(p2);
    await d.renommer('Studio A');
    expect(await d.liste()).toEqual([['Studio A', true], ['Studio B', false]]);
    for (const [id, email] of [[p1, 'dr@example.ma'], [p2, 'autre@example.ma']] as const) expect(await d.contact(id)).toBe(email);
  });

  it('accord en cours d’enregistrement pendant le renommage : il compte pour l’ancien nom, le nouveau s’ouvre ensuite', async () => {
    const d = await decor();
    const p1 = await d.projet();
    const ancien = await ensurePartner(db, d.orgId);
    const [lead] = await db.select().from(leads).where(eq(leads.type, 'demande_design')).limit(1).then((r) => (r.length ? r : db.select().from(leads).limit(1)));
    expect(p1).toBeTruthy();
    await during(
      async (tx) => {
        await tx.select().from(partners).where(eq(partners.id, ancien.id)).for('share');
        const { keepText, consentText } = await import('../src/modules/consents/consents.service.js');
        const version = await keepText(tx, 'partner_share', 'Studio A', (await consentText(tx, 'partner_share', 'Studio A')).version);
        await tx.insert(leadConsents).values({ leadId: lead!.id, partnerId: ancien.id, partnerName: 'Studio A', textVersion: version, origin: 'form' });
      },
      () => d.renommer('Studio B'),
    );
    expect(await d.liste()).toEqual([['Studio A', false], ['Studio B', true]]);
  });
});

it('renommée par son responsable : rien ne change avant la décision de l’équipe, puis le nouveau nom s’ouvre', async () => {
  const d = await decor();
  const p1 = await d.projet();
  await d.transmettre(p1);
  await acceptPros(p1);
  await db.update(organizations).set({ verificationStatus: 'approved', verifiedAt: new Date() }).where(eq(organizations.id, d.orgId));
  const statut = async () => (await db.select().from(organizations).where(eq(organizations.id, d.orgId)))[0]!.verificationStatus;
  const renommer = (name: string) => d.pro.a.patch(`/api/account/organizations/${d.orgId}`).set('X-CSRF-Token', d.pro.csrf).send({ name }).expect(200);
  // Structure approuvée : changer son nom relance la vérification (H1)
  await renommer('Studio C');
  expect(await statut()).toBe('pending');
  expect(await d.liste()).toEqual([['Studio A', true]]);
  // En attendant, le client lit les deux noms
  expect((await (await agent()).get(`/api/consents/professionals?profileId=${d.profil}`)).body.items[0].name).toMatch(/Studio A.*Studio C/);
  await decide(db, { organizationId: d.orgId, decision: 'reject', reason: 'Justificatif illisible', actorId: d.boss.id });
  expect(await d.liste()).toEqual([['Studio A', true]]);
  await db.update(organizations).set({ verificationStatus: 'pending' }).where(eq(organizations.id, d.orgId));
  await decide(db, { organizationId: d.orgId, decision: 'approve', actorId: d.boss.id });
  expect(await d.liste()).toEqual([['Studio A', false], ['Studio C', true]]);
  expect(await d.contact(p1)).toBe('dr@example.ma');
  expect((await (await agent()).get(`/api/consents/professionals?profileId=${d.profil}`)).body.items[0].name).toBe('Studio C');
  // Même nom, autre écriture : rien à décider, badge gardé, partenaire à jour
  await renommer('Studio Ç');
  expect(await statut()).toBe('approved');
  expect((await d.liste()).filter(([, actif]) => actif)).toEqual([['Studio Ç', true]]);
});

it('« Studio (Atlas) » renommé « Studio » : suivi, même si l’un commence comme l’autre (B8-8)', async () => {
  const d = await decor();
  await d.renommer('Studio (Atlas)');
  const p1 = await d.projet();
  await d.transmettre(p1);
  await acceptPros(p1);
  await d.renommer('Studio');
  expect(await d.liste()).toEqual([['Studio (Atlas)', false], ['Studio', true]]);
  expect((await (await agent()).get(`/api/consents/professionals?profileId=${d.profil}`)).body.items[0].name).toBe('Studio');
  // Homonyme départagé par sa ville : c'est toujours son nom
  await db.update(organizations).set({ city: 'Rabat' }).where(eq(organizations.id, d.orgId));
  const [autre] = await db.insert(organizations).values({ type: 'agency', name: 'Studio', city: 'Fès' }).returning();
  expect((await ensurePartner(db, autre!.id)).name).toBe('Studio (Fès)');
  await updateOrg(db, autre!.id, { name: 'Studio' }, d.boss.id);
  expect((await ensurePartner(db, autre!.id)).name).toBe('Studio (Fès)');
});

it('demande renvoyée sous le nouveau nom : rien n’est annoncé retiré, coordonnées toujours ouvertes (B8-4)', async () => {
  const d = await decor();
  const lire = async () => (await (await agent()).get(`/api/consents/professionals?profileId=${d.profil}`)).body.items[0] as { version: string };
  const envoyer = async () => (await d.dr.post('/api/projects', { ...brief, wishedProfileIds: [d.profil], professionalConsents: [{ profileId: d.profil, consentVersion: (await lire()).version }] }).expect(201)).body.id as string;
  const p1 = await envoyer();
  await d.transmettre(p1);
  expect(await d.contact(p1)).toBe('dr@example.ma');
  await d.renommer('Studio B');
  await db.delete(notifications);
  await envoyer();
  expect(await db.select().from(leads)).toHaveLength(1);
  const types = (await db.select().from(notifications)).map((n) => n.type);
  for (const t of ['lead.consent_withdrawn', 'project.contact_closed', 'project.contact_opened']) expect(types).not.toContain(t);
  expect((await db.select().from(projectForwards))[0]!.contactShared).toBe(true);
  expect(await d.contact(p1)).toBe('dr@example.ma');
  // Un seul accord en vigueur, au nom actuel ; l'ancien garde sa preuve
  expect((await db.select().from(leadConsents)).map((c) => [c.partnerName, c.withdrawnAt === null]).sort()).toEqual([['Studio A', false], ['Studio B', true]]);
  // Vrai retrait : annoncé et refermé
  await d.dr.a.delete(`/api/leads/mine/${(await db.select().from(leads))[0]!.id}/consents`).set('X-CSRF-Token', d.dr.csrf).send({}).expect(204);
  expect(await d.contact(p1)).toBeNull();
  expect((await db.select().from(notifications)).map((n) => n.type)).toContain('project.contact_closed');
});

it('partenaire désactivé entre l’affichage et l’envoi : refus à relire, puis plus proposé, et la demande part sans lui (B8-2)', async () => {
  const d = await decor();
  const lire = async () => (await (await agent()).get(`/api/consents/professionals?profileId=${d.profil}`)).body.items as { version: string }[];
  const [vu] = await lire();
  await ensurePartner(db, d.orgId);
  await db.update(partners).set({ active: false }).where(eq(partners.organizationId, d.orgId));
  const envoi = (accords: object) => d.dr.post('/api/projects', { ...brief, wishedProfileIds: [d.profil], ...accords });
  expect(code(await envoi({ professionalConsents: [{ profileId: d.profil, consentVersion: vu!.version }] }))).toEqual([400, 'PARTNER_UNAVAILABLE']);
  expect([await lire(), await db.select().from(leads)]).toEqual([[], []]);
  const { id } = (await envoi({ professionalConsents: [] }).expect(201)).body as { id: string };
  await d.transmettre(id);
  const p = (await d.dr.get(`/api/projects/mine/${id}`)).body.professionals[0] as { forwardId: string; canConsent: boolean };
  expect(p.canConsent).toBe(false);
  expect(code(await d.dr.post(`/api/projects/mine/${id}/professionals/${p.forwardId}/consent`, { consentVersion: vu!.version }))).toEqual([400, 'PARTNER_UNAVAILABLE']);
  expect(await db.select().from(leadConsents)).toEqual([]);
});

describe('partenaire proposé dans les formulaires', () => {
  it('jamais accepté : renommé sur place ; nom commercial choisi par l’équipe : inchangé ; désactivé : le reste', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const structure = async (name: string) => (await db.insert(organizations).values({ type: 'supplier', name }).returning())[0]!.id;
    const partenaire = async (name: string, organizationId: string, over: object = {}) => (await boss.post('/api/admin/partners', { name, organizationId, rubrics: ['finance'], ...over }).expect(201)).body.id as string;
    const lire = async (id: string) => (await db.select().from(partners).where(eq(partners.id, id)))[0]!;
    const [o1, o2, o3] = [await structure('Leasing Sud'), await structure('Holding Sept'), await structure('Dormante')];
    const [p1, p2, p3] = [await partenaire('Leasing Sud', o1), await partenaire('Banque Atlas', o2), await partenaire('Dormante', o3, { active: false })];
    for (const [o, n] of [[o1, 'Leasing Nord'], [o2, 'Holding Huit'], [o3, 'Réveillée']] as const) await updateOrg(db, o, { name: n }, boss.id);
    expect(await lire(p1)).toMatchObject({ name: 'Leasing Nord', active: true, rubrics: ['finance'] });
    expect(await lire(p2)).toMatchObject({ name: 'Banque Atlas', active: true });
    expect(await lire(p3)).toMatchObject({ name: 'Dormante', active: false });
    expect(await db.select().from(partners)).toHaveLength(3);
  });

  it('un seul partenaire actif par structure : second actif refusé, l’ancien désactivé peut rester', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const [o] = await db.insert(organizations).values({ type: 'supplier', name: 'Leasing Sud' }).returning();
    const corps = (name: string, active = true) => ({ name, organizationId: o!.id, rubrics: ['finance'], active });
    const { id } = (await boss.post('/api/admin/partners', corps('Un')).expect(201)).body;
    expect(code(await boss.post('/api/admin/partners', corps('Deux')))).toEqual([409, 'ORGANIZATION_HAS_PARTNER']);
    expect(code(await boss.post('/api/admin/partners', { name: 'un', rubrics: [] }))).toEqual([409, 'PARTNER_EXISTS']);
    const deux = (await boss.post('/api/admin/partners', corps('Deux', false)).expect(201)).body.id as string;
    const modifier = (x: string, body: object) => boss.a.patch(`/api/admin/partners/${x}`).set('X-CSRF-Token', boss.csrf).send(body);
    expect(code(await modifier(deux, { active: true }))).toEqual([409, 'ORGANIZATION_HAS_PARTNER']);
    await modifier(id, { active: false }).expect(200);
    await modifier(deux, { active: true }).expect(200);
    expect(await db.select().from(partners).where(and(eq(partners.organizationId, o!.id), eq(partners.active, true)))).toHaveLength(1);
  });
});
