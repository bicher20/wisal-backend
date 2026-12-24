import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { accessRequests, auditLogs, conversations, documents, labOrders, leadEvents, leads, leadStages, listings, messages, organizations, projectEvents, projectRequests, users } from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
import { purgeRetention } from '../src/modules/privacy/retention.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { makeListing } from './annonces.helpers.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Purge des dossiers clos à 3 ans (lots/B5-3-SCHEMA.md § 4.2) : écrite, désactivée. */
beforeEach(resetDb);

type Ag = Awaited<ReturnType<typeof staffAgent>>;
const ilYA = (mois: number) => new Date(Date.now() - mois * 31 * 86_400_000);
const VIEUX = ilYA(40);
const URL = '/api/admin/settings/privacy.retention';
const regler = (ag: Ag, value: object) => ag.a.put(URL).set('X-CSRF-Token', ag.csrf).send({ value });
const reglage = (over: object = {}) => ({ enabled: false, months: 36, approvalRef: null, excludedReferences: [], ...over });
const activer = (over: object = {}) => setSetting(db, 'privacy.retention', reglage({ enabled: true, approvalRef: 'Avis fictif 2026-1', ...over }), null as unknown as string);

async function scene() {
  await registeredAgent();
  const [u] = await db.select().from(users);
  const [org] = await db.select().from(organizations);
  const [stage] = await db.select().from(leadStages).where(eq(leadStages.key, 'new'));
  const demande = async (reference: string, over: Partial<typeof leads.$inferInsert> = {}) => {
    const [l] = await db.insert(leads).values({ reference, rubric: 'finance', type: 'demande_financement', requesterId: u!.id, stageId: stage!.id, slaDueAt: VIEUX, createdAt: VIEUX, closedAt: VIEUX, ...over }).returning();
    await db.insert(leadEvents).values({ leadId: l!.id, type: 'created', createdAt: VIEUX });
    return l!.id;
  };
  const piece = (contextType: string, contextId: string, createdAt = VIEUX) => db.insert(documents).values({ contextType, contextId, storageKey: `${contextType}/${contextId}`, filename: 'Bilan Amal.pdf', mime: 'application/pdf', sizeBytes: 100, sha256: contextId, uploadedById: u!.id, createdAt });
  const fil = async (leadId: string | null, le = VIEUX, status: 'open' | 'closed' = 'closed') => {
    const [c] = await db.insert(conversations).values({ userId: u!.id, subject: 's', status, leadId, createdAt: VIEUX, lastMessageAt: VIEUX }).returning();
    await db.insert(messages).values({ conversationId: c!.id, authorId: u!.id, fromStaff: false, body: 'b', createdAt: le });
    return c!.id;
  };
  const bon = async (reference: string, status: 'delivered' | 'sent') => (await db.insert(labOrders).values({ reference, labOrganizationId: org!.id, dentistId: u!.id, patientRef: 'AB-0142', workType: 'couronne', status, createdAt: VIEUX }).returning())[0]!.id;
  const cession = async (status: 'archived' | 'published', leadId?: string) => {
    const l = await makeListing(u!.id, { rubric: 'transfer', status, createdAt: VIEUX, publishedAt: VIEUX });
    await db.insert(accessRequests).values({ listingId: l.id, buyerId: u!.id, ndaVersion: '1', ndaAcceptedAt: VIEUX, createdAt: VIEUX, status: 'prequalified', leadId: leadId ?? null });
    await piece('data_room', l.id);
    return l.id;
  };
  return { demande, piece, fil, bon, cession };
}
const restent = async () => (await db.select({ r: leads.reference }).from(leads).orderBy(leads.reference)).map((x) => x.r);

describe('activation', () => {
  it('désactivée par défaut : la nuit passe, rien ne part', async () => {
    const s = await scene();
    await s.demande('A');
    await purgeExpiredTrash(db);
    expect(await purgeRetention(db)).toBeNull();
    expect(await restent()).toEqual(['A']);
  });

  it('super admin, avis cité et essai à blanc de moins de 7 jours, mêmes durée et exclusions', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await sales.post(`${URL}/dry-run`)).status).toBe(403);
    const code = async (over: object) => { const r = await regler(boss, reglage(over)); return [r.status, r.body.code]; };
    const ok = { enabled: true, approvalRef: 'Avis fictif 2026-1' };
    expect(await code({ enabled: true })).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code({ months: 12 })).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code(ok)).toEqual([409, 'RETENTION_DRY_RUN_REQUIRED']);
    await db.insert(auditLogs).values({ action: 'privacy.retention_dry_run', meta: { months: 36, excluded: [] }, createdAt: new Date(Date.now() - 8 * 86_400_000) });
    expect(await code(ok)).toEqual([409, 'RETENTION_DRY_RUN_REQUIRED']);
    await regler(boss, reglage({ excludedReferences: ['WSL-LITIGE'] })).expect(200);
    expect((await boss.post(`${URL}/dry-run`)).status).toBe(200);
    // Exclusion retirée depuis l'essai, ou autre durée : l'essai ne vaut plus
    expect(await code(ok)).toEqual([409, 'RETENTION_DRY_RUN_REQUIRED']);
    expect(await code({ ...ok, excludedReferences: ['WSL-LITIGE'], months: 48 })).toEqual([409, 'RETENTION_DRY_RUN_REQUIRED']);
    expect(await code({ ...ok, excludedReferences: ['WSL-LITIGE', 'WSL-AUTRE'] })).toEqual([200, undefined]);
  });
});

it('essai à blanc puis purge : mêmes dossiers ; ouvert, récent, facturé, commande ou exclu : gardé', async () => {
  const s = await scene();
  const boss = await staffAgent('sara@wisal.ma', 'super_admin');
  const vieux = await s.demande('A-VIEUX', { updatedAt: new Date() }); // un travail technique ne compte pas
  await s.fil(vieux);
  await s.piece('lead', vieux);
  const projet = await s.demande('B-PROJET', { rubric: 'design' });
  const [p] = await db.insert(projectRequests).values({ leadId: projet, rubric: 'design', city: 'Rabat', status: 'completed', completedAt: VIEUX, createdAt: VIEUX }).returning();
  await s.piece('project_request', p!.id);
  const recentProjet = await s.demande('GARDE-DEVIS', { rubric: 'design' });
  const [p2] = await db.insert(projectRequests).values({ leadId: recentProjet, rubric: 'design', city: 'Rabat', status: 'cancelled', createdAt: VIEUX }).returning();
  await db.insert(projectEvents).values({ requestId: p2!.id, type: 'cancelled', createdAt: ilYA(2) });
  await s.demande('GARDE-OUVERT', { closedAt: null });
  await s.fil(await s.demande('GARDE-MESSAGE'), ilYA(3));
  await s.demande('GARDE-FACTURE', { invoicedAt: VIEUX });
  await s.demande('GARDE-COMMANDE', { subjectType: 'supply_order', subjectId: 'x' });
  await s.demande('GARDE-LITIGE');
  await s.demande('GARDE-RECENT', { closedAt: ilYA(10) });
  const [seul, ouvert] = [await s.fil(null), await s.fil(null, VIEUX, 'open')];
  const [livre, encours] = [await s.bon('BT-1', 'delivered'), await s.bon('BT-2', 'sent')];
  await s.piece('lab_order', livre);
  const [close, enLigne] = [await s.cession('archived', vieux), await s.cession('published')];
  await regler(boss, reglage({ excludedReferences: ['GARDE-LITIGE'] })).expect(200);

  const essai = (await boss.post(`${URL}/dry-run`).expect(200)).body;
  expect(essai.families).toMatchObject({
    demandes: { count: 2, bytes: 200, oldest: VIEUX.toISOString(), references: ['A-VIEUX', 'B-PROJET'] },
    conversations: { count: 1, references: [seul] },
    bons: { count: 1, bytes: 100, references: ['BT-1'] },
    cessions: { count: 1, bytes: 100, references: [close] },
  });
  expect(JSON.stringify(essai)).not.toMatch(/Amal|Bilan|example\.ma/);
  expect(await restent()).toHaveLength(9);

  await regler(boss, reglage({ enabled: true, approvalRef: 'Avis fictif 2026-1', excludedReferences: ['GARDE-LITIGE'] })).expect(200);
  expect(await purgeRetention(db)).toEqual({ demandes: 2, conversations: 1, bons: 1, cessions: 1 });
  expect(await restent()).toEqual(['GARDE-COMMANDE', 'GARDE-DEVIS', 'GARDE-FACTURE', 'GARDE-LITIGE', 'GARDE-MESSAGE', 'GARDE-OUVERT', 'GARDE-RECENT']);
  expect((await db.select().from(documents)).map((d) => d.contextId)).toEqual([enLigne]);
  expect((await db.select().from(accessRequests)).map((a) => a.listingId)).toEqual([enLigne]);
  expect(await db.select().from(listings)).toHaveLength(2);
  expect((await db.select().from(labOrders)).map((b) => b.id)).toEqual([encours]);
  expect((await db.select().from(conversations)).map((c) => c.id)).toContain(ouvert);
  const journal = await db.select().from(auditLogs).where(eq(auditLogs.action, 'privacy.retention_purged'));
  expect(journal).toHaveLength(4);
  expect(await purgeRetention(db)).toEqual({ demandes: 0, conversations: 0, bons: 0, cessions: 0 });
});

it('échange arrivé pendant la purge : le dossier relu sous verrou est gardé', async () => {
  const s = await scene();
  const id = await s.demande('A');
  await activer();
  const r = await during((tx) => tx.insert(leadEvents).values({ leadId: id, type: 'note', body: 'Rappel du client' }), () => purgeRetention(db));
  expect(r).toMatchObject({ demandes: 0 });
  expect(await restent()).toEqual(['A']);
});
