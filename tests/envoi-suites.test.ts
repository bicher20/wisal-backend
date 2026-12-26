import net from 'node:net';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { academyCourses, academyRegistrations, academySessions, conversations, idempotencyKeys, labOrderMessages, labOrders, labProfiles, leadEvents, leads, memberships, messages, organizations, users } from '../src/db/schema.js';
import { enqueueTuples, orgRef, userRef } from '../src/modules/authz/authz.service.js';
import { resetFgaClient } from '../src/modules/authz/fga.js';
import { createLead } from '../src/modules/leads/leads.service.js';
import { devOutbox, setMailTransport } from '../src/shared/email/mailer.js';
import { flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';
import { attendre } from './tools/processus.js';

/** Clé d'envoi et pannes (controles/B8.md) : rien du réseau dans la transaction, geste inachevé jamais annoncé fait. */
type Ag = Awaited<ReturnType<typeof registeredAgent>>;
const H = 3600_000;
const cle = (n: number | string) => `essai-suite-envoi-${n}`;
const envoyer = (ag: Ag, url: string, corps: object, k: string) => ag.a.post(url).set('X-CSRF-Token', ag.csrf).set('Idempotency-Key', k).send(corps);
const compte = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!;
const fga = env.OPENFGA_API_URL;
const viser = (url: string) => {
  (env as { OPENFGA_API_URL: string }).OPENFGA_API_URL = url;
  resetFgaClient();
};
beforeEach(resetDb);
afterEach(() => {
  viser(fga);
  setMailTransport();
});

async function laboratoire() {
  await registeredAgent();
  const dr = await compte('dr.amal@example.ma');
  const labo = await registeredAgent({ email: 'labo@example.ma', accountType: 'candidate', organizationName: undefined });
  const membre = await compte('labo@example.ma');
  const [org] = await db.insert(organizations).values({ type: 'lab', name: 'Labo' }).returning();
  await db.insert(labProfiles).values({ organizationId: org!.id, slug: 'labo', published: true } as typeof labProfiles.$inferInsert);
  await db.insert(memberships).values({ userId: membre.id, organizationId: org!.id, role: 'admin' });
  const [bon] = await db.insert(labOrders).values({ reference: 'LAB-1', labOrganizationId: org!.id, dentistId: dr.id, patientRef: 'P-12', workType: 'crown' }).returning();
  await enqueueTuples(db, { writes: [{ user: userRef(membre.id), relation: 'admin', object: orgRef(org!.id) }, { user: orgRef(org!.id), relation: 'lab', object: `lab_order:${bon!.id}` }] });
  await flushOutbox();
  return { labo, membre, url: `/api/lab/orders/${bon!.id}/messages`, bon: bon! };
}

describe('aucun appel réseau dans la transaction (B8-1)', () => {
  it('OpenFGA figé, dix messages de laboratoire avec clé : le reste de l’API répond tout de suite', async () => {
    const l = await laboratoire();
    const ouvertes = new Set<net.Socket>();
    const muet = net.createServer((s) => void ouvertes.add(s.on('error', () => undefined)));
    await new Promise<void>((r) => muet.listen(0, '127.0.0.1', r));
    viser(`http://127.0.0.1:${(muet.address() as net.AddressInfo).port}`);
    const envois = Array.from({ length: 10 }, (_, i) => envoyer(l.labo, l.url, { body: `Message ${i}` }, cle(i)).then((r) => r.status));
    try {
      while (ouvertes.size < 10) await attendre(50);
      // Avant tout envoi : le contrôle du droit s'arrête seul après 6 s, une page servie seulement ensuite aurait attendu une connexion
      const r = await Promise.race([l.labo.get('/api/immo/listings').then((x) => x.status), ...envois.map((e) => e.then((s) => `un envoi a fini avant (${s})`)), attendre(8000).then(() => 'aucune réponse')]);
      expect(r).toBe(200);
    } finally {
      muet.close();
      const fermer = setInterval(() => ouvertes.forEach((s) => s.destroy()), 100);
      expect(await Promise.all(envois)).toEqual(Array(10).fill(503));
      clearInterval(fermer);
    }
    expect(await db.select().from(labOrderMessages)).toEqual([]);
    viser(fga);
    await envoyer(l.labo, l.url, { body: 'Message 0' }, cle(0)).expect(201);
  }, 240_000);

  it('accès ou statut changé juste après le contrôle : relu dans la transaction', async () => {
    const l = await laboratoire();
    const parti = await during(
      async (tx) => {
        await tx.select().from(labOrders).where(eq(labOrders.id, l.bon.id)).for('update');
        await tx.delete(memberships).where(eq(memberships.userId, l.membre.id));
      },
      () => envoyer(l.labo, l.url, { body: 'Trop tard' }, cle('labo')).then((r) => r.status),
    );
    expect(parti).toBe(404);
    expect(await db.select().from(labOrderMessages)).toEqual([]);

    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const dr = await compte('dr.amal@example.ma');
    const [c] = await db.insert(conversations).values({ userId: dr.id, subject: 'Question' }).returning();
    const clos = await during((tx) => tx.update(conversations).set({ status: 'closed' }).where(eq(conversations.id, c!.id)), () => envoyer(boss, `/api/admin/chat/${c!.id}/messages`, { body: 'Réponse' }, cle('chat')).then((r) => [r.status, r.body.code]));
    expect(clos).toEqual([409, 'CLOSED']);
    expect(await db.select().from(messages)).toEqual([]);

    // Demande confiée à un membre sans droit commercial, reprise au même instant
    const lina = await staffAgent('lina@wisal.ma', 'editor');
    const lead = await createLead(db, dr.id, { rubric: 'finance', type: 'demande_financement', message: 'M', data: {}, source: {}, partnerConsent: false });
    await db.update(leads).set({ assigneeId: lina.id }).where(eq(leads.id, lead.id));
    await enqueueTuples(db, { writes: [{ user: userRef(lina.id), relation: 'assignee', object: `lead:${lead.id}` }] });
    await flushOutbox();
    const rendu = (body: string, k: string) => envoyer(lina, `/api/admin/crm/leads/${lead.id}/activities`, { type: 'call', body }, cle(k));
    await rendu('Rappelé', 'crm-1').expect(201);
    const repris = await during((tx) => tx.update(leads).set({ assigneeId: null }).where(eq(leads.id, lead.id)), () => rendu('Rappelé encore', 'crm-2').then((r) => r.status));
    expect(repris).toBe(403);
    expect(await db.select().from(leadEvents).where(eq(leadEvents.type, 'call'))).toHaveLength(1);
  });
});

describe('invitation jamais partie : le second envoi la refait (B8-3)', () => {
  async function invitee() {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await staffAgent('lina@wisal.ma', 'editor');
    await db.execute(sql`update otp_codes set consumed_at = now()`);
    devOutbox.length = 0;
    return { boss, url: `/api/admin/staff/${(await compte('lina@wisal.ma')).id}/invite`, partis: (tag: string) => devOutbox.filter((m) => m.tag === tag).length };
  }

  it('file en panne : erreur, puis la même clé envoie, sans attendre le délai entre deux codes ; ensuite seulement la réponse est rejouée', async () => {
    const d = await invitee();
    setMailTransport(() => Promise.reject(new Error('file injoignable')));
    expect((await envoyer(d.boss, d.url, {}, cle(1))).status).toBeGreaterThanOrEqual(500);
    setMailTransport();
    const deux = await envoyer(d.boss, d.url, {}, cle(1));
    expect([deux.status, deux.headers['idempotent-replayed'], d.partis('staff_invite')]).toEqual([204, undefined, 1]);
    const trois = await envoyer(d.boss, d.url, {}, cle(1));
    expect([trois.status, trois.headers['idempotent-replayed'], d.partis('staff_invite')]).toEqual([204, 'true', 1]);
  });

  it('arrêt entre la validation et la file : 409 tant que le premier envoi peut finir, puis le geste est refait', async () => {
    const d = await invitee();
    let bloque = false;
    setMailTransport(() => ((bloque = true), new Promise(() => undefined)));
    void envoyer(d.boss, d.url, {}, cle(1)).then(() => undefined, () => undefined);
    while (!bloque) await attendre(50);
    setMailTransport();
    const pendant = await envoyer(d.boss, d.url, {}, cle(1));
    expect([pendant.status, pendant.body.code]).toEqual([409, 'IDEMPOTENCY_IN_PROGRESS']);
    await db.update(idempotencyKeys).set({ createdAt: new Date(Date.now() - 61_000) });
    await envoyer(d.boss, d.url, {}, cle(1)).expect(204);
    expect(d.partis('staff_invite')).toBe(1);
  });

  it('invitation dans une structure : même règle, et la réponse ne dit rien de l’échec', async () => {
    const dr = await registeredAgent();
    const [org] = await db.select().from(organizations);
    const url = `/api/account/organizations/${org!.id}/members`;
    const corps = { email: 'salma@example.ma', role: 'member' };
    setMailTransport(() => Promise.reject(new Error('file injoignable')));
    await envoyer(dr, url, corps, cle(1)).expect(202);
    setMailTransport();
    devOutbox.length = 0;
    await envoyer(dr, url, corps, cle(1)).expect(202);
    expect(devOutbox.map((m) => [m.tag, m.to])).toEqual([['organization_invite', 'salma@example.ma']]);
  });
});

describe('inscription à une formation, OpenFGA coupé (B8-6)', () => {
  it('un praticien s’inscrit ; l’organisateur est toujours refusé ; l’équipe reçoit 503, sans place prise', async () => {
    const orga = await registeredAgent({ email: 'orga@example.ma', organizationName: 'Organisme' });
    const createur = await compte('orga@example.ma');
    const [org] = await db.select().from(organizations);
    const [c] = await db.insert(academyCourses).values({ slug: 'chirurgie', title: 'Chirurgie', summary: 's', description: 'd', theme: 'implantologie', format: 'in_person', durationHours: 7, organizationId: org!.id, createdById: createur.id, status: 'published', publishedAt: new Date() } as typeof academyCourses.$inferInsert).returning();
    const [s] = await db.insert(academySessions).values({ courseId: c!.id, startsAt: new Date(Date.now() + 240 * H), endsAt: new Date(Date.now() + 246 * H), city: 'Rabat', capacity: 3, price: 0 } as typeof academySessions.$inferInsert).returning();
    const [e] = await db.insert(academyCourses).values({ slug: 'elearning', title: 'E-learning', summary: 's', description: 'd', theme: 'implantologie', format: 'elearning', organizationId: org!.id, createdById: createur.id, status: 'published', publishedAt: new Date() } as typeof academyCourses.$inferInsert).returning();
    const dr = await registeredAgent();
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const places = async () => (await db.select().from(academySessions))[0]!.seatsTaken;
    const [url, suivre] = [`/api/academy/sessions/${s!.id}/register`, `/api/academy/courses/${e!.id}/enroll`];
    viser('http://127.0.0.1:9');
    for (const u of [url, suivre]) {
      const refus = await boss.post(u, {});
      expect([refus.status, refus.body.code]).toEqual([503, 'SERVICE_UNAVAILABLE']);
      expect((await orga.post(u, {})).body.code).toBe('OWN_COURSE');
    }
    expect([await places(), await db.select().from(academyRegistrations)]).toEqual([0, []]);
    await dr.post(url, {}).expect(201);
    await dr.post(suivre, {}).expect(201);
    expect(await places()).toBe(1);
  });
});
