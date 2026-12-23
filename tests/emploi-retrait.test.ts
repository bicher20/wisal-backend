import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { candidateProfiles, cvUnlocks, documents, jobApplicationEvents, jobApplications } from '../src/db/schema.js';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { account, makeListing } from './annonces.helpers.js';
import { agent, resetDb } from './helpers.js';

beforeEach(resetDb);

async function setup(details: Record<string, unknown> = {}) {
  const recruiter = await account('cabinet@example.ma');
  const cand = await account('candidate@example.ma', { accountType: 'candidate', organizationName: undefined, firstName: 'Salma', phone: '06 99 88 77 66' });
  const job = await makeListing(recruiter.id, { rubric: 'career', details });
  await db.insert(candidateProfiles).values({ userId: cand.id, headline: 'TITRE-PROFIL', profession: 'dentist', experienceLevel: 'junior', city: 'Fès', visibility: 'applications_only' });
  const [doc] = await db.insert(documents).values({ contextType: 'career_application', contextId: job.id, storageKey: 'x', filename: 'cv-salma.pdf', mime: 'application/pdf', sizeBytes: 1, sha256: 'x', uploadedById: cand.id }).returning();
  const [app] = await db.insert(jobApplications).values({ listingId: job.id, candidateId: cand.id, coverLetter: 'LETTRE-PRIVEE', cvDocumentId: doc!.id }).returning();
  const status = async () => (await db.select().from(jobApplications).where(eq(jobApplications.id, app!.id)))[0]!.status;
  return { recruiter, cand, job, app: app!, status };
}

describe('candidature retirée (A03-1)', () => {
  it('le recruteur ne lit plus ni coordonnées, ni lettre, ni profil, ni CV', async () => {
    const { recruiter, cand, job, app, status } = await setup();
    const before = await recruiter.get(`/api/career/received/${app.id}`);
    expect(before.body).toMatchObject({ status: 'viewed', coverLetter: 'LETTRE-PRIVEE', candidate: { email: 'candidate@example.ma' }, cv: { filename: 'cv-salma.pdf' } });
    expect((await recruiter.get(`/api/career/received/${app.id}/cv-link`)).status).toBe(200);

    await cand.post(`/api/career/applications/${app.id}/withdraw`).expect(204);
    const after = await recruiter.get(`/api/career/received/${app.id}`);
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({ status: 'withdrawn', coverLetter: null, profile: null, cv: null, candidate: { firstName: 'Salma', email: null, phone: null } });
    const list = await recruiter.get(`/api/career/my-jobs/${job.id}/applications`);
    expect(list.body.items[0]).toMatchObject({ status: 'withdrawn', headline: null, experienceLevel: null, city: null });
    for (const r of [after, list]) expect(JSON.stringify(r.body)).not.toMatch(/LETTRE|TITRE-PROFIL|candidate@|99 ?88|cv-salma/);
    const link = await recruiter.get(`/api/career/received/${app.id}/cv-link`);
    expect([link.status, link.body.code]).toEqual([409, 'WITHDRAWN']);
    expect(await status()).toBe('withdrawn');
  });
});

describe('retrait simultané (A03-15)', () => {
  /** Retrait écrit mais pas encore validé pendant que l'autre requête est déjà partie. */
  async function whileWithdrawing<T>(id: string, run: () => PromiseLike<T>): Promise<T> {
    let pending!: Promise<T>;
    await db.transaction(async (tx) => {
      await tx.update(jobApplications).set({ status: 'withdrawn' }).where(eq(jobApplications.id, id));
      pending = Promise.resolve(run());
      await new Promise((r) => setTimeout(r, 2500));
    });
    return pending;
  }

  it('changement d’étape : 409, le retrait est conservé', async () => {
    const { recruiter, app, status } = await setup();
    const r = await whileWithdrawing(app.id, () => recruiter.post(`/api/career/received/${app.id}/status`, { status: 'interview' }).then((x) => x));
    expect([r.status, r.body.code]).toEqual([409, 'WITHDRAWN']);
    expect(await status()).toBe('withdrawn');
    expect(await db.select().from(jobApplicationEvents)).toHaveLength(0);
  });

  it('première ouverture : le retrait est conservé et rien n’est montré', async () => {
    const { recruiter, app, status } = await setup();
    const r = await whileWithdrawing(app.id, () => recruiter.get(`/api/career/received/${app.id}`).then((x) => x));
    expect(r.body).toMatchObject({ status: 'withdrawn', coverLetter: null, cv: null });
    expect(await status()).toBe('withdrawn');
  });

  it('le retrait aboutit même si le recruteur vient d’ouvrir la candidature', async () => {
    const { cand, app, status } = await setup();
    let pending!: Promise<{ status: number }>;
    await db.transaction(async (tx) => {
      await tx.update(jobApplications).set({ status: 'viewed' }).where(eq(jobApplications.id, app.id));
      pending = Promise.resolve(cand.post(`/api/career/applications/${app.id}/withdraw`).then((x) => x));
      await new Promise((r) => setTimeout(r, 2500));
    });
    expect((await pending).status).toBe(204);
    expect(await status()).toBe('withdrawn');
    expect(await db.select().from(jobApplicationEvents)).toMatchObject([{ fromStatus: 'viewed', toStatus: 'withdrawn' }]);
  });
});

describe('rémunération masquée (A03-5)', () => {
  it('absente de la fiche publique et du tri ; visible pour le recruteur', async () => {
    const { recruiter, job } = await setup({ salaryVisible: false, salaryMax: 45_678, salaryPeriod: 'percent', schedule: 'full_time' });
    const pub = await agent();
    const res = await pub.get(`/api/career/jobs/${job.slug}`);
    expect(res.status).toBe(200);
    expect(res.body.details).toEqual({ salaryVisible: false, schedule: 'full_time' });
    expect(JSON.stringify(res.body)).not.toMatch(/45678|percent|10000/);
    expect((await recruiter.get(`/api/career/my-jobs/${job.id}`)).body.details).toMatchObject({ salaryMax: 45_678, salaryPeriod: 'percent' });
    await makeListing(recruiter.id, { rubric: 'career', title: 'affiché', price: 500, details: { salaryVisible: true } });
    await makeListing(recruiter.id, { rubric: 'career', title: 'affiché par défaut', price: 400, details: {} });
    const titles = (await pub.get('/api/career/jobs?sort=salary_desc')).body.items.map((i: { title: string }) => i.title);
    expect(titles).toEqual(['affiché', 'affiché par défaut', job.title]);
  });
});

describe('texte « Candidatures seulement » (A03-11)', () => {
  it('dit que les recruteurs qui ont déjà débloqué le profil le voient encore', () => {
    const d = CONTENT_INDEX.get('espace.emploi.seuls_les_recruteurs_a_qui_vous_postulez');
    expect(JSON.stringify(d)).toContain('ou qui ont déjà débloqué votre profil');
  });
});

describe('profil déjà débloqué (A03-11)', () => {
  it('reste lisible si le candidat se masque ; jamais pour un autre recruteur ; coupé par la suppression du compte', async () => {
    const recruiter = await account('cabinet@example.ma');
    const other = await account('autre@example.ma');
    const cand = await account('candidate@example.ma', { accountType: 'candidate', organizationName: undefined });
    await db.insert(candidateProfiles).values({ userId: cand.id, headline: 'Assistante', profession: 'dental_assistant', experienceLevel: 'junior', city: 'Fès', visibility: 'searchable' });
    await db.insert(cvUnlocks).values({ recruiterId: recruiter.id, candidateId: cand.id, creditsSpent: 1 });
    const view = async (a: typeof recruiter) => { const r = await a.get(`/api/career/candidates/${cand.id}`); return [r.status, r.body.access]; };
    for (const visibility of ['applications_only', 'hidden'] as const) {
      await db.update(candidateProfiles).set({ visibility });
      expect(await view(recruiter)).toEqual([200, 'unlocked']);
      expect((await view(other))[0]).toBe(404);
    }
    const { deleteAccount } = await import('../src/modules/account/account.service.js');
    await deleteAccount(db, cand.id, cand.user.password);
    expect((await view(recruiter))[0]).toBe(404);
    expect((await recruiter.get(`/api/career/candidates/${cand.id}/cv-link`)).status).toBe(404);
  });

  it('le texte « Masqué » le dit au candidat', () => {
    const text = JSON.stringify(CONTENT_INDEX.get('espace.emploi.votre_profil_n_est_visible_par_personne'));
    expect(text).toContain('Les recruteurs qui l’ont déjà débloqué le voient encore, sauf si vous supprimez votre compte.');
  });
});
