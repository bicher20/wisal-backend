import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { leadEvents, leadRoutingRules, leads, listings, notifications, proProfiles, projectForwards, users } from '../src/db/schema.js';
import { anonymizeAccount } from '../src/modules/account/account.service.js';
import { setUserStatus } from '../src/modules/admin/admin.service.js';
import { assignLead, createLead, releaseLeads } from '../src/modules/leads/leads.service.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Demandes : second contrôle de l'étape 2 (S1 à S8). */
beforeEach(resetDb);

const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const base = { rubric: 'transfer' as const, type: 'cession_cabinet', city: 'Rabat', message: 'Je cède mon cabinet.', data: {}, source: {}, partnerConsent: false };
const visiteur = { name: 'Yasmine A', email: 'y@example.ma', phone: '+212661223344' };

it('unité du prix : l’équipe non plus ne l’efface pas tant qu’un prix reste (S1)', async () => {
  await registeredAgent();
  const [l] = await db.insert(listings).values({ rubric: 'immo', transaction: 'rent', category: 'medical_floor', title: 'Plateau', slug: 'plateau', description: 'd', city: 'Rabat', price: 12_000, priceUnit: 'month', ownerId: await userId('dr.amal@example.ma') }).returning();
  const mod = await staffAgent('nadia@wisal.ma', 'moderator');
  const patch = (data: object) => mod.a.patch(`/api/admin/content/listings/${l!.id}`).set('X-CSRF-Token', mod.csrf).send({ data });
  const r = await patch({ priceUnit: null });
  expect([r.status, r.body.code]).toEqual([400, 'PRICE_UNIT_REQUIRED']);
  expect((await patch({ price: null, priceUnit: null })).status).toBe(200);
});

it('attribution à la main pendant la désactivation du commercial : refusée (S2)', async () => {
  const admin = await staffAgent('sara@wisal.ma', 'super_admin');
  const a = await staffAgent('a@wisal.ma', 'sales');
  const lead = await createLead(db, visiteur, base);
  const code = await during(
    (tx) => setUserStatus(tx as never, a.id, 'disabled', admin.id),
    () => assignLead(db, { leadId: lead.id, assigneeId: a.id, actorId: admin.id }).then(() => 'attribuée', (e: { code?: string }) => e.code),
  );
  expect(code).toBe('INVALID_ASSIGNEE');
  expect((await db.select().from(leads).where(eq(leads.id, lead.id)))[0]!.assigneeId).toBeNull();
});

it('accord donné après la transmission : l’équipe est prévenue, sa retransmission ouvre l’accès au même professionnel (S3)', async () => {
  const pro = await registeredAgent({ email: 'archi@example.ma' });
  const fiche = await pro.post('/api/pros/me/profiles', { organizationName: 'Atelier', rubrics: ['design'], headline: 'Spécialiste des cabinets dentaires', services: ['space_planning'], cities: ['Casablanca'] });
  await db.update(proProfiles).set({ status: 'published', publishedAt: new Date() }).where(eq(proProfiles.id, fiche.body.id));
  await flushOutbox();
  const sales = await staffAgent('karim@wisal.ma', 'sales');
  await db.insert(leadRoutingRules).values({ rubric: 'design', assigneeIds: [sales.id] });
  const dr = await registeredAgent({ email: 'dr@example.ma' });
  const brief = { rubric: 'design', city: 'Casablanca', message: 'Appelez-moi au 0612345678.', details: { surfaceM2: 110, chairs: 2, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] }, partnerConsent: false };
  const { id } = (await dr.post('/api/projects', brief)).body;
  const forward = () => sales.post(`/api/admin/designbuild/projects/${id}/forward`, { profileIds: [fiche.body.id] });
  await forward().expect(201);
  const [f] = await db.select().from(projectForwards);
  const vu = async () => (await pro.get(`/api/pros/me/requests/${f!.id}`)).body;
  expect((await dr.post('/api/projects', { ...brief, partnerConsent: true })).body.id).toBe(id);
  // L'accord seul n'ouvre rien : l'équipe décide
  expect((await vu()).contact).toBeNull();
  expect((await db.select().from(notifications).where(and(eq(notifications.userId, sales.id), eq(notifications.type, 'lead.consent_given'))))).toHaveLength(1);
  await forward().expect(201);
  expect(await vu()).toMatchObject({ contact: { email: 'dr@example.ma' }, message: 'Appelez-moi au 0612345678.' });
  expect(await db.select().from(projectForwards)).toHaveLength(1);
  const types = (await db.select().from(leadEvents)).map((e) => e.type);
  expect(types.filter((t) => t === 'transferred_to_partner')).toHaveLength(1);
  const proId = await userId('archi@example.ma');
  const avis = async () => (await db.select().from(notifications).where(and(eq(notifications.userId, proId), eq(notifications.type, 'project.forwarded')))).length;
  expect(await avis()).toBe(2);
  // Une troisième transmission identique ne change rien
  await forward();
  expect(await avis()).toBe(2);
});

it('visiteur qui alterne la case : deux demandes au plus, l’accord retiré n’est jamais rendu sans vérification (S4)', async () => {
  const envoi = (partnerConsent: boolean) => createLead(db, visiteur, { ...base, partnerConsent });
  const ids = [];
  for (const c of [false, true, false, true, false, true]) ids.push((await envoi(c)).id);
  expect(new Set(ids).size).toBe(2);
  expect(await db.select().from(leads).where(sql`${leads.partnerConsentAt} is not null`)).toEqual([]);
  const metas = (await db.select().from(leadEvents)).map((e) => e.meta as { consentToConfirm?: boolean } | null);
  expect(metas.filter((m) => m?.consentToConfirm)).toHaveLength(2);
});

describe('coordonnées d’un visiteur et compte à l’adresse non confirmée (S7)', () => {
  const enAttente = async () => {
    await registeredAgent();
    const [modele] = await db.select().from(users);
    const [u] = await db.insert(users).values({ email: visiteur.email, passwordHash: modele!.passwordHash, firstName: 'X', lastName: 'Y', phone: '', accountType: 'candidate', status: 'pending_email', referralCode: 'REFX' }).returning();
    return u!;
  };
  it('la demande n’est pas rattachée au compte non confirmé ; son effacement ne touche pas aux coordonnées', async () => {
    const u = await enAttente();
    const lead = await createLead(db, visiteur, base);
    expect(lead.requesterId).toBeNull();
    // Demande rattachée par une version précédente
    await db.update(leads).set({ requesterId: u.id });
    await anonymizeAccount(db, u, null);
    expect(await db.select().from(leads).where(and(isNull(leads.requesterId), eq(leads.guestEmail, visiteur.email), eq(leads.guestName, visiteur.name)))).toHaveLength(1);
  });
});

it('visiteur qui ajoute un accord pendant la désactivation du commercial : pas d’attente croisée (S8)', async () => {
  const admin = await staffAgent('sara@wisal.ma', 'super_admin');
  const a = await staffAgent('a@wisal.ma', 'sales');
  await db.insert(leadRoutingRules).values({ rubric: 'transfer', assigneeIds: [a.id] });
  const first = await createLead(db, visiteur, base);
  expect(first.assigneeId).toBe(a.id);
  let second: Promise<{ id: string }> | undefined;
  await db.transaction(async (tx) => {
    await tx.update(users).set({ status: 'disabled' }).where(eq(users.id, a.id));
    second = createLead(db, visiteur, { ...base, partnerConsent: true });
    second.catch(() => undefined);
    for (let i = 0; i < 400; i++) {
      const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      if (rows[0]!.n > 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await releaseLeads(tx, a.id, admin.id);
  });
  const { id } = await second!;
  expect((await db.select().from(leads).where(inArray(leads.id, [first.id, id]))).map((l) => l.assigneeId)).toEqual([null, null]);
});
