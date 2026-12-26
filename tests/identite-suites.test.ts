import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, memberships, organizationInvitations, organizations, partners, staffNotifications, users } from '../src/db/schema.js';
import { account } from './annonces.helpers.js';
import { rattachee, type Ag } from './cession.helpers.js';
import { agent, resetDb, staffAgent, validUser, verrouTenu } from './helpers.js';

/** Identité vérifiée : troisième contrôle A21 (Z1 à Z4). */
beforeEach(resetDb);

const send = (ag: Ag, method: 'patch' | 'put' | 'delete', url: string, body: object = {}) => ag.a[method](url).set('X-CSRF-Token', ag.csrf).send(body);
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const orgDe = async (userId: string) => (await db.select({ id: memberships.organizationId }).from(memberships).where(eq(memberships.userId, userId)))[0]!.id;

it('annonce attribuée pendant la suppression du compte de son auteur : aucun interblocage (Z1)', async () => {
  const c = await rattachee();
  await c.partir();
  // Suppression : le compte, puis ses annonces
  const r = await verrouTenu(
    (k) => k.query(`update users set status = 'disabled' where id = $1`, [c.karimId]),
    () => c.trancher('person').then((x) => x),
    (k) => k.query('update listings set address_private = null where owner_id = $1', [c.karimId]),
  );
  expect(code(r)).toEqual([409, 'MEMBER_INACTIVE']);
});

describe('structure et partenaire changés ensemble : personnes, partenaires, structure, dans cet ordre (Z1, B8)', () => {
  async function decor() {
    const dr = await account('dr.amal@example.ma', { organizationName: 'Cabinet Agdal', city: 'Rabat' });
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    const id = await orgDe(dr.id);
    await db.update(users).set({ professionalVerification: 'approved', professionalNumber: 'ORD-1' }).where(eq(users.id, dr.id));
    await db.update(organizations).set({ verificationStatus: 'approved', verifiedAt: new Date() }).where(eq(organizations.id, id));
    const [p] = await db.insert(partners).values({ name: 'Cabinet Agdal', organizationId: id, rubrics: [] }).returning();
    const nom = async () => (await db.select().from(partners).where(eq(partners.id, p!.id)))[0]!.name;
    return { dr, boss, id, nom };
  }
  const personne = (id: string) => ({ sql: 'select 1 from users where id = $1 for no key update', id });
  const accord = (id: string) => ({ sql: 'select 1 from partners where organization_id = $1 for share', id });
  const fiche = (id: string) => ({ sql: 'select 1 from organizations where id = $1 for share', id });

  it.each(['équipe', 'responsable'])('%s : ni une décision sur la personne, ni un accord en cours ne s’y bloquent', async (qui) => {
    const d = await decor();
    const changer = (name: string, city: string) => () => (qui === 'équipe' ? send(d.boss, 'patch', `/api/admin/accounts/organizations/${d.id}`, { name, city }) : send(d.dr, 'patch', `/api/account/organizations/${d.id}`, { name, city })).then((x) => x.status);
    // La première transaction tient l'un, puis demande le suivant : l'ordre inverse donnerait un interblocage
    const essais = [[personne(d.dr.id), accord(d.id), 'Cabinet Àgdal', 'Fès'], [accord(d.id), fiche(d.id), 'Cabinet Agdâl', 'Oujda']] as const;
    for (const [tenu, suivant, name, city] of essais) {
      await db.update(users).set({ professionalVerification: 'approved' }).where(eq(users.id, d.dr.id));
      expect(await verrouTenu((k) => k.query(tenu.sql, [tenu.id]), changer(name, city), (k) => k.query(suivant.sql, [suivant.id]))).toBe(200);
    }
    if (qui === 'équipe') expect(await d.nom()).toBe('Cabinet Agdâl');
  });

  it('un accent changé par le responsable : badge gardé, équipe avisée et partenaire au nom actuel', async () => {
    const d = await decor();
    await db.delete(staffNotifications);
    await send(d.dr, 'patch', `/api/account/organizations/${d.id}`, { name: 'Cabinet Àgdal' }).expect(200);
    expect((await db.select().from(organizations).where(eq(organizations.id, d.id)))[0]!.verificationStatus).toBe('approved');
    expect(await d.nom()).toBe('Cabinet Àgdal');
    expect(await db.select().from(staffNotifications)).not.toEqual([]);
  });
});

describe('écrans de l’équipe (Z2, Z3)', () => {
  it('premier cabinet créé par un collègue : la version lue du praticien en attente ne vaut plus', async () => {
    const dr = await account('dr.amal@example.ma');
    await db.delete(memberships).where(eq(memberships.userId, dr.id));
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    await dr.post('/api/account/verification', { professionalNumber: 'ORD-1' }).expect(202);
    const [lu] = (await boss.get('/api/admin/verifications')).body.items as { updatedAt: string; city: string | null }[];
    expect(lu!.city).toBeNull();
    await boss.post('/api/admin/accounts/organizations', { ownerId: dr.id, type: 'cabinet', name: 'Cabinet Oujda', city: 'Oujda' }).expect(201);
    expect(code(await boss.post(`/api/admin/verifications/${dr.id}`, { decision: 'approve', updatedAt: lu!.updatedAt }))).toEqual([409, 'VERIFICATION_CHANGED']);
  });

  it('structure enregistrée à l’identique : même version, rien au journal', async () => {
    const dr = await account('dr.amal@example.ma', { organizationName: 'Cabinet Agdal', city: 'Rabat' });
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    const id = await orgDe(dr.id);
    const lire = async () => (await db.select().from(organizations).where(eq(organizations.id, id)))[0]!;
    const avant = await lire();
    await send(boss, 'patch', `/api/admin/accounts/organizations/${id}`, { name: 'Cabinet Agdal', city: 'Rabat', type: 'cabinet' }).expect(200);
    expect((await lire()).updatedAt).toEqual(avant.updatedAt);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'organization.updated_by_staff'))).toEqual([]);
  });
});

describe('vrais noms acceptés, imitations refusées (Z4)', () => {
  it('personne : amazighe tapé en grec converti ; vietnamien, turc, azéri, haoussa, akan acceptés ; lettres qui imitent refusées', async () => {
    const dr = await account('dr.amal@example.ma');
    const nommer = async (lastName: string) => { const r = await send(dr, 'patch', '/api/account/profile', { lastName }); return r.status === 200 ? r.body.lastName : r.body.code; };
    expect([await nommer('Yaεqub'), await nommer('Iγil')]).toEqual(['Yaɛqub', 'Iɣil']);
    for (const n of ['Phương', 'Trương', 'Əliyev', 'Kɔfi', 'Ɗan', 'Yılmaz', 'Παπαδόπουλος', 'Иванов']) expect(await nommer(n)).toBe(n);
    for (const n of ['Bеnnani', 'Βennani', 'ʙennani', 'Bennαni']) expect(await nommer(n), n).toBe('VALIDATION_ERROR');
  });

  it('structure : symbole grec isolé accepté ; imitation d’une structure vérifiée refusée', async () => {
    const dr = await account('dr.amal@example.ma', { organizationName: 'Cabinet Un' });
    const id = await orgDe(dr.id);
    const nommer = (name: string) => send(dr, 'patch', `/api/account/organizations/${id}`, { name });
    for (const n of ['Clinique α-Dent', 'Labo µTech', 'Cabinet Ω']) expect((await nommer(n)).status, n).toBe(200);
    for (const n of ['Bаnque Atlas', 'Cαbinet Agdal', 'Αtlas Dentaire']) expect(code(await nommer(n)), n).toEqual([400, 'VALIDATION_ERROR']);
    const autre = await account('autre@example.ma', { organizationName: 'Clinique A-Dent' });
    expect((await nommer('Clinique α-Dent')).status).toBe(200);
    await nommer('Cabinet Un').expect(200);
    await db.update(organizations).set({ verificationStatus: 'approved' }).where(eq(organizations.id, await orgDe(autre.id)));
    expect(code(await nommer('Clinique α-dent'))).toEqual([409, 'NAME_IMITATES']);
    expect(code(await dr.post('/api/account/organizations', { type: 'cabinet', name: 'Clinique α-Dent' }))).toEqual([409, 'NAME_IMITATES']);
    const inscription = await (await agent()).post('/api/auth/register', validUser({ email: 'faux@example.ma', organizationName: 'Clinique α-Dent' }));
    expect(code(inscription)).toEqual([409, 'NAME_IMITATES']);
    // Homonyme écrit en lettres simples : permis, comme avant
    expect((await nommer('Clinique A-Dent')).status).toBe(200);
  });

  it('nom inchangé jamais revalidé : le téléphone et la ville s’enregistrent avec tout le formulaire', async () => {
    const dr = await account('dr.amal@example.ma', { city: 'Rabat' });
    const id = await orgDe(dr.id);
    const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
    await db.update(users).set({ firstName: 'ᴀmal', lastName: 'Bеnnani' }).where(eq(users.id, dr.id));
    await db.update(organizations).set({ name: 'Cαbinet ᴀgdal' }).where(eq(organizations.id, id));
    const profil = { firstName: 'ᴀmal', lastName: 'Bеnnani' };
    expect((await send(dr, 'patch', '/api/account/profile', { ...profil, phone: '0661000001' })).body.phone).toContain('661000001');
    await send(boss, 'patch', `/api/admin/accounts/users/${dr.id}`, { ...profil, phone: '0661000002' }).expect(200);
    await send(dr, 'patch', `/api/account/organizations/${id}`, { name: 'Cαbinet ᴀgdal', city: 'Fès' }).expect(200);
    await send(boss, 'patch', `/api/admin/accounts/organizations/${id}`, { name: 'Cαbinet ᴀgdal', city: 'Meknès' }).expect(200);
    // Changé, il suit la règle, et l'erreur désigne le champ
    const r = await send(dr, 'patch', '/api/account/profile', { ...profil, firstName: 'ᴀmale', phone: '0661000003' });
    expect(code(r)).toEqual([400, 'VALIDATION_ERROR']);
    expect(Object.keys(r.body.fields)).toEqual(['firstName']);
    expect((await db.select().from(users).where(eq(users.id, dr.id)))[0]!.phone).toContain('661000002');
  });
});

it('invitation envoyée, renvoyée ou annulée par l’équipe : son adresse IP est au journal', async () => {
  const dr = await account('dr.amal@example.ma');
  const invitee = await account('salma@example.ma', { accountType: 'candidate', organizationName: undefined });
  const id = await orgDe(dr.id);
  const boss = (await staffAgent('sara@wisal.ma', 'super_admin')) as Ag;
  await send(boss, 'put', `/api/admin/accounts/organizations/${id}/members`, { userId: invitee.id, role: 'member' }).expect(202);
  const [i] = await db.select().from(organizationInvitations);
  const url = `/api/admin/accounts/organizations/${id}/invitations/${i!.id}`;
  await boss.post(`${url}/resend`).expect(202);
  await send(boss, 'delete', url).expect(204);
  const rows = await db.select().from(auditLogs).where(sql`${auditLogs.action} like 'organization.invitation%'`);
  expect(rows).toHaveLength(3);
  expect(rows.filter((r) => !r.ip)).toEqual([]);
});
