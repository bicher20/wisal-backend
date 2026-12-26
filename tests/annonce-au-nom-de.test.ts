import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { equipCategories, leads, listings, memberships, products } from '../src/db/schema.js';
import { equipe, sale, send, type Ag } from './cession.helpers.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Annonce créée par l'équipe au nom d'une structure (A22, Q1), et recherches de l'admin (Q4). */
beforeEach(resetDb);

const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];

describe('au nom d’une structure : le compte choisi en est responsable, comme s’il publiait lui-même (Q1)', () => {
  async function scene() {
    const c = await equipe();
    const mod = (await staffAgent('nadia@wisal.ma', 'moderator')) as Ag;
    const creer = (organizationId: string | null, over: object = {}) => mod.post('/api/admin/content/listings', { rubric: 'transfer', ownerId: c.karimId, organizationId, data: sale, ...over });
    const role = (r: 'admin' | 'member') => db.update(memberships).set({ role: r }).where(and(eq(memberships.userId, c.karimId), eq(memberships.organizationId, c.orgId)));
    return { ...c, mod, creer, role };
  }

  it('responsable au moment de la demande, simple membre à la création : refus, aucune annonce ; en son nom : accepté', async () => {
    const s = await scene();
    const demander = () => s.karim.post('/api/leads', { rubric: 'transfer', type: 'cession_cabinet', city: 'Rabat', message: `Je cède ${Math.random()}`, organizationId: s.orgId });
    expect((await demander()).status).toBe(201);
    expect((await db.select().from(leads))[0]!.data).toMatchObject({ onBehalfOf: 'organization', organizationId: s.orgId });
    await s.role('member');
    // La demande suit la même règle
    expect((await demander()).status).toBe(403);
    for (const rubric of ['transfer', 'immo'] as const) {
      const data = rubric === 'immo' ? { transaction: 'rent', category: 'medical_floor', title: 'Plateau médical à louer', description: 'Plateau lumineux au deuxième étage avec ascenseur, arrivées d’eau prêtes.', city: 'Rabat', surfaceM2: 90 } : sale;
      expect(code(await s.creer(s.orgId, { rubric, data })), rubric).toEqual([400, 'ORGANIZATION_NOT_MANAGED']);
    }
    expect(await db.select().from(listings)).toEqual([]);
    const seul = await s.creer(null);
    expect(seul.status, JSON.stringify(seul.body)).toBe(201);
    expect((await s.row(seul.body.id)).organizationId).toBeNull();
    // Rattachement après coup : même règle ; une annonce déjà rattachée reste modifiable
    const modifier = (body: object) => send(s.mod, 'patch', `/api/admin/content/listings/${seul.body.id}`, { data: {}, ...body });
    expect(code(await modifier({ organizationId: s.orgId }))).toEqual([400, 'ORGANIZATION_NOT_MANAGED']);
    await db.update(listings).set({ organizationId: s.orgId });
    expect((await modifier({ organizationId: s.orgId, data: { title: 'Cabinet à céder à Rabat' } })).status).toBe(200);
  });

  it('responsable : annonce rattachée dès sa création, choix gardé au nom de l’équipe ; compte d’une autre structure : refusé', async () => {
    const s = await scene();
    const r = await s.creer(s.orgId);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await s.row(r.body.id)).organizationId).toBe(s.orgId);
    const tiers = await registeredAgent({ email: 'tiers@example.ma' });
    const autre = (await tiers.get('/api/auth/me')).body.organizations[0].id as string;
    expect(code(await s.creer(autre))).toEqual([400, 'ORGANIZATION_MISMATCH']);
  });

  it('rôle retiré pendant la création : la création attend, puis voit le nouveau rôle', async () => {
    const s = await scene();
    const r = await during(
      (tx) => tx.update(memberships).set({ role: 'member' }).where(and(eq(memberships.userId, s.karimId), eq(memberships.organizationId, s.orgId))),
      () => s.creer(s.orgId).then((x) => x),
    );
    expect(code(r)).toEqual([400, 'ORGANIZATION_NOT_MANAGED']);
    expect(await db.select().from(listings)).toEqual([]);
  });
});

it('recherches de l’équipe : « _ » et « % » cherchés tels quels ; compte par identifiant exact, avec son rôle (Q4)', async () => {
  const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
  const jean = await registeredAgent({ email: 'jean_k@example.ma', firstName: 'Jean', lastName: 'Kadiri', organizationName: 'Cabinet 100% Dentaire' });
  await registeredAgent({ email: 'jeanxk@example.ma', firstName: 'Jeanne', lastName: 'Xk', organizationName: 'Cabinet 100 Dentaire' });
  const id = (await jean.get('/api/auth/me')).body.id as string;
  const lire = async (url: string) => (await boss.get(url).expect(200)).body.items as Record<string, unknown>[];
  const q = encodeURIComponent;
  for (const url of [`/api/admin/content/owners?q=${q('jean_k@')}`, `/api/admin/content/owners?q=${id}`]) expect(await lire(url), url).toMatchObject([{ id, organizations: [{ name: 'Cabinet 100% Dentaire', role: 'owner' }] }]);
  expect((await lire(`/api/admin/accounts/users?q=${q('jean_k@')}`)).map((u) => u.email)).toEqual(['jean_k@example.ma']);
  for (const url of ['/api/admin/content/organizations', '/api/admin/accounts/organizations', '/api/admin/partners/organizations']) expect((await lire(`${url}?q=${q('100% D')}`)).map((o) => o.name), url).toEqual(['Cabinet 100% Dentaire']);
  // CRM
  for (const ag of [jean]) await ag.post('/api/leads', { rubric: 'finance', type: 'demande_financement' }).expect(201);
  expect(await lire(`/api/admin/crm/leads?q=${q('jean_k@')}`)).toHaveLength(1);
  expect(await lire(`/api/admin/crm/leads?q=${q('jean%k@')}`)).toHaveLength(0);
  // Équipement
  const [cat] = await db.select().from(equipCategories).limit(1);
  await db.insert(products).values(['A_1', 'AB1'].map((sku) => ({ name: `Fauteuil ${sku}`, slug: sku.toLowerCase(), description: '', categoryId: cat!.id, sku })) as (typeof products.$inferInsert)[]);
  expect((await lire(`/api/admin/equip/products?q=${q('A_1')}`)).map((p) => p.sku)).toEqual(['A_1']);
});
