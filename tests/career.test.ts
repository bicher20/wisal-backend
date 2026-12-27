import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { creditTransactions, jobApplications, users } from '../src/db/schema.js';
import { runApplicationReminders } from '../src/modules/career/career.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, flushOutbox, joinOrg, registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
type Ag = Awaited<ReturnType<typeof registeredAgent>>;
type Staff = Awaited<ReturnType<typeof staffAgent>>;

const job = (over: Record<string, unknown> = {}) => ({
  transaction: 'cdi',
  category: 'dental_assistant',
  title: 'Assistante dentaire confirmée',
  description: 'Cabinet moderne à Maârif recherche une assistante dentaire : accueil, aide au fauteuil, stérilisation, gestion des rendez-vous. Expérience souhaitée.',
  city: 'Casablanca',
  price: 5000,
  details: { experienceLevel: 'experienced', schedule: 'full_time', salaryMax: 7000, benefits: ['health_insurance'] },
  ...over,
});

const profile = (over: Record<string, unknown> = {}) => ({
  headline: 'Assistante dentaire, 5 ans en omnipratique',
  profession: 'dental_assistant',
  experienceLevel: 'experienced',
  yearsExperience: 5,
  city: 'Casablanca',
  contractTypes: ['cdi'],
  skills: ['Stérilisation', 'Logiciel de gestion'],
  visibility: 'searchable',
  ...over,
});

async function recruiter(email = 'dr.amal@example.ma') {
  return registeredAgent({ email });
}
async function candidate(email = 'salma@example.ma', over: Record<string, unknown> = {}) {
  return registeredAgent({ email, accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName: 'Alaoui', ...over });
}

async function publishedJob(owner: Ag, mod: Staff, over = {}) {
  const created = await owner.post('/api/career/my-jobs', job(over));
  expect(created.status).toBe(201);
  // Pas de photo exigée pour une offre d'emploi
  await owner.post(`/api/career/my-jobs/${created.body.id}/submit`).expect(200);
  await mod.post(`/api/admin/moderation/listings/${created.body.id}/decision`, { decision: 'approve' }).expect(200);
  return created.body as { id: string; slug: string };
}

async function withCv(c: Ag, over: Record<string, unknown> = {}) {
  await c.a.put('/api/career/profile').set('X-CSRF-Token', c.csrf).send(profile(over)).expect(200);
  await c.a.post('/api/career/profile/cv').set('X-CSRF-Token', c.csrf).attach('cv', pdf, 'CV Salma.pdf').expect(201);
}

const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;

describe('Career : offres et candidatures', () => {
  it('offre publiée sans photo, recherche par niveau, candidature avec CV, pipeline et emails', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await recruiter();
    const j = await publishedJob(dr, mod);
    await publishedJob(dr, mod, { title: 'Stage assistante dentaire étudiante', transaction: 'internship', details: { experienceLevel: 'student', schedule: 'part_time' } });

    const all = await agent().then((g) => g.get('/api/career/jobs'));
    expect(all.body.total).toBe(2);
    const card = all.body.items.find((i: { id: string }) => i.id === j.id);
    expect(card).toMatchObject({ rubric: 'career', price: 5000, job: { experienceLevel: 'experienced', schedule: 'full_time', salaryMax: 7000 } });
    expect((await (await agent()).get('/api/career/jobs?experienceLevel=student')).body.total).toBe(1);
    expect((await (await agent()).get('/api/career/jobs?transaction=internship')).body.items[0].title).toContain('Stage');
    expect((await (await agent()).get(`/api/career/jobs/${j.slug}`)).body.details.benefits).toEqual(['health_insurance']);

    const c = await candidate();
    // Sans CV : refus clair
    expect((await c.post(`/api/career/jobs/${j.id}/apply`, {})).body.code).toBe('CV_REQUIRED');
    await withCv(c);
    devOutbox.length = 0;
    const applied = await c.post(`/api/career/jobs/${j.id}/apply`, { coverLetter: 'Disponible immédiatement.' });
    expect(applied.status).toBe(201);
    expect((await c.post(`/api/career/jobs/${j.id}/apply`, {})).body.code).toBe('ALREADY_APPLIED');
    expect(devOutbox.some((m) => m.to === 'dr.amal@example.ma' && m.tag === 'career_application_new')).toBe(true);
    expect((await c.get(`/api/career/jobs/${j.id}/my-application`)).body.application.status).toBe('submitted');

    const list = await dr.get(`/api/career/my-jobs/${j.id}/applications`);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.counts.submitted).toBe(1);
    const detail = await dr.get(`/api/career/received/${applied.body.id}`);
    expect(detail.body).toMatchObject({ status: 'viewed', coverLetter: 'Disponible immédiatement.', candidate: { email: 'salma@example.ma' }, cv: { filename: 'CV Salma.pdf' } });
    expect((await dr.get(`/api/career/received/${applied.body.id}/cv-link`)).body.url).toMatch(/^\/api\/files\//);

    devOutbox.length = 0;
    await dr.post(`/api/career/received/${applied.body.id}/status`, { status: 'interview', note: 'Très bon profil' }).expect(200);
    expect(devOutbox.some((m) => m.to === 'salma@example.ma' && m.tag === 'career_application_status')).toBe(true);
    const mine = await c.get('/api/career/applications');
    expect(mine.body.items[0]).toMatchObject({ status: 'interview', job: { id: j.id } });
    // La note privée du recruteur n'est jamais exposée au candidat
    expect(JSON.stringify(mine.body)).not.toContain('Très bon profil');

    await c.post(`/api/career/applications/${applied.body.id}/withdraw`).expect(204);
    expect((await dr.post(`/api/career/received/${applied.body.id}/status`, { status: 'offer' })).body.code).toBe('WITHDRAWN');
  });

  it('droits : seuls les comptes recruteurs publient, un tiers ne voit ni les candidatures ni les CV (IDOR)', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await recruiter();
    const j = await publishedJob(dr, mod);
    const c = await candidate();
    await withCv(c);
    const applied = await c.post(`/api/career/jobs/${j.id}/apply`, {});

    expect((await c.post('/api/career/my-jobs', job())).status).toBe(403);
    const other = await recruiter('dr.youssef@example.ma');
    expect((await other.get(`/api/career/my-jobs/${j.id}/applications`)).status).toBe(403);
    expect((await other.get(`/api/career/received/${applied.body.id}`)).status).toBe(403);
    expect((await other.get(`/api/career/received/${applied.body.id}/cv-link`)).status).toBe(403);
    expect((await other.post(`/api/career/received/${applied.body.id}/status`, { status: 'hired' })).status).toBe(403);
    expect((await other.a.patch(`/api/career/my-jobs/${j.id}`).set('X-CSRF-Token', other.csrf).send({ title: 'Offre détournée par un tiers' })).status).toBe(403);
    // Un autre candidat ne peut pas retirer la candidature
    const c2 = await candidate('nora@example.ma', { firstName: 'Nora' });
    expect((await c2.post(`/api/career/applications/${applied.body.id}/withdraw`)).status).toBe(404);
    // Le candidat ne peut pas changer lui-même le statut côté recruteur
    expect((await c.post(`/api/career/received/${applied.body.id}/status`, { status: 'hired' })).status).toBe(403);
  });

  it('un membre nommé recruteur traite les candidatures sans pouvoir modifier l’offre', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await recruiter();
    const j = await publishedJob(dr, mod);
    const c = await candidate();
    await withCv(c);
    const applied = await c.post(`/api/career/jobs/${j.id}/apply`, {});

    const rh = await registeredAgent({ email: 'rh@example.ma', accountType: 'candidate', organizationName: undefined });
    const orgId = (await dr.get('/api/auth/me')).body.organizations[0].id as string;
    expect((await dr.post(`/api/career/organizations/${orgId}/recruiters`, { userId: await userId('rh@example.ma') })).body.code).toBe('NOT_MEMBER');
    await joinOrg(orgId, 'rh@example.ma', 'member');
    expect((await rh.get(`/api/career/received/${applied.body.id}`)).status).toBe(403);
    await dr.post(`/api/career/organizations/${orgId}/recruiters`, { userId: await userId('rh@example.ma') }).expect(201);
    await flushOutbox();
    expect((await rh.get(`/api/career/received/${applied.body.id}`)).status).toBe(200);
    expect((await rh.get('/api/career/my-jobs')).body.items[0]).toMatchObject({ id: j.id, canEdit: false, applications: 1 });
    expect((await rh.a.patch(`/api/career/my-jobs/${j.id}`).set('X-CSRF-Token', rh.csrf).send({ title: 'Modification non autorisée ici' })).status).toBe(403);
    // Un simple membre ne peut pas nommer de recruteur
    expect((await rh.post(`/api/career/organizations/${orgId}/recruiters`, { userId: await userId('rh@example.ma') })).status).toBe(403);
    await dr.a.delete(`/api/career/organizations/${orgId}/recruiters/${await userId('rh@example.ma')}`).set('X-CSRF-Token', dr.csrf).expect(204);
    await flushOutbox();
    expect((await rh.get(`/api/career/received/${applied.body.id}`)).status).toBe(403);
  });
});

describe('Career : CVthèque et crédits', () => {
  it('profil anonyme, déblocage payant une seule fois (même en parallèle), accès conservé, transparence pour le candidat', async () => {
    const dr = await recruiter();
    const c = await candidate();
    await withCv(c);
    const cid = await userId('salma@example.ma');

    const search = await dr.get('/api/career/candidates?profession=dental_assistant&city=Casablanca');
    expect(search.body).toMatchObject({ total: 1, unlockCost: 1, balance: 10 });
    const anon = search.body.items[0];
    expect(anon).toMatchObject({ id: cid, unlocked: false, hasCv: true });
    expect(JSON.stringify(anon)).not.toMatch(/Salma|Alaoui|salma@example\.ma/);
    expect((await dr.get(`/api/career/candidates/${cid}`)).body.access).toBe('anonymous');
    expect((await dr.get(`/api/career/candidates/${cid}/cv-link`)).status).toBe(402);

    // Double clic simultané : un seul débit
    const [u1, u2] = await Promise.all([dr.post(`/api/career/candidates/${cid}/unlock`), dr.post(`/api/career/candidates/${cid}/unlock`)]);
    expect([u1.status, u2.status]).toEqual([200, 200]);
    expect(u1.body.charged + u2.body.charged).toBe(1);
    const drId = await userId('dr.amal@example.ma');
    const spends = await db.select().from(creditTransactions).where(eq(creditTransactions.userId, drId));
    expect(spends.filter((t) => t.reason === 'spend')).toHaveLength(1);

    const again = await dr.post(`/api/career/candidates/${cid}/unlock`);
    expect(again.body).toMatchObject({ charged: 0, balance: 9, access: 'unlocked', contact: { email: 'salma@example.ma', phone: '+212612345678' } });
    expect((await dr.get(`/api/career/candidates/${cid}`)).body.access).toBe('unlocked');
    expect((await dr.get(`/api/career/candidates/${cid}/cv-link`)).status).toBe(200);
    expect((await dr.get('/api/career/candidates')).body.items[0].unlocked).toBe(true);

    const unlocks = await c.get('/api/career/profile/unlocks');
    expect(unlocks.body.items[0]).toMatchObject({ organization: 'Cabinet Dentaire Amal', recruiterFirstName: 'Amal' });
    expect((await c.get('/api/notifications')).body.items.map((n: { type: string }) => n.type)).toContain('career.cv_unlocked');
  });

  it('10 CV offerts ; au onzième, il faut un pack ou une demande à l’équipe', async () => {
    const dr = await recruiter();
    const drId = await userId('dr.amal@example.ma');
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    const ids: string[] = [];
    for (let i = 1; i <= 11; i++) {
      const email = `candidat${i}@example.ma`;
      await withCv(await candidate(email, { firstName: `Candidat${i}` }));
      ids.push(await userId(email));
    }
    for (const id of ids.slice(0, 10)) expect((await dr.post(`/api/career/candidates/${id}/unlock`)).body).toMatchObject({ charged: 1, access: 'unlocked' });

    const onzieme = ids[10]!;
    const refus = await dr.post(`/api/career/candidates/${onzieme}/unlock`);
    expect([refus.status, refus.body.code]).toEqual([402, 'INSUFFICIENT_CREDITS']);
    const vue = await dr.get(`/api/career/candidates/${onzieme}`);
    expect(vue.body.access).toBe('anonymous');
    expect(JSON.stringify(vue.body)).not.toContain('candidat11@example.ma');
    expect((await dr.get(`/api/career/candidates/${onzieme}/cv-link`)).status).toBe(402);
    // Les dix premiers restent ouverts
    expect((await dr.get(`/api/career/candidates/${ids[0]}`)).body.access).toBe('unlocked');

    // Demande à l'équipe, règlement par virement, pack crédité : le onzième s'ouvre
    await dr.post('/api/credits/request', { packKey: 'starter' }).expect(201);
    await sales.post(`/api/admin/credits/${drId}`, { amount: 10, channel: 'bank_transfer', packKey: 'starter', note: 'Virement 4471' }).expect(201);
    expect((await dr.post(`/api/career/candidates/${onzieme}/unlock`)).body).toMatchObject({ charged: 1, balance: 9, access: 'unlocked' });
  }, 60_000);

  it('crédits insuffisants, profils non publics, comptes non recruteurs', async () => {
    const dr = await recruiter();
    const drId = await userId('dr.amal@example.ma');
    await db.delete(creditTransactions).where(eq(creditTransactions.userId, drId));
    const c = await candidate();
    await withCv(c);
    const cid = await userId('salma@example.ma');
    expect((await dr.post(`/api/career/candidates/${cid}/unlock`)).body.code).toBe('INSUFFICIENT_CREDITS');
    expect((await dr.get(`/api/career/candidates/${cid}`)).body.access).toBe('anonymous');

    // Profil « candidatures seulement » : absent de la CVthèque et non débloquable
    await c.a.put('/api/career/profile').set('X-CSRF-Token', c.csrf).send(profile({ visibility: 'applications_only' })).expect(200);
    expect((await dr.get('/api/career/candidates')).body.total).toBe(0);
    expect((await dr.get(`/api/career/candidates/${cid}`)).status).toBe(404);
    expect((await dr.post(`/api/career/candidates/${cid}/unlock`)).status).toBe(404);

    // Un candidat n'accède pas à la CVthèque
    const c2 = await candidate('nora@example.ma', { firstName: 'Nora' });
    expect((await c2.get('/api/career/candidates')).status).toBe(403);
    expect((await c2.post(`/api/career/candidates/${cid}/unlock`)).status).toBe(403);
  });

  it('un candidat qui postule est visible gratuitement par le recruteur de l’offre', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await recruiter();
    const j = await publishedJob(dr, mod);
    const c = await candidate();
    await withCv(c, { visibility: 'applications_only' });
    await c.post(`/api/career/jobs/${j.id}/apply`, {}).expect(201);
    const cid = await userId('salma@example.ma');
    const view = await dr.get(`/api/career/candidates/${cid}`);
    expect(view.body).toMatchObject({ access: 'applicant', contact: { email: 'salma@example.ma' } });
    expect((await dr.get(`/api/career/candidates/${cid}/cv-link`)).status).toBe(200);
    const other = await recruiter('dr.youssef@example.ma');
    expect((await other.get(`/api/career/candidates/${cid}`)).status).toBe(404);
  });
});

describe('Career : relances, alertes, accompagnement et Campus', () => {
  it('relance une seule fois le recruteur pour les candidatures sans réponse', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const dr = await recruiter();
    const j = await publishedJob(dr, mod);
    const c = await candidate();
    await withCv(c);
    await c.post(`/api/career/jobs/${j.id}/apply`, {}).expect(201);
    expect(await runApplicationReminders(db)).toBe(0);
    await db.update(jobApplications).set({ createdAt: new Date(Date.now() - 4 * 24 * 3600_000) });
    devOutbox.length = 0;
    expect(await runApplicationReminders(db)).toBe(1);
    expect(devOutbox.filter((m) => m.tag === 'career_application_reminder')).toHaveLength(1);
    expect(await runApplicationReminders(db)).toBe(0);
  });

  it('alerte emploi et recrutement accompagné (lead CRM)', async () => {
    const dr = await recruiter();
    const c = await candidate();
    expect((await c.post('/api/alerts', { rubric: 'career', name: 'Assistante Casablanca', filters: { city: 'Casablanca', experienceLevel: 'experienced' } })).status).toBe(201);
    expect((await c.post('/api/alerts', { rubric: 'career', name: 'Mauvais filtre', filters: { experienceLevel: 'astronaute' } })).status).toBe(400);
    const assist = await dr.post('/api/career/assist', { message: 'Nous cherchons un orthodontiste à Rabat, pouvez-vous nous aider ?' });
    expect(assist.status).toBe(201);
    expect(assist.body.reference).toMatch(/^WSL-/);
    expect((await c.post('/api/career/assist', { message: 'Je veux recruter quelqu’un vite.' })).status).toBe(403);
  });

  it('événements Campus : gérés par l’équipe éditoriale, seuls les publiés à venir sont publics', async () => {
    const editor = await staffAgent('lina@wisal.ma', 'editor');
    const soon = new Date(Date.now() + 10 * 24 * 3600_000).toISOString();
    const created = await editor.post('/api/admin/campus/events', { title: 'Forum des métiers dentaires', kind: 'fair', description: 'Rencontres entre étudiants et cabinets recruteurs.', city: 'Rabat', startsAt: soon, status: 'published' });
    expect(created.status).toBe(201);
    await editor.post('/api/admin/campus/events', { title: 'Brouillon non publié', kind: 'workshop', description: 'Atelier encore en préparation interne.', city: 'Rabat', startsAt: soon });
    const pub = await (await agent()).get('/api/campus/events');
    expect(pub.body.items).toHaveLength(1);
    expect(pub.body.items[0]).not.toHaveProperty('createdById');
    expect((await (await agent()).get(`/api/campus/events/${created.body.slug}`)).body.title).toBe('Forum des métiers dentaires');
    const dr = await recruiter();
    expect((await dr.post('/api/admin/campus/events', { title: 'Tentative non autorisée', kind: 'fair', description: 'Pas le droit de créer ceci.', city: 'Rabat', startsAt: soon })).status).toBe(403);
    expect((await editor.post('/api/admin/campus/events', { title: 'Dates incohérentes', kind: 'fair', description: 'La fin précède le début ici.', city: 'Rabat', startsAt: soon, endsAt: new Date().toISOString() })).status).toBe(400);
  });
});
