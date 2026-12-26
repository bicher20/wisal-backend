import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyRegistrations, academySessions, leads, settings } from '../src/db/schema.js';
import { runReminders } from '../src/modules/academy/academy.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, registeredAgent, resetDb, staffAgent } from './helpers.js';

// Règlement direct auprès de l'organisateur (paiement en ligne désactivé) : le paiement par carte est couvert par backlog-final.test.ts
beforeEach(async () => {
  await resetDb();
  await db.insert(settings).values({ key: 'academy.payments', value: { online: false, waitlistPayHours: 48 } });
});

const day = 24 * 3600_000;
const inDays = (n: number) => new Date(Date.now() + n * day).toISOString();

const courseBody = (over: Record<string, unknown> = {}) => ({
  title: 'Chirurgie guidée en implantologie',
  summary: 'Planifier et poser des implants avec un guide chirurgical, du scanner à la pose.',
  description: 'Une journée pratique pour maîtriser la chirurgie guidée : planification numérique, conception du guide, protocole opératoire et cas cliniques.',
  objectives: ['Planifier un cas simple', 'Choisir le bon guide'],
  theme: 'implantologie',
  audiences: ['dentist'],
  format: 'in_person',
  durationHours: 7,
  trainers: 'Dr Salma Idrissi',
  ...over,
});

const sessionBody = (over: Record<string, unknown> = {}) => ({
  startsAt: inDays(10),
  endsAt: new Date(Date.now() + 10 * day + 7 * 3600_000).toISOString(),
  city: 'Casablanca',
  venue: 'Hôtel Hyatt',
  capacity: 2,
  price: 3500,
  onlineUrl: null,
  ...over,
});

let n = 0;
/** Organisme de formation connecté (compte « training_org » : l'organisation est créée à l'inscription). */
async function organizer(email = 'contact@implanto-academy.ma') {
  const ag = await registeredAgent({ email, accountType: 'training_org', organizationName: 'Implanto Academy' });
  await flushOutbox();
  const orgs = await ag.get('/api/academy/manage/organizations');
  return { ...ag, orgId: orgs.body.items[0].id as string };
}
async function attendee(email?: string) {
  n += 1;
  const ag = await registeredAgent({ email: email ?? `dr.participant${n}@example.ma`, accountType: 'practitioner', organizationName: `Cabinet ${n}` });
  await flushOutbox();
  return ag;
}

/** Formation publiée avec une session (capacité 2 par défaut). */
async function publishedCourse(over: { course?: Record<string, unknown>; session?: Record<string, unknown> } = {}) {
  const org = await organizer();
  const c = await org.post('/api/academy/manage/courses', { ...courseBody(over.course), organizationId: org.orgId });
  expect(c.status).toBe(201);
  const s = await org.post(`/api/academy/manage/courses/${c.body.id}/sessions`, sessionBody(over.session));
  expect(s.status).toBe(201);
  expect((await org.post(`/api/academy/manage/courses/${c.body.id}/submit`)).body.status).toBe('pending_review');
  const mod = await staffAgent('moderation@wisal.ma', 'moderator');
  expect((await mod.post(`/api/admin/academy/courses/${c.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
  return { org, mod, course: c.body as { id: string; slug: string }, session: s.body as { id: string } };
}

describe('Academy : publication et modération', () => {
  it('formation d’un organisme : brouillon → modération → publiée ; invisible avant', async () => {
    const org = await organizer();
    const c = await org.post('/api/academy/manage/courses', { ...courseBody(), organizationId: org.orgId });
    expect(c.status).toBe(201);
    // Envoi impossible sans session à venir
    expect((await org.post(`/api/academy/manage/courses/${c.body.id}/submit`)).body.code).toBe('NO_SESSION');
    await org.post(`/api/academy/manage/courses/${c.body.id}/sessions`, sessionBody({ onlineUrl: 'https://meet.example.com/secret' }));
    await org.post(`/api/academy/manage/courses/${c.body.id}/submit`).expect(200);

    const { a: pub } = await agent();
    await pub.get(`/api/academy/courses/${c.body.slug}`).expect(404);
    expect((await pub.get('/api/academy/courses')).body.total).toBe(0);
    // L'organisateur voit l'aperçu
    expect((await org.get(`/api/academy/courses/${c.body.slug}`)).body.canManage).toBe(true);

    const mod = await staffAgent('moderation@wisal.ma', 'moderator');
    const queue = await mod.get('/api/admin/academy/courses');
    expect(queue.body.items.map((i: { id: string }) => i.id)).toEqual([c.body.id]);
    await mod.post(`/api/admin/academy/courses/${c.body.id}/decision`, { decision: 'reject' }).expect(400);
    await mod.post(`/api/admin/academy/courses/${c.body.id}/decision`, { decision: 'approve' }).expect(200);

    const detail = await pub.get(`/api/academy/courses/${c.body.slug}`).expect(200);
    expect(detail.body.organization.name).toBe('Implanto Academy');
    expect(detail.body.sessions[0].seatsLeft).toBe(2);
    expect(detail.body.sessions[0].onlineUrl).toBeNull(); // lien privé caché au public
    expect(devOutbox.some((m) => m.subject.startsWith('Formation publiée'))).toBe(true);
  });

  it('refus avec motif, correction et renvoi', async () => {
    const org = await organizer();
    const c = await org.post('/api/academy/manage/courses', { ...courseBody(), organizationId: org.orgId });
    await org.post(`/api/academy/manage/courses/${c.body.id}/sessions`, sessionBody());
    await org.post(`/api/academy/manage/courses/${c.body.id}/submit`);
    const mod = await staffAgent('moderation@wisal.ma', 'moderator');
    const r = await mod.post(`/api/admin/academy/courses/${c.body.id}/decision`, { decision: 'reject', reason: 'Préciser le programme.' });
    expect(r.body.status).toBe('rejected');
    const mine = await org.get('/api/academy/manage/courses');
    expect(mine.body.items[0].rejectionReason).toBe('Préciser le programme.');
    expect((await org.post(`/api/academy/manage/courses/${c.body.id}/submit`)).body.status).toBe('pending_review');
  });

  it('formation Wisal publiée directement par l’équipe contenus ; un praticien ne peut pas créer sans organisme', async () => {
    const editor = await staffAgent('contenus@wisal.ma', 'editor');
    const c = await editor.post('/api/academy/manage/courses', courseBody({ format: 'elearning', elearningPrice: 0, elearningUrl: 'https://learn.wisal.ma/hygiene' }));
    expect(c.status).toBe(201);
    expect((await editor.post(`/api/academy/manage/courses/${c.body.id}/submit`)).body.status).toBe('published');
    const doc = await attendee();
    expect((await doc.post('/api/academy/manage/courses', courseBody())).body.code).toBe('ORGANIZATION_REQUIRED');
  });
});

describe('Academy : inscriptions, capacité et liste d’attente', () => {
  it('complet → liste d’attente ; annulation → promotion automatique avec email', async () => {
    const { org, course, session } = await publishedCourse();
    const [a, b, c] = [await attendee(), await attendee(), await attendee()];
    expect((await a.post(`/api/academy/sessions/${session.id}/register`, { message: 'Merci' })).body.status).toBe('confirmed');
    expect((await b.post(`/api/academy/sessions/${session.id}/register`)).body.status).toBe('confirmed');
    const w = await c.post(`/api/academy/sessions/${session.id}/register`);
    expect(w.body.status).toBe('waitlisted');
    // Double inscription refusée
    expect((await a.post(`/api/academy/sessions/${session.id}/register`)).body.code).toBe('ALREADY_REGISTERED');

    const detail = await a.get(`/api/academy/courses/${course.slug}`);
    expect(detail.body.sessions[0]).toMatchObject({ seatsLeft: 0, full: true, myRegistration: { status: 'confirmed' } });

    const mine = await a.get('/api/academy/my-registrations');
    devOutbox.length = 0;
    await a.post(`/api/academy/registrations/${mine.body.items[0].id}/cancel`).expect(200);
    const after = (await c.get('/api/academy/my-registrations')).body.items[0];
    expect(after.status).toBe('confirmed');
    expect(devOutbox.some((m) => m.subject.startsWith('Une place s’est libérée'))).toBe(true);
    const [s] = await db.select().from(academySessions).where(eq(academySessions.id, session.id));
    expect(s!.seatsTaken).toBe(2);

    // L'organisateur voit les inscrits et exporte le CSV
    const regs = await org.get(`/api/academy/manage/sessions/${session.id}/registrations`);
    expect(regs.body.items.filter((i: { status: string }) => i.status === 'confirmed')).toHaveLength(2);
    const csv = await org.get(`/api/academy/manage/sessions/${session.id}/registrations.csv`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Confirmé');
  });

  it('inscriptions simultanées : jamais plus de confirmés que de places', async () => {
    const { session } = await publishedCourse({ session: { capacity: 2 } });
    const people = await Promise.all([1, 2, 3, 4, 5].map((i) => attendee(`dr.simultane${i}@example.ma`)));
    const results = await Promise.all(people.map((p) => p.post(`/api/academy/sessions/${session.id}/register`)));
    const statuses = results.map((r) => r.body.status);
    expect(statuses.filter((s) => s === 'confirmed')).toHaveLength(2);
    expect(statuses.filter((s) => s === 'waitlisted')).toHaveLength(3);
    const [s] = await db.select().from(academySessions).where(eq(academySessions.id, session.id));
    expect(s!.seatsTaken).toBe(2);
  });

  it('augmenter la capacité fait avancer la liste d’attente ; la réduire sous les confirmés est refusé', async () => {
    const { org, session } = await publishedCourse({ session: { capacity: 1 } });
    const [a, b] = [await attendee(), await attendee()];
    await a.post(`/api/academy/sessions/${session.id}/register`);
    expect((await b.post(`/api/academy/sessions/${session.id}/register`)).body.status).toBe('waitlisted');
    await org.a.patch(`/api/academy/manage/sessions/${session.id}`).set('X-CSRF-Token', org.csrf).send({ capacity: 2 }).expect(200);
    expect((await b.get('/api/academy/my-registrations')).body.items[0].status).toBe('confirmed');
    const r = await org.a.patch(`/api/academy/manage/sessions/${session.id}`).set('X-CSRF-Token', org.csrf).send({ capacity: 1 });
    expect(r.body.code).toBe('CAPACITY_BELOW_TAKEN');
  });

  it('chaque inscription crée un lead Academy dans le CRM Wisal et prévient l’organisateur', async () => {
    const { session } = await publishedCourse();
    const a = await attendee();
    devOutbox.length = 0;
    await a.post(`/api/academy/sessions/${session.id}/register`).expect(201);
    const [reg] = await db.select().from(academyRegistrations);
    expect(reg!.leadId).toBeTruthy();
    const [lead] = await db.select().from(leads).where(eq(leads.id, reg!.leadId!));
    expect(lead).toMatchObject({ rubric: 'academy', type: 'inscription_formation', subjectType: 'academy_session', city: 'Casablanca' });
    expect(devOutbox.some((m) => m.to === 'contact@implanto-academy.ma' && m.subject.startsWith('Nouvelle inscription'))).toBe(true);
    expect(devOutbox.some((m) => m.subject.startsWith('Inscription confirmée') && m.text.includes('directement auprès de l’organisateur'))).toBe(true);
  });

  it('règles : organisateur non inscriptible, date limite, session annulée (inscrits prévenus)', async () => {
    const { org, session } = await publishedCourse({ session: { registrationDeadline: inDays(5) } });
    expect((await org.post(`/api/academy/sessions/${session.id}/register`)).body.code).toBe('OWN_COURSE');
    const a = await attendee();
    await a.post(`/api/academy/sessions/${session.id}/register`).expect(201);
    await db.update(academySessions).set({ registrationDeadline: new Date(Date.now() - 1000) }).where(eq(academySessions.id, session.id));
    const b = await attendee();
    expect((await b.post(`/api/academy/sessions/${session.id}/register`)).body.code).toBe('DEADLINE_PASSED');
    devOutbox.length = 0;
    await org.post(`/api/academy/manage/sessions/${session.id}/cancel`, { reason: 'Formateur indisponible' }).expect(200);
    expect(devOutbox.some((m) => m.subject.startsWith('Session annulée') && m.text.includes('Formateur indisponible'))).toBe(true);
  });

  it('e-learning : lien d’accès donné seulement après inscription', async () => {
    const editor = await staffAgent('contenus@wisal.ma', 'editor');
    const c = await editor.post('/api/academy/manage/courses', courseBody({ format: 'elearning', elearningPrice: 0, elearningUrl: 'https://learn.wisal.ma/hygiene' }));
    await editor.post(`/api/academy/manage/courses/${c.body.id}/submit`);
    const a = await attendee();
    expect((await a.get(`/api/academy/courses/${c.body.slug}`)).body.elearningUrl).toBeNull();
    await a.post(`/api/academy/courses/${c.body.id}/enroll`).expect(201);
    expect((await a.post(`/api/academy/courses/${c.body.id}/enroll`)).body.code).toBe('ALREADY_REGISTERED');
    expect((await a.get(`/api/academy/courses/${c.body.slug}`)).body.elearningUrl).toBe('https://learn.wisal.ma/hygiene');
  });
});

describe('Academy : droits (IDOR)', () => {
  it('un autre utilisateur ne gère pas la formation, ne voit pas les inscrits, n’annule pas l’inscription d’autrui', async () => {
    const { course, session } = await publishedCourse();
    const a = await attendee();
    await a.post(`/api/academy/sessions/${session.id}/register`);
    const regId = (await a.get('/api/academy/my-registrations')).body.items[0].id;
    const intrus = await organizer('contact@autre-organisme.ma');
    await intrus.get(`/api/academy/manage/courses/${course.id}`).expect(404);
    await intrus.a.patch(`/api/academy/manage/courses/${course.id}`).set('X-CSRF-Token', intrus.csrf).send({ title: 'Piratée par un tiers' }).expect(404);
    await intrus.post(`/api/academy/manage/courses/${course.id}/sessions`, sessionBody()).expect(404);
    await intrus.get(`/api/academy/manage/sessions/${session.id}/registrations`).expect(404);
    await intrus.get(`/api/academy/manage/sessions/${session.id}/registrations.csv`).expect(404);
    await intrus.post(`/api/academy/manage/sessions/${session.id}/cancel`, { reason: 'Sabotage' }).expect(404);
    await intrus.post(`/api/academy/registrations/${regId}/cancel`).expect(404);
    await intrus.post(`/api/academy/manage/registrations/${regId}/status`, { status: 'attended' }).expect(404);
    // Créer une formation au nom d'un organisme qu'on n'administre pas
    const { orgId } = await organizer('contact@troisieme.ma');
    expect((await intrus.post('/api/academy/manage/courses', { ...courseBody(), organizationId: orgId })).status).toBe(403);
    // Modération réservée à l'équipe
    await intrus.post(`/api/admin/academy/courses/${course.id}/decision`, { decision: 'approve' }).expect(403);
    // Un participant ne pointe pas sa propre présence
    await a.post(`/api/academy/manage/registrations/${regId}/status`, { status: 'attended' }).expect(404);
  });

  it('présence pointée seulement après le début, sur une inscription confirmée', async () => {
    const { org, session } = await publishedCourse();
    const a = await attendee();
    await a.post(`/api/academy/sessions/${session.id}/register`);
    const regId = (await a.get('/api/academy/my-registrations')).body.items[0].id;
    expect((await org.post(`/api/academy/manage/registrations/${regId}/status`, { status: 'attended' })).body.code).toBe('NOT_STARTED');
    await db.update(academySessions).set({ startsAt: new Date(Date.now() - 3600_000) }).where(eq(academySessions.id, session.id));
    expect((await org.post(`/api/academy/manage/registrations/${regId}/status`, { status: 'attended' })).body.status).toBe('attended');
  });

  it('export CSV : les formules sont neutralisées', async () => {
    const { org, session, course } = await publishedCourse();
    const a = await attendee();
    const { version } = (await a.get(`/api/academy/courses/${course.id}/contact-notice`)).body;
    await a.post(`/api/academy/sessions/${session.id}/register`, { message: '=HYPERLINK("http://evil")', contactNoticeVersion: version });
    const csv = await org.get(`/api/academy/manage/sessions/${session.id}/registrations.csv`);
    expect(csv.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });
});

describe('Academy : catalogue et rappels', () => {
  it('filtres ville, format, gratuit, thème et recherche texte', async () => {
    const { org } = await publishedCourse();
    const c2 = await org.post('/api/academy/manage/courses', { ...courseBody({ title: 'Assistanat : accueil et stérilisation', theme: 'assistanat', audiences: ['assistant'], format: 'live_online' }), organizationId: org.orgId });
    await org.post(`/api/academy/manage/courses/${c2.body.id}/sessions`, sessionBody({ city: null, venue: null, price: 0, capacity: null, onlineUrl: 'https://meet.example.com/x' }));
    await org.post(`/api/academy/manage/courses/${c2.body.id}/submit`);
    const mod = await staffAgent('moderation2@wisal.ma', 'moderator');
    await mod.post(`/api/admin/academy/courses/${c2.body.id}/decision`, { decision: 'approve' });

    const { a: pub } = await agent();
    expect((await pub.get('/api/academy/courses')).body.total).toBe(2);
    expect((await pub.get('/api/academy/courses?city=casablanca')).body.items.map((i: { title: string }) => i.title)).toEqual(['Chirurgie guidée en implantologie']);
    expect((await pub.get('/api/academy/courses?format=live_online')).body.total).toBe(1);
    expect((await pub.get('/api/academy/courses?free=true')).body.items[0].minPrice).toBe(0);
    expect((await pub.get('/api/academy/courses?theme=assistanat')).body.total).toBe(1);
    expect((await pub.get('/api/academy/courses?q=st%C3%A9rilisation')).body.total).toBe(1);
    expect((await pub.get('/api/academy/courses?audience=assistant')).body.total).toBe(1);
    expect((await pub.get(`/api/academy/courses?from=${encodeURIComponent(inDays(30))}`)).body.total).toBe(0);
    const meta = await pub.get('/api/academy/meta');
    expect(meta.body.cities).toEqual(['Casablanca']);
    expect((await pub.get('/api/academy/sitemap')).body.items).toHaveLength(2);
  });

  it('rappels J-7 et J-1 envoyés une seule fois', async () => {
    const { session } = await publishedCourse({ session: { startsAt: inDays(5), endsAt: inDays(5.3) } });
    const a = await attendee();
    await a.post(`/api/academy/sessions/${session.id}/register`);
    devOutbox.length = 0;
    expect(await runReminders(db)).toEqual({ d7: 1, d1: 0 });
    expect(await runReminders(db)).toEqual({ d7: 0, d1: 0 });
    // Le jour d'avant
    const later = new Date(Date.now() + 4.5 * day);
    expect(await runReminders(db, later)).toEqual({ d7: 0, d1: 1 });
    expect(await runReminders(db, later)).toEqual({ d7: 0, d1: 0 });
    expect(devOutbox.filter((m) => m.subject.startsWith('Rappel'))).toHaveLength(2);
  });
});
