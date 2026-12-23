import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyCourses, academyRegistrations, academySessions, auditLogs, candidateProfiles, cvUnlocks, emailDeliveries, jobApplications, jobApplicationEvents, listings, organizations, payments, staffNotifications, users } from '../src/db/schema.js';
import { devOutbox, sendMail } from '../src/shared/email/mailer.js';
import { flushOutbox, registeredAgent, resetDb } from './helpers.js';

/** Suppression et export du compte : inscriptions et candidatures en cours (A03-13), données oubliées de l'export (A03-16). */
beforeEach(resetDb);

const userId = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
const person = async (email: string) => {
  const ag = await registeredAgent({ email, accountType: 'candidate', organizationName: undefined });
  return { ...ag, id: await userId(email) };
};
const H = 3600_000;

/** Une session à venir complète (une place, une personne en attente), une session passée, une offre avec candidatures. */
async function scene() {
  await registeredAgent();
  const ownerId = await userId('dr.amal@example.ma');
  const [org] = await db.select().from(organizations);
  const [course] = await db.insert(academyCourses).values({ organizationId: org!.id, createdById: ownerId, slug: 'implants', title: 'Implants : les bases', summary: 's', description: 'd', theme: 'implantologie', format: 'in_person', status: 'published' } as typeof academyCourses.$inferInsert).returning();
  const session = async (startsAt: Date) => (await db.insert(academySessions).values({ courseId: course!.id, startsAt, endsAt: new Date(startsAt.getTime() + 7 * H), city: 'Rabat', capacity: 1, seatsTaken: 1, price: 0 } as typeof academySessions.$inferInsert).returning())[0]!;
  const next = await session(new Date(Date.now() + 240 * H));
  const past = await session(new Date(Date.now() - 240 * H));
  const jobs = await db.insert(listings).values(['Offre A', 'Offre B'].map((title, i) => ({ rubric: 'career' as const, transaction: 'cdi', category: 'dental_assistant', status: 'published' as const, title, slug: `offre-${i}`, description: 'd', city: 'Rabat', ownerId, organizationId: org!.id, publishedAt: new Date(), expiresAt: new Date(Date.now() + 240 * H) }))).returning();
  const salma = await person('salma@example.ma');
  const nora = await person('nora@example.ma');
  await db.insert(academyRegistrations).values([
    { sessionId: next.id, courseId: course!.id, userId: salma.id, status: 'confirmed' },
    { sessionId: next.id, courseId: course!.id, userId: nora.id, status: 'waitlisted' },
    { sessionId: past.id, courseId: course!.id, userId: salma.id, status: 'attended' },
  ]);
  await db.insert(jobApplications).values([
    { listingId: jobs[0]!.id, candidateId: salma.id, status: 'interview', cvDocumentId: crypto.randomUUID() },
    { listingId: jobs[1]!.id, candidateId: salma.id, status: 'rejected', cvDocumentId: crypto.randomUUID() },
  ]);
  await flushOutbox();
  return { ownerId, org: org!, course: course!, next, past, salma, nora };
}

describe('suppression du compte (A03-13)', () => {
  it('libère la place, promeut la personne en attente, retire les candidatures en cours, garde l’historique', async () => {
    const { next, past, salma, nora } = await scene();
    devOutbox.length = 0;
    await salma.a.delete('/api/account').set('X-CSRF-Token', salma.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);

    const status = async (sessionId: string, who: string) => (await db.select().from(academyRegistrations).where(and(eq(academyRegistrations.sessionId, sessionId), eq(academyRegistrations.userId, who))))[0]!.status;
    expect(await status(next.id, salma.id)).toBe('cancelled');
    expect(await status(next.id, nora.id)).toBe('confirmed');
    expect(await status(past.id, salma.id)).toBe('attended');
    expect((await db.select().from(academySessions).where(eq(academySessions.id, next.id)))[0]!.seatsTaken).toBe(1);
    expect(devOutbox.some((m) => m.to === 'nora@example.ma')).toBe(true);

    const apps = await db.select().from(jobApplications).where(eq(jobApplications.candidateId, salma.id));
    expect(apps.map((a) => a.status).sort()).toEqual(['rejected', 'withdrawn']);
    expect((await db.select().from(jobApplicationEvents)).map((e) => e.toStatus)).toEqual(['withdrawn']);
    expect(devOutbox.filter((m) => m.to === 'salma@example.ma' || m.to.endsWith('@wisal.invalid'))).toEqual([]);
  });

  it('suppression en échec : rien n’a été annulé ; une annulation en erreur n’empêche pas la suppression et reste au journal (B5, E4)', async () => {
    const { next, salma } = await scene();
    const erase = () => salma.a.delete('/api/account').set('X-CSRF-Token', salma.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' });
    const status = async () => (await db.select().from(academyRegistrations).where(and(eq(academyRegistrations.sessionId, next.id), eq(academyRegistrations.userId, salma.id))))[0]!.status;
    await db.execute(sql`alter table users add constraint essai_echec check (last_name <> 'supprimé') not valid`);
    try {
      expect((await erase()).status).toBe(500);
    } finally {
      await db.execute(sql`alter table users drop constraint essai_echec`);
    }
    expect(await status()).toBe('confirmed');
    expect((await db.select().from(jobApplications)).map((a) => a.status).sort()).toEqual(['interview', 'rejected']);

    await db.execute(sql`alter table job_applications add constraint essai_echec check (status <> 'withdrawn') not valid`);
    try {
      await erase().expect(204);
    } finally {
      await db.execute(sql`alter table job_applications drop constraint essai_echec`);
    }
    expect(await status()).toBe('cancelled');
    expect((await db.select().from(users).where(eq(users.id, salma.id)))[0]!.status).toBe('disabled');
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'account.commitment_failed'));
    expect(log).toMatchObject({ targetType: 'job_application', meta: { userId: salma.id } });
  });

  it('e-learning confirmé et accessible : gardé, sans remboursement à examiner ; payé mais jamais accessible : signalé', async () => {
    const { ownerId, salma } = await scene();
    const course = async (slug: string, elearningUrl: string | null) => (await db.insert(academyCourses).values({ createdById: ownerId, slug, title: slug, summary: 's', description: 'd', theme: 'implantologie', format: 'elearning', status: 'published', elearningUrl, elearningPrice: 500 } as typeof academyCourses.$inferInsert).returning())[0]!;
    const [open, shut] = [await course('ouvert', 'https://exemple.ma/cours'), await course('sans-acces', null)];
    for (const c of [open, shut]) {
      const [r] = await db.insert(academyRegistrations).values({ courseId: c.id, userId: salma.id, status: 'confirmed', paidOnline: true }).returning();
      await db.insert(payments).values({ reference: `PAY-${c.slug}`, payableType: 'academy_registration', payableId: r!.id, userId: salma.id, amountCents: 50_000, status: 'paid', paidAt: new Date(), payerEmail: 'salma@example.ma', expiresAt: new Date() } as typeof payments.$inferInsert);
    }
    await salma.a.delete('/api/account').set('X-CSRF-Token', salma.csrf).send({ password: 'MotDePasse2026', confirm: 'SUPPRIMER' }).expect(204);
    const regs = await db.select().from(academyRegistrations).where(eq(academyRegistrations.paidOnline, true));
    expect(Object.fromEntries(regs.map((r) => [r.courseId, r.status]))).toEqual({ [open.id]: 'confirmed', [shut.id]: 'cancelled' });
    const refunds = (await db.select().from(staffNotifications)).map((n) => (n.payload as { reference?: string }).reference).filter(Boolean);
    expect(refunds).toEqual(['PAY-sans-acces']);
  });

  it('aucun e-mail ne part vers l’adresse d’un compte supprimé', async () => {
    await sendMail({ to: `supprime-${crypto.randomUUID()}@wisal.invalid`, subject: 's', html: '<p>h</p>', text: 't', tag: 'lead_ack' });
    expect(devOutbox).toHaveLength(0);
    expect(await db.select().from(emailDeliveries)).toHaveLength(0);
  });
});

describe('export du compte (A03-16)', () => {
  it('contient les inscriptions aux formations et les structures qui ont débloqué le profil', async () => {
    const { ownerId, org, course, salma } = await scene();
    await db.insert(candidateProfiles).values({ userId: salma.id, headline: 'Assistante', profession: 'dental_assistant', experienceLevel: 'confirmed', yearsExperience: 3, city: 'Rabat', visibility: 'searchable' });
    await db.insert(cvUnlocks).values({ recruiterId: ownerId, candidateId: salma.id, organizationId: org.id, creditsSpent: 1 });
    const data = (await salma.get('/api/account/export').expect(200)).body;
    expect(data.academyRegistrations).toHaveLength(2);
    expect(data.academyRegistrations).toEqual(expect.arrayContaining([expect.objectContaining({ course: course.title, status: 'confirmed', city: 'Rabat', startsAt: expect.any(String) })]));
    expect(data.profileUnlocks).toEqual([{ createdAt: expect.any(String), organization: 'Cabinet Dentaire Amal', recruiterFirstName: 'Amal' }]);
  });
});
