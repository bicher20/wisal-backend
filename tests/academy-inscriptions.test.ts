/**
 * Lot B2, Academy : ordre des verrous paiement → session → inscription (A15-8), remboursement et liste d'attente (A03-12),
 * messages aux personnes concernées (A03-8, A03-9), inscriptions annulées masquées à l'organisme (A03-4).
 */
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, academyRegistrations, academySessions, emailDeliveries, notifications, payments, staffNotifications, users } from '../src/db/schema.js';
import { commitSessionCancellation, runReminders } from '../src/modules/academy/academy.service.js';
import { computeHash } from '../src/modules/payments/cmi.js';
import type { Queue } from 'bullmq';
import { reconcilierEmails } from '../src/modules/emails/emails.reprise.js';
import { expireAbandonedPayments } from '../src/modules/payments/payments.service.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { FOOTER_SLOT } from '../src/shared/email/design/shell.js';
import { deliverMail, devOutbox, setMailTransport, type Mail } from '../src/shared/email/mailer.js';
import { app, flushOutbox, registeredAgent, resetDb, staffAgent, verrouTenu } from './helpers.js';

const STORE_KEY = 'CLE_MAGASIN_TEST';
const day = 24 * 3600_000;
const inDays = (n: number) => new Date(Date.now() + n * day).toISOString();

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table payment_events, payments restart identity cascade`);
});

let n = 0;
async function attendee() {
  const ag = await registeredAgent({ email: `dr.participant${++n}@example.ma`, organizationName: `Cabinet ${n}` });
  await flushOutbox();
  return ag;
}
async function course(opts: { capacity?: number; price?: number; startsIn?: number } = {}) {
  const org = await registeredAgent({ email: `contact${++n}@implanto-academy.ma`, accountType: 'training_org', organizationName: 'Implanto Academy' });
  await flushOutbox();
  const orgId = (await org.get('/api/academy/manage/organizations')).body.items[0].id as string;
  const c = await org.post('/api/academy/manage/courses', {
    title: 'Chirurgie guidée en implantologie',
    summary: 'Planifier et poser des implants avec un guide chirurgical, du scanner à la pose.',
    description: 'Une journée pratique pour maîtriser la chirurgie guidée : planification numérique, conception du guide, protocole opératoire et cas cliniques.',
    objectives: ['Planifier un cas simple'],
    theme: 'implantologie',
    audiences: ['dentist'],
    format: 'in_person',
    durationHours: 7,
    organizationId: orgId,
  });
  expect(c.status).toBe(201);
  const startsIn = opts.startsIn ?? 10;
  const s = await org.post(`/api/academy/manage/courses/${c.body.id}/sessions`, { startsAt: inDays(startsIn), endsAt: inDays(startsIn + 0.3), city: 'Casablanca', venue: 'Hôtel Hyatt', capacity: opts.capacity ?? 3, price: opts.price ?? 1500 });
  expect(s.status).toBe(201);
  await db.update(academyCourses).set({ status: 'published', publishedAt: new Date() }).where(eq(academyCourses.id, c.body.id));
  devOutbox.length = 0;
  return { org, courseId: c.body.id as string, sessionId: s.body.id as string };
}
const signed = (f: Record<string, string>) => ({ ...f, HASH: computeHash(f, STORE_KEY) });
const approve = (reference: string) =>
  request(app)
    .post('/api/payments/cmi/callback')
    .type('form')
    .send(signed({ oid: reference, amount: '1500.00', currency: '504', ProcReturnCode: '00', Response: 'Approved', TransId: `T${reference.slice(-6)}`, clientid: '600000000' }))
    .then((r) => r.text);
const POSTAUTH = 'ACTION=POSTAUTH';
async function register(ag: Awaited<ReturnType<typeof attendee>>, sessionId: string, paid = false) {
  // Comme le site : l'information sur les coordonnées est lue avant de valider (sa preuve ouvre les coordonnées à l'organisme)
  const [s] = await db.select().from(academySessions).where(eq(academySessions.id, sessionId));
  const { version } = (await ag.get(`/api/academy/courses/${s!.courseId}/contact-notice`)).body;
  const r = await ag.post(`/api/academy/sessions/${sessionId}/register`, { message: 'Je viens avec mon assistante.', contactNoticeVersion: version });
  expect(r.status).toBe(201);
  if (paid) expect(await approve(r.body.payment.reference)).toBe(POSTAUTH);
  return { id: r.body.id as string, status: r.body.status as string, reference: r.body.payment?.reference as string };
}
const reg = async (id: string) => (await db.select().from(academyRegistrations).where(eq(academyRegistrations.id, id)))[0]!;
const notifs = async (email: string) => (await db.select({ type: notifications.type, title: notifications.title, body: notifications.body }).from(notifications).innerJoin(users, eq(users.id, notifications.userId)).where(eq(users.email, email)));
const mailsTo = (email: string) => devOutbox.filter((m) => m.to === email).map((m) => m.subject);
/** Reprise générale du journal (worker) : la tâche perdue est remise en file, puis envoyée tout de suite. */
const reprise = () => reconcilierEmails(db, { getJob: async () => undefined, add: async (_nom: string, m: Mail) => void (await deliverMail(m)) } as unknown as Queue);
const vieillir = () => db.update(emailDeliveries).set({ createdAt: new Date(Date.now() - 16 * 60_000) }).where(eq(emailDeliveries.status, 'queued'));
/** Pied de page : posé une seule fois. */
const pieds = (m: Mail) => (m.html.includes(FOOTER_SLOT) ? 0 : m.html.split('/espace/notifications').length - 1);
const refundAlerts = async (reference: string) => (await db.select().from(staffNotifications)).filter((x) => x.title.includes(reference));

describe('Academy : ordre des verrous (A15-8)', () => {
  it('nouveau paiement, annulation, confirmation et annulation de session n’inversent pas l’ordre de la banque', async () => {
    const { org, sessionId } = await course({ capacity: 10 });
    const dr = await attendee();
    const actions = [
      (id: string) => dr.post(`/api/academy/registrations/${id}/pay`).then((r) => r.status),
      (id: string) => dr.post(`/api/academy/registrations/${id}/cancel`).then((r) => r.status),
      (id: string) => org.post(`/api/academy/manage/registrations/${id}/status`, { status: 'confirmed' }).then((r) => r.status),
      () => org.post(`/api/academy/manage/sessions/${sessionId}/cancel`, { reason: 'Formateur indisponible' }).then((r) => r.status),
    ];
    for (const [i, act] of actions.entries()) {
      const r = await register(i === 0 ? dr : i === 1 ? dr : await attendee(), sessionId);
      const status = await verrouTenu(
        (c) => c.query('select 1 from payments where reference = $1 for update', [r.reference]),
        () => act(r.id),
        (c) => c.query('select 1 from academy_registrations where id = $1 for update', [r.id]),
      );
      expect([200, 201]).toContain(status);
      if (i === 0) await dr.post(`/api/academy/registrations/${r.id}/cancel`).expect(200);
    }
  });

  it('rappel bancaire contre nouveau paiement, puis contre annulation de session : jamais de paiement capturé puis perdu', async () => {
    for (let i = 0; i < 4; i++) {
      const { sessionId } = await course();
      const dr = await attendee();
      const r = await register(dr, sessionId);
      const [cb, pay] = await Promise.all([approve(r.reference), dr.post(`/api/academy/registrations/${r.id}/pay`).then((x) => x)]);
      expect([201, 409]).toContain(pay.status);
      expect(cb === POSTAUTH).toBe(pay.status === 409);
      expect((await reg(r.id)).status).toBe(cb === POSTAUTH ? 'confirmed' : 'pending_payment');
    }
    for (let i = 0; i < 4; i++) {
      const { org, sessionId } = await course();
      const r = await register(await attendee(), sessionId);
      const [cb] = await Promise.all([approve(r.reference), org.post(`/api/academy/manage/sessions/${sessionId}/cancel`, { reason: 'Formateur indisponible' }).then((x) => x)]);
      const [p] = await db.select().from(payments).where(eq(payments.reference, r.reference));
      expect(p!.status === 'paid').toBe(cb === POSTAUTH);
      // Payée : l'inscription le montre et l'équipe a le remboursement à traiter ; sinon annulée, sans débit
      if (cb === POSTAUTH) {
        expect(await reg(r.id)).toMatchObject({ status: 'confirmed', paidOnline: true });
        expect(await refundAlerts(r.reference)).toHaveLength(1);
      } else expect((await reg(r.id)).status).toBe('cancelled');
    }
  });
});

describe('Academy : suites d’un paiement interrompues', () => {
  it('API arrêtée juste après la capture : demande au CRM et e-mails partent au passage suivant, une seule fois', async () => {
    const { sessionId } = await course();
    const dr = await attendee();
    const r = await register(dr, sessionId);
    // Ce que laisse un arrêt entre la validation de la transaction et ses suites
    await db.update(payments).set({ status: 'paid', paidAt: new Date(Date.now() - 20 * 60_000), providerTransId: 'T1' }).where(eq(payments.reference, r.reference));
    await db.update(academyRegistrations).set({ status: 'confirmed', paidOnline: true, paymentDueAt: null }).where(eq(academyRegistrations.id, r.id));
    await db.execute(sql`delete from email_deliveries`);
    devOutbox.length = 0;
    await expireAbandonedPayments(db);
    await expireAbandonedPayments(db);
    expect((await reg(r.id)).leadId).not.toBeNull();
    expect(devOutbox.filter((m) => m.tag === 'academy_registration')).toHaveLength(1);
    expect(devOutbox.filter((m) => m.tag === 'academy_organizer_registration')).toHaveLength(1);
  });
});

describe('Academy : remboursement (A03-12)', () => {
  it('session complète : le premier en attente reçoit la place et un message', async () => {
    const { sessionId } = await course({ capacity: 1 });
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const [a, b] = [await attendee(), await attendee()];
    const r1 = await register(a, sessionId, true);
    const r2 = await register(b, sessionId);
    expect(r2.status).toBe('waitlisted');
    devOutbox.length = 0;
    const [p] = await db.select().from(payments).where(eq(payments.reference, r1.reference));
    await boss.post(`/api/admin/payments/${p!.id}/refund`, { note: 'Annulation dans les délais' }).expect(200);
    expect((await reg(r1.id)).status).toBe('cancelled');
    expect(await reg(r2.id)).toMatchObject({ status: 'pending_payment', promotedAt: expect.any(Date) });
    expect((await db.select().from(academySessions))[0]!.seatsTaken).toBe(1);
    expect(mailsTo(b.user.email as string)).toEqual([expect.stringContaining('Une place s’est libérée')]);
    expect((await notifs(a.user.email as string)).map((x) => x.title)).toContain('Votre inscription a été annulée');
  });
});

describe('Academy : personnes prévenues (A03-8, A03-9)', () => {
  it('l’organisme annule ou confirme : le participant est prévenu ; le participant annule : l’organisme est prévenu', async () => {
    const { org, sessionId } = await course({ capacity: 1, price: 0 });
    const [a, b] = [await attendee(), await attendee()];
    const r1 = await register(a, sessionId);
    const r2 = await register(b, sessionId);
    devOutbox.length = 0;
    await a.post(`/api/academy/registrations/${r1.id}/cancel`).expect(200);
    const orgNotifs = await notifs(org.user.email as string);
    expect(orgNotifs.filter((x) => x.type === 'academy.registration_cancelled')).toEqual([expect.objectContaining({ title: 'Un participant a annulé son inscription' })]);
    expect(await notifs(a.user.email as string)).not.toContainEqual(expect.objectContaining({ type: 'academy.registration_cancelled' }));

    // b a été promu ; l'organisme l'annule à son tour
    expect((await reg(r2.id)).status).toBe('confirmed');
    await org.post(`/api/academy/manage/registrations/${r2.id}/status`, { status: 'cancelled' }).expect(200);
    expect(await notifs(b.user.email as string)).toContainEqual(expect.objectContaining({ type: 'academy.registration_cancelled', title: 'Votre inscription a été annulée' }));
    expect((await notifs(org.user.email as string)).filter((x) => x.type === 'academy.registration_cancelled')).toHaveLength(1);

    // Confirmation manuelle depuis la liste d'attente
    const [c, d] = [await attendee(), await attendee()];
    await register(c, sessionId);
    const r4 = await register(d, sessionId);
    await db.update(academySessions).set({ capacity: 2 }).where(eq(academySessions.id, sessionId));
    devOutbox.length = 0;
    await org.post(`/api/academy/manage/registrations/${r4.id}/status`, { status: 'confirmed' }).expect(200);
    expect(await notifs(d.user.email as string)).toContainEqual(expect.objectContaining({ type: 'academy.registration_confirmed' }));
    expect(mailsTo(d.user.email as string)).toEqual([expect.stringContaining('Inscription confirmée')]);
  });

  it('inscription payée en ligne puis annulée, ou session annulée : l’équipe a le remboursement à examiner', async () => {
    const { org, sessionId } = await course();
    const [a, b] = [await attendee(), await attendee()];
    const r1 = await register(a, sessionId, true);
    const r2 = await register(b, sessionId, true);
    await a.post(`/api/academy/registrations/${r1.id}/cancel`).expect(200);
    expect(await refundAlerts(r1.reference)).toHaveLength(1);
    expect(await refundAlerts(r2.reference)).toHaveLength(0);
    await org.post(`/api/academy/manage/sessions/${sessionId}/cancel`, { reason: 'Formateur indisponible' }).expect(200);
    expect(await refundAlerts(r1.reference)).toHaveLength(1);
    expect(await refundAlerts(r2.reference)).toHaveLength(1);
  });

  it('session déplacée : les inscrits reçoivent les nouvelles informations et les rappels repartent ; capacité seule : aucun message', async () => {
    const { org, sessionId } = await course({ price: 0, startsIn: 5 });
    const a = await attendee();
    await register(a, sessionId);
    expect(await runReminders(db)).toEqual({ d7: 1, d1: 0 });
    devOutbox.length = 0;
    const patch = (body: object) => org.a.patch(`/api/academy/manage/sessions/${sessionId}`).set('X-CSRF-Token', org.csrf).send(body).expect(200);
    const [before] = await db.select().from(academySessions).where(eq(academySessions.id, sessionId));
    await patch({ capacity: 5, venue: before!.venue, startsAt: before!.startsAt.toISOString() });
    expect(mailsTo(a.user.email as string)).toEqual([]);
    await patch({ startsAt: inDays(6), endsAt: inDays(6.3), venue: 'Palais des congrès' });
    expect(await notifs(a.user.email as string)).toContainEqual(expect.objectContaining({ type: 'academy.session_updated', title: 'Session modifiée : vérifiez la date et le lieu' }));
    const mail = devOutbox.find((m) => m.to === a.user.email);
    expect(mail?.text).toContain('Palais des congrès');
    expect(await runReminders(db)).toEqual({ d7: 1, d1: 0 });
  });

  it('archivage refusé tant qu’une session à venir a des inscrits ; formation retirée par l’équipe : les rappels partent quand même', async () => {
    const { org, courseId, sessionId } = await course({ price: 0, startsIn: 5 });
    const a = await attendee();
    const r = await register(a, sessionId);
    const refused = await org.post(`/api/academy/manage/courses/${courseId}/archive`);
    expect([refused.status, refused.body.code]).toEqual([409, 'COURSE_HAS_ATTENDEES']);
    await db.update(academyCourses).set({ status: 'archived' }).where(eq(academyCourses.id, courseId));
    expect(await runReminders(db)).toEqual({ d7: 1, d1: 0 });
    await db.update(academyCourses).set({ status: 'published' }).where(eq(academyCourses.id, courseId));
    await a.post(`/api/academy/registrations/${r.id}/cancel`).expect(200);
    expect((await org.post(`/api/academy/manage/courses/${courseId}/archive`)).body.status).toBe('archived');
  });
});

describe('Academy : session annulée ou reportée, inscrits payés', () => {
  const cancelUrl = (id: string) => `/api/academy/manage/sessions/${id}/cancel`;
  const reason = { reason: 'Formateur indisponible' };

  it('annulation interrompue avant la validation : rien n’est annulé, un nouvel essai réussit', async () => {
    const { org, sessionId } = await course();
    const r = await register(await attendee(), sessionId, true);
    await db.execute(sql`create or replace function test_refus() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`);
    await db.execute(sql`create trigger test_refus before insert on staff_notifications for each row execute function test_refus()`);
    try {
      expect((await org.post(cancelUrl(sessionId), reason)).status).toBe(500);
    } finally {
      await db.execute(sql`drop trigger test_refus on staff_notifications`);
    }
    expect((await db.select().from(academySessions))[0]!.status).toBe('scheduled');
    await org.post(cancelUrl(sessionId), reason).expect(200);
    expect(await refundAlerts(r.reference)).toHaveLength(1);
  });

  it('arrêt juste après la validation : alerte et notifications déjà écrites, e-mails repris par la tâche, sans doublon', async () => {
    const { org, sessionId } = await course({ capacity: 1 });
    const [a, b] = [await attendee(), await attendee()];
    const r = await register(a, sessionId, true);
    await register(b, sessionId);
    devOutbox.length = 0;
    const [boss] = await db.select({ id: users.id }).from(users).where(eq(users.email, org.user.email as string));
    await commitSessionCancellation(db, boss!.id, sessionId, reason.reason); // l'API s'arrête ici : aucun e-mail
    expect(devOutbox).toHaveLength(0);
    expect(await refundAlerts(r.reference)).toHaveLength(1);
    for (const x of [a, b]) expect((await notifs(x.user.email as string)).filter((i) => i.type === 'academy.session_cancelled')).toHaveLength(1);

    await reprise(); // trop tôt : l'API est peut-être encore en train d'envoyer
    expect(devOutbox).toHaveLength(0);
    await vieillir();
    await reprise();
    await reprise();
    for (const x of [a, b]) expect(mailsTo(x.user.email as string)).toEqual([expect.stringContaining('annulée')]);
    expect(devOutbox[0]!.text).toContain(reason.reason);
    expect(devOutbox.map(pieds)).toEqual([1, 1]);
    expect((await org.post(cancelUrl(sessionId), reason)).status).toBe(409);
    // Le participant annule ensuite lui-même : pas de second signalement
    await a.post(`/api/academy/registrations/${r.id}/cancel`).expect(200);
    expect(await refundAlerts(r.reference)).toHaveLength(1);
  });

  it('annulation normale : un seul e-mail par inscrit, même après la tâche de reprise', async () => {
    const { org, sessionId } = await course({ price: 0 });
    const a = await attendee();
    await register(a, sessionId);
    devOutbox.length = 0;
    await org.post(cancelUrl(sessionId), reason).expect(200);
    await vieillir();
    await reprise();
    expect(mailsTo(a.user.email as string)).toHaveLength(1);
    expect(pieds(devOutbox[0]!)).toBe(1);
  });

  it('session payée reportée : équipe prévenue, inscrit informé de son choix ; lieu seul modifié : pas d’alerte', async () => {
    const { org, sessionId } = await course();
    const [a, b] = [await attendee(), await attendee()];
    const paid = await register(a, sessionId, true);
    await register(b, sessionId); // pas encore payée
    const patch = (body: object) => org.a.patch(`/api/academy/manage/sessions/${sessionId}`).set('X-CSRF-Token', org.csrf).send(body).then((r) => r);
    expect((await patch({ venue: 'Palais des congrès' })).status).toBe(200);
    expect(await refundAlerts(paid.reference)).toHaveLength(0);
    expect((await patch({ startsAt: inDays(20), endsAt: inDays(20.3) })).status).toBe(200);
    const [alert] = await refundAlerts(paid.reference);
    expect(alert).toMatchObject({ title: expect.stringContaining('Session payée reportée'), link: '/paiements' });
    const told = (await notifs(a.user.email as string)).find((x) => x.type === 'academy.session_postponed');
    expect(told?.body).toMatch(/garder votre place/);
    expect(told?.body).toMatch(/remboursement intégral/);
    expect((await notifs(b.user.email as string)).some((x) => x.type === 'academy.session_postponed')).toBe(false);
    // Il choisit le remboursement : il annule, l'équipe a le remboursement à faire
    await a.post(`/api/academy/registrations/${paid.id}/cancel`).expect(200);
    expect((await refundAlerts(paid.reference)).filter((x) => x.title.startsWith('Remboursement'))).toHaveLength(1);
  });

  it('session avec inscrits : pas de déplacement dans le passé (archivage contourné)', async () => {
    const { org, courseId, sessionId } = await course({ price: 0 });
    const a = await attendee();
    const r = await register(a, sessionId);
    const back = () => org.a.patch(`/api/academy/manage/sessions/${sessionId}`).set('X-CSRF-Token', org.csrf).send({ startsAt: inDays(-2), endsAt: inDays(-1) }).then((x) => x);
    const refused = await back();
    expect([refused.status, refused.body.code]).toEqual([409, 'SESSION_IN_PAST']);
    expect((await org.post(`/api/academy/manage/courses/${courseId}/archive`)).body.code).toBe('COURSE_HAS_ATTENDEES');
    await a.post(`/api/academy/registrations/${r.id}/cancel`).expect(200);
    expect((await back()).status).toBe(200); // plus personne : correction libre
  });

  it('pointage corrigé de « présent » à « confirmé » : aucun message de confirmation', async () => {
    const { org, sessionId } = await course({ price: 0 });
    const a = await attendee();
    const r = await register(a, sessionId);
    await db.update(academySessions).set({ startsAt: new Date(Date.now() - 3600_000) }).where(eq(academySessions.id, sessionId));
    devOutbox.length = 0;
    for (const status of ['attended', 'confirmed']) await org.post(`/api/academy/manage/registrations/${r.id}/status`, { status }).expect(200);
    expect(devOutbox).toHaveLength(0);
    expect((await notifs(a.user.email as string)).some((x) => x.type === 'academy.registration_confirmed')).toBe(false);
  });
});

describe('Academy : e-mails de changement et de remboursement (suites B2 et B3)', () => {
  const patch = (org: Awaited<ReturnType<typeof attendee>>, id: string, body: object) => org.a.patch(`/api/academy/manage/sessions/${id}`).set('X-CSRF-Token', org.csrf).send(body).expect(200);
  const rembourser = async (reference: string) => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    const [p] = await db.select().from(payments).where(eq(payments.reference, reference));
    await boss.post(`/api/admin/payments/${p!.id}/refund`, { note: 'Remboursé dans l’espace CMI' }).expect(200);
  };

  it('session modifiée : un e-mail à chaque inscrit ; choix du remboursement seulement si payé et date changée ; lien réservé aux confirmés', async () => {
    const { org, sessionId } = await course({ capacity: 2 });
    const [paye, enAttente, liste] = [await attendee(), await attendee(), await attendee()];
    await register(paye, sessionId, true);
    await register(enAttente, sessionId);
    expect((await register(liste, sessionId)).status).toBe('waitlisted');
    const lien = 'https://visio.example.ma/salle-42';
    devOutbox.length = 0;
    await patch(org, sessionId, { venue: 'Palais des congrès', onlineUrl: lien });
    const de = (x: { user: Record<string, unknown> }) => devOutbox.filter((m) => m.to === x.user.email);
    for (const x of [paye, enAttente, liste]) {
      expect(de(x).map((m) => m.subject)).toEqual([expect.stringContaining('Session modifiée')]);
      expect(de(x)[0]!.text).toContain('Palais des congrès');
      expect(de(x)[0]!.text).not.toContain('garder votre place');
    }
    expect([paye, enAttente, liste].map((x) => de(x)[0]!.html.includes(lien))).toEqual([true, false, false]);
    expect(de(liste)[0]!.text).toContain('en liste d’attente');

    devOutbox.length = 0;
    await patch(org, sessionId, { startsAt: inDays(20), endsAt: inDays(20.3) });
    expect(de(paye)).toHaveLength(1);
    expect(de(paye)[0]!.text).toContain('garder votre place');
    expect(de(paye)[0]!.text).toContain('remboursement intégral');
    for (const x of [enAttente, liste]) expect(de(x)[0]!.text).not.toContain('garder votre place');
  });

  it('inscription annulée par l’organisme : e-mail ; remboursement constaté, même après une annulation par le participant : e-mail', async () => {
    const { org, sessionId } = await course();
    const [a, b] = [await attendee(), await attendee()];
    const [ra, rb] = [await register(a, sessionId, true), await register(b, sessionId, true)];
    devOutbox.length = 0;
    await org.post(`/api/academy/manage/registrations/${ra.id}/status`, { status: 'cancelled' }).expect(200);
    expect(mailsTo(a.user.email as string)).toEqual([expect.stringContaining('Inscription annulée')]);
    expect(devOutbox[0]!.text).toContain('examine votre remboursement');
    await b.post(`/api/academy/registrations/${rb.id}/cancel`).expect(200);
    expect(mailsTo(b.user.email as string)).toEqual([]); // il vient de le faire lui-même
    devOutbox.length = 0;
    await rembourser(rb.reference);
    expect(mailsTo(b.user.email as string)).toEqual([expect.stringContaining('Inscription annulée')]);
    expect(devOutbox.find((m) => m.to === b.user.email)!.text).toContain('paiement par carte est remboursé');
  });

  it('remboursement à examiner : e-mail à l’équipe, catégorie propre, écrit avec l’annulation', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    // Réglages enregistrés avant l'ajout de la catégorie : mêmes destinataires que le résumé quotidien
    const c = (recipients: string[]) => ({ enabled: true, recipients });
    await setSetting(db, 'notifications.team', { new_lead: c([]), overdue_callback: c([]), chat_message: c([]), daily_summary: c(['compta@wisal.ma']) } as never, boss.id);
    const { org, sessionId } = await course();
    const r = await register(await attendee(), sessionId, true);
    devOutbox.length = 0;
    await org.post(`/api/academy/manage/sessions/${sessionId}/cancel`, { reason: 'Formateur indisponible' }).expect(200);
    const mail = devOutbox.filter((m) => m.to === 'compta@wisal.ma');
    expect(mail).toHaveLength(1);
    for (const t of [r.reference, 'Formateur indisponible']) expect(mail[0]!.text).toContain(t);
    expect(mail[0]!.text).toMatch(/1[. ]500 MAD/);
    expect((await refundAlerts(r.reference))[0]).toMatchObject({ category: 'payment_refund', emailOutcome: 'sent' });
    const reglages = await boss.get('/api/admin/team-notifications/settings');
    expect(reglages.body.categories.find((x: { category: string }) => x.category === 'payment_refund')).toMatchObject({ recipients: ['compta@wisal.ma'], label: 'Remboursements à examiner' });
  });

  it('e-learning retiré pendant le paiement : aucun débit, et plus de nouveau paiement possible', async () => {
    const { courseId } = await course();
    await db.update(academyCourses).set({ format: 'elearning', elearningUrl: 'https://cours.example.ma', elearningPrice: 1500 }).where(eq(academyCourses.id, courseId));
    const dr = await attendee();
    const r = await dr.post(`/api/academy/courses/${courseId}/enroll`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await db.update(academyCourses).set({ status: 'archived' }).where(eq(academyCourses.id, courseId));
    expect(await approve(r.body.payment.reference)).not.toBe(POSTAUTH);
    expect((await dr.post(`/api/academy/registrations/${r.body.id}/pay`)).body.code).toBe('CANNOT_PAY');
  });

  it('formation d’un organisme : créée avec son droit, ou pas du tout', async () => {
    const { org } = await course();
    const orgId = (await org.get('/api/academy/manage/organizations')).body.items[0].id as string;
    const avant = (await db.select().from(academyCourses)).length;
    await db.execute(sql`create or replace function test_refus() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`);
    await db.execute(sql`create trigger test_refus before insert on outbox for each row execute function test_refus()`);
    try {
      const res = await org.post('/api/academy/manage/courses', { title: 'Endodontie moderne', summary: 'Préparer et obturer les canaux avec les instruments actuels.', description: 'Une journée pratique pour revoir la préparation canalaire, l’irrigation et l’obturation, avec des cas cliniques commentés.', objectives: ['Préparer un canal'], theme: 'implantologie', audiences: ['dentist'], format: 'in_person', durationHours: 7, organizationId: orgId });
      expect(res.status).toBe(500);
    } finally {
      await db.execute(sql`drop trigger test_refus on outbox`);
    }
    expect(await db.select().from(academyCourses)).toHaveLength(avant);
  });

  it('rappels interrompus au milieu : la reprise termine la liste, sans second e-mail ; session déplacée : nouveau rappel', async () => {
    const { org, sessionId } = await course({ price: 0, startsIn: 5 });
    const inscrits = [await attendee(), await attendee(), await attendee()];
    for (const x of inscrits) await register(x, sessionId);
    const recus: string[] = [];
    let refus = true;
    setMailTransport(async (m) => {
      if (refus && recus.length === 1) throw new Error('arrêt simulé');
      recus.push(m.to);
      return { id: null };
    });
    try {
      await runReminders(db).catch(() => undefined);
      refus = false;
      await runReminders(db);
      await runReminders(db);
      // Tous inscrits au journal une seule fois : celui en échec est relancé par la file
      const lignes = async () => (await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'academy_reminder_d7'))).map((l) => l.recipients[0]).sort();
      expect(await lignes()).toEqual(inscrits.map((x) => x.user.email).sort());
      expect(new Set(recus).size).toBe(recus.length);
      await patch(org, sessionId, { startsAt: inDays(6), endsAt: inDays(6.3) });
      expect(await runReminders(db)).toEqual({ d7: 3, d1: 0 });
      expect(await lignes()).toHaveLength(6);
    } finally {
      setMailTransport();
    }
  });
});

describe('Academy : coordonnées (A03-4)', () => {
  it('nom seul tant que l’inscription n’est pas confirmée ; e-mail, téléphone et message ensuite (liste et CSV)', async () => {
    const { org, sessionId } = await course({ capacity: 2 });
    const [paid, pending, waiting] = [await attendee(), await attendee(), await attendee()];
    await register(paid, sessionId, true);
    const p = await register(pending, sessionId);
    const w = await register(waiting, sessionId);
    expect([p.status, w.status]).toEqual(['pending_payment', 'waitlisted']);
    const view = async () => {
      const { items } = (await org.get(`/api/academy/manage/sessions/${sessionId}/registrations`)).body as { items: Record<string, string | null>[] };
      return { by: (s: string) => items.find((i) => i.status === s), csv: (await org.get(`/api/academy/manage/sessions/${sessionId}/registrations.csv`)).text };
    };
    const before = await view();
    expect(before.by('confirmed')).toMatchObject({ email: paid.user.email, phone: expect.any(String), message: expect.any(String) });
    for (const s of ['pending_payment', 'waitlisted']) expect(before.by(s)).toMatchObject({ firstName: expect.any(String), lastName: expect.any(String), email: null, phone: null, message: null });
    expect(before.csv).toContain(paid.user.email);
    for (const x of [pending, waiting]) expect(before.csv).not.toContain(x.user.email);
    expect(await approve(p.reference)).toBe(POSTAUTH);
    expect((await view()).csv).toContain(pending.user.email);
  });


  it('une inscription annulée disparaît de la liste et du CSV de l’organisme', async () => {
    const { org, sessionId } = await course({ price: 0 });
    const [a, b] = [await attendee(), await attendee()];
    const r1 = await register(a, sessionId);
    await register(b, sessionId);
    await a.post(`/api/academy/registrations/${r1.id}/cancel`).expect(200);
    const list = await org.get(`/api/academy/manage/sessions/${sessionId}/registrations`);
    expect(list.body.items.map((i: { email: string }) => i.email)).toEqual([b.user.email]);
    const csv = await org.get(`/api/academy/manage/sessions/${sessionId}/registrations.csv`);
    expect(csv.text).toContain(b.user.email);
    expect(csv.text).not.toContain(a.user.email);
  });
});
