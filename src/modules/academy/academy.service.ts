import { courseDeletability } from '../listings/listings.delete.js';
import { listLabels, textOf } from '../content/content.service.js';
import { tagFilterConditions } from '../tags/tags.service.js';
import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { db as base, type Db, type DbOrTx } from '../../db/client.js';
import { academyCourses, academyRegistrations, academySessions, leads, memberships, organizations, type AcademyCourse, type AcademySession, users } from '../../db/schema.js';
import { envoyerInscrits, inscrireMail, sendMail, type Mail } from '../../shared/email/mailer.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { uniqueSlug } from '../../shared/utils/slug.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, orgRef, PLATFORM } from '../authz/authz.service.js';
import { consentText, keepText } from '../consents/consents.service.js';
import { createLead } from '../leads/leads.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { cancelPendingPayments, createPayment, isCardPaymentAvailable } from '../payments/payments.service.js';
import { notifyRefundDue } from '../payments/payments.refunds.js';
import { EXEMPLE, preuve } from '../confiance/confiance.js';
import { getSetting } from '../settings/settings.service.js';
import { stillActsFor } from '../organizations/organizations.members.js';
import * as mails from './academy.emails.js';
import type { CatalogQuery } from './academy.schema.js';
import { fmt } from '../../shared/utils/message.js';

type CourseInput = Partial<Omit<AcademyCourse, 'id' | 'slug' | 'status' | 'createdAt' | 'updatedAt'>> & Record<string, unknown>;

// ---------------------------------------------------------------- Droits

/** Peut gérer une formation : membre administrateur de l'organisme, ou équipe contenus pour une formation Wisal. */
export async function canManageCourse(userId: string, course: Pick<AcademyCourse, 'organizationId'>): Promise<boolean> {
  // Formation de Wisal (sans organisme) : rédaction ou modération (admin-04) ; formation d'un organisme : ses administrateurs ou la modération
  if (!course.organizationId) return check(userId, 'can_manage_wisal_content', PLATFORM);
  return (await check(userId, 'can_manage', orgRef(course.organizationId))) && (await stillActsFor(base, course.organizationId, userId));
}

async function courseOr404(db: DbOrTx, id: string): Promise<AcademyCourse> {
  const [c] = await db.select().from(academyCourses).where(eq(academyCourses.id, id));
  if (!c) throw AppError.notFound('Formation introuvable.');
  return c;
}

/** Formation gérable par l'utilisateur, sinon 404 (on ne révèle pas l'existence d'une formation non publiée). */
export async function managedCourse(db: DbOrTx, userId: string, id: string): Promise<AcademyCourse> {
  const c = await courseOr404(db, id);
  if (!(await canManageCourse(userId, c))) throw AppError.notFound('Formation introuvable.');
  return c;
}

async function managedSession(db: DbOrTx, userId: string, sessionId: string) {
  const [row] = await db.select({ s: academySessions, c: academyCourses }).from(academySessions).innerJoin(academyCourses, eq(academyCourses.id, academySessions.courseId)).where(eq(academySessions.id, sessionId));
  if (!row || !(await canManageCourse(userId, row.c))) throw AppError.notFound('Session introuvable.');
  return row;
}

/** Organismes de formation que l'utilisateur administre (pour le formulaire de création). */
export async function myTrainingOrganizations(db: Db, userId: string) {
  return db
    .select({ id: organizations.id, name: organizations.name, city: organizations.city, verified: sql<boolean>`${organizations.verificationStatus} = 'approved'` })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, userId), inArray(memberships.role, ['owner', 'admin']), eq(organizations.type, 'training_org')))
    .orderBy(asc(organizations.name));
}

// ---------------------------------------------------------------- Formations (organisateur)

export async function createCourse(db: Db, userId: string, input: CourseInput & { organizationId?: string | null | undefined }) {
  const orgId = input.organizationId ?? null;
  if (orgId) {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
    if (!org || !(await check(userId, 'can_manage', orgRef(orgId)))) throw AppError.forbidden('Vous n’administrez pas cet organisme.');
    if (org.type !== 'training_org') throw AppError.badRequest('NOT_TRAINING_ORG', 'Seul un organisme de formation peut publier des formations.');
  } else if (!(await check(userId, 'can_edit_content', PLATFORM))) {
    throw AppError.badRequest('ORGANIZATION_REQUIRED', 'Choisissez l’organisme de formation qui propose cette formation.');
  }
  const { organizationId: _o, ...rest } = input;
  // La formation et son droit ensemble : sans droit, son organisme ne pourrait jamais la supprimer (A09-14)
  return db.transaction(async (tx) => {
    const [c] = await tx
      .insert(academyCourses)
      .values({ ...(rest as object), organizationId: orgId, createdById: userId, slug: uniqueSlug(String(input.title)), status: 'draft' } as typeof academyCourses.$inferInsert)
      .returning();
    // Droit de suppression définitive (OpenFGA) : l'organisme propriétaire de la formation
    if (orgId) await enqueueTuples(tx, { writes: [{ user: orgRef(orgId), relation: 'organization', object: `course:${c!.id}` }] });
    await audit(tx, { actorId: userId, action: 'academy.course_created', targetType: 'academy_course', targetId: c!.id });
    return c!;
  });
}

export async function updateCourse(db: Db, userId: string, id: string, input: CourseInput) {
  const c = await managedCourse(db, userId, id);
  if (c.status === 'archived') throw AppError.conflict('ARCHIVED', 'Formation archivée : restaurez-la avant de la modifier.');
  const next = { ...c, ...input };
  if (next.format === 'elearning' && next.elearningPrice == null) throw AppError.badRequest('ELEARNING_PRICE', 'Indiquez le prix de l’e-learning (0 si gratuit).');
  const [u] = await db.update(academyCourses).set(input as Partial<AcademyCourse>).where(eq(academyCourses.id, id)).returning();
  await audit(db, { actorId: userId, action: 'academy.course_updated', targetType: 'academy_course', targetId: id, meta: { fields: Object.keys(input) } });
  return u!;
}

/**
 * Envoi en modération (organisme) ou publication directe (formation Wisal par l'équipe contenus).
 * Une formation datée doit avoir au moins une session à venir ; un e-learning doit avoir son lien d'accès.
 */
export async function submitCourse(db: Db, userId: string, id: string) {
  const c = await managedCourse(db, userId, id);
  if (!['draft', 'rejected'].includes(c.status)) throw AppError.conflict('INVALID_STATUS', 'Cette formation a déjà été envoyée.');
  if (c.format === 'elearning') {
    if (!c.elearningUrl) throw AppError.badRequest('ELEARNING_URL', 'Ajoutez le lien d’accès à l’e-learning avant l’envoi.');
  } else {
    const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(academySessions).where(and(eq(academySessions.courseId, id), eq(academySessions.status, 'scheduled'), gt(academySessions.startsAt, new Date())));
    if (!n?.n) throw AppError.badRequest('NO_SESSION', 'Ajoutez au moins une session à venir avant l’envoi.');
  }
  const direct = c.organizationId === null;
  const [u] = await db
    .update(academyCourses)
    .set(direct ? { status: 'published', publishedAt: new Date(), submittedAt: new Date(), rejectionReason: null } : { status: 'pending_review', submittedAt: new Date(), rejectionReason: null })
    .where(eq(academyCourses.id, id))
    .returning();
  await audit(db, { actorId: userId, action: direct ? 'academy.course_published' : 'academy.course_submitted', targetType: 'academy_course', targetId: id });
  return u!;
}

/** Retrait d'une formation (organisateur ou équipe Wisal) : refusé tant que des inscrits attendent une session. À appeler dans la transaction du retrait. */
export async function assertNoAttendees(tx: DbOrTx, courseId: string): Promise<void> {
  // Verrou : une inscription simultanée attend, puis trouve la formation archivée (registerToSession)
  await tx.select({ id: academyCourses.id }).from(academyCourses).where(eq(academyCourses.id, courseId)).for('update');
  const [active] = await tx
    .select({ id: academyRegistrations.id })
    .from(academyRegistrations)
    .innerJoin(academySessions, eq(academySessions.id, academyRegistrations.sessionId))
    .where(and(eq(academySessions.courseId, courseId), eq(academySessions.status, 'scheduled'), gt(academySessions.endsAt, new Date()), inArray(academyRegistrations.status, ['confirmed', 'waitlisted', 'pending_payment'])))
    .limit(1);
  if (active) throw AppError.conflict('COURSE_HAS_ATTENDEES', 'Des personnes sont inscrites à une session à venir : annulez d’abord cette session (elles seront prévenues), puis archivez la formation.');
}

export async function archiveCourse(db: Db, userId: string, id: string) {
  await managedCourse(db, userId, id);
  const u = await db.transaction(async (tx) => {
    await assertNoAttendees(tx, id);
    const [row] = await tx.update(academyCourses).set({ status: 'archived' }).where(eq(academyCourses.id, id)).returning();
    return row;
  });
  await audit(db, { actorId: userId, action: 'academy.course_archived', targetType: 'academy_course', targetId: id });
  return u!;
}

/** Formations gérées par l'utilisateur (organismes administrés + formations Wisal pour l'équipe contenus). */
export async function myCourses(db: Db, userId: string) {
  const orgIds = (await myTrainingOrganizations(db, userId)).map((o) => o.id);
  const conds: SQL[] = [];
  if (orgIds.length) conds.push(inArray(academyCourses.organizationId, orgIds));
  if (await check(userId, 'can_edit_content', PLATFORM)) conds.push(isNull(academyCourses.organizationId));
  if (!conds.length) return [];
  const rows = await db
    .select({
      c: academyCourses,
      orgName: organizations.name,
      sessions: sql<number>`(select count(*)::int from academy_sessions s where s.course_id = ${academyCourses.id} and s.status = 'scheduled' and s.starts_at > now())`,
      registrations: sql<number>`(select count(*)::int from academy_registrations r where r.course_id = ${academyCourses.id} and r.status in ('confirmed','attended'))`,
      waitlisted: sql<number>`(select count(*)::int from academy_registrations r where r.course_id = ${academyCourses.id} and r.status = 'waitlisted')`,
    })
    .from(academyCourses)
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .where(or(...conds))
    .orderBy(desc(academyCourses.updatedAt));
  // Suppression définitive : formation d'un organisme (pas une formation Wisal), sans inscription ni paiement liés
  const deletion = await courseDeletability(db, rows.map((r) => r.c.id));
  return rows.map((r) => ({
    ...r.c,
    organizationName: r.orgName ?? 'Wisal',
    upcomingSessions: r.sessions,
    registrations: r.registrations,
    waitlisted: r.waitlisted,
    ...(r.c.organizationId ? deletion.get(r.c.id)! : { deletable: false, blockers: [] }),
  }));
}

/** Détail complet pour l'organisateur (toutes les sessions, liens privés compris). */
export async function managedCourseDetail(db: Db, userId: string, id: string) {
  const c = await managedCourse(db, userId, id);
  const sessions = await db.select().from(academySessions).where(eq(academySessions.courseId, id)).orderBy(asc(academySessions.startsAt));
  const counts = await db
    .select({ sessionId: academyRegistrations.sessionId, status: academyRegistrations.status, n: sql<number>`count(*)::int` })
    .from(academyRegistrations)
    .where(eq(academyRegistrations.courseId, id))
    .groupBy(academyRegistrations.sessionId, academyRegistrations.status);
  const countFor = (sid: string | null, st: string) => counts.find((x) => x.sessionId === sid && x.status === st)?.n ?? 0;
  return {
    ...c,
    sessions: sessions.map((s) => ({ ...s, waitlisted: countFor(s.id, 'waitlisted') })),
    elearningEnrolled: countFor(null, 'confirmed'),
  };
}

// ---------------------------------------------------------------- Sessions

export async function createSession(db: Db, userId: string, courseId: string, input: Omit<typeof academySessions.$inferInsert, 'courseId'>) {
  const c = await managedCourse(db, userId, courseId);
  if (c.format === 'elearning') throw AppError.badRequest('ELEARNING_NO_SESSION', 'Un e-learning n’a pas de session datée.');
  if (c.format === 'in_person' && !input.city) throw AppError.badRequest('CITY_REQUIRED', 'Indiquez la ville de la session.');
  if (input.startsAt <= new Date()) throw AppError.badRequest('PAST_DATE', 'La session doit commencer dans le futur.');
  const [s] = await db.insert(academySessions).values({ ...input, courseId }).returning();
  await audit(db, { actorId: userId, action: 'academy.session_created', targetType: 'academy_session', targetId: s!.id });
  return s!;
}

export async function updateSession(db: Db, userId: string, sessionId: string, input: Partial<AcademySession>) {
  const { c } = await managedSession(db, userId, sessionId);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(academySessions).where(eq(academySessions.id, sessionId)).for('update');
    if (s!.status === 'cancelled') throw AppError.conflict('CANCELLED', 'Session annulée.');
    const next = { ...s!, ...input };
    if (next.endsAt < next.startsAt) throw AppError.badRequest('DATES', 'La fin doit être après le début.');
    if (next.capacity !== null && next.capacity < s!.seatsTaken) {
      throw AppError.conflict('CAPACITY_BELOW_TAKEN', fmt('{n} places sont déjà confirmées : la capacité ne peut pas être inférieure.', { n: s!.seatsTaken }));
    }
    // Nouvelle date : les rappels déjà envoyés ne comptent plus
    const moved = next.startsAt.getTime() !== s!.startsAt.getTime();
    const relocated = moved || next.endsAt.getTime() !== s!.endsAt.getTime() || (['city', 'venue', 'onlineUrl'] as const).some((k) => next[k] !== s![k]);
    const active = await tx
      .select({ id: academyRegistrations.id, userId: academyRegistrations.userId, status: academyRegistrations.status, paidOnline: academyRegistrations.paidOnline })
      .from(academyRegistrations)
      .where(and(eq(academyRegistrations.sessionId, sessionId), inArray(academyRegistrations.status, ['confirmed', 'waitlisted', 'pending_payment'])));
    if (moved && next.startsAt <= new Date() && active.length) throw AppError.conflict('SESSION_IN_PAST', 'Des personnes sont inscrites : la nouvelle date doit être à venir. Pour ne pas tenir cette session, annulez-la.');
    const [u] = await tx.update(academySessions).set({ ...input, ...(moved ? { reminder7SentAt: null, reminder1SentAt: null } : {}) }).where(eq(academySessions.id, sessionId)).returning();
    // Capacité augmentée : la liste d'attente avance automatiquement
    const promoted = await promoteWaitlist(tx, u!);
    await audit(tx, { actorId: userId, action: 'academy.session_updated', targetType: 'academy_session', targetId: sessionId, meta: { fields: Object.keys(input), promoted: promoted.length } });
    // Date changée après paiement : accepter le report ou être remboursé (CGV, article 8). L'équipe le sait en même temps.
    const paid = moved ? active.filter((r) => r.paidOnline && r.status === 'confirmed') : [];
    if (paid.length) {
      await notifyRefundDue(tx, 'academy_registration', paid.map((r) => r.id), c.title, { kind: 'postponed' });
      const t = await notifText(tx, 'formation_session_reportee', { formation: c.title, date: mails.sessionDate(u!.startsAt) });
      await notify(tx, paid.map((r) => ({ userId: r.userId, type: 'academy.session_postponed', title: t.title, body: t.body, link: '/espace/academy' })));
    }
    return { session: u!, promoted, relocated, told: paid.map((r) => r.id) };
  }).then(async (r) => {
    await notifyPromoted(db, r.promoted);
    // Les promus viennent de recevoir la session à jour
    if (r.relocated) await notifySessionChanged(db, c, r.session, r.promoted.map((p) => p.registrationId), r.told).catch((err: unknown) => logger.error({ err, sessionId }, 'Messages de modification de session'));
    return r.session;
  });
}

/** Date, lieu ou lien modifiés : notification et e-mail aux inscrits. `alreadyTold` : ont payé et la date change, donc le choix. */
async function notifySessionChanged(db: Db, c: AcademyCourse, s: AcademySession, exceptIds: string[], alreadyTold: string[]) {
  if (s.endsAt <= new Date()) return;
  const regs = (
    await db
      .select({ id: academyRegistrations.id, status: academyRegistrations.status, userId: users.id, email: users.email, firstName: users.firstName })
      .from(academyRegistrations)
      .innerJoin(users, eq(users.id, academyRegistrations.userId))
      .where(and(eq(academyRegistrations.sessionId, s.id), inArray(academyRegistrations.status, ['confirmed', 'waitlisted', 'pending_payment'])))
  ).filter((r) => !exceptIds.includes(r.id));
  const { title } = await notifText(db, 'formation_session_modifiee');
  await notify(db, regs.filter((r) => !alreadyTold.includes(r.id)).map((r) => ({ userId: r.userId, type: 'academy.session_updated', title, body: c.title, link: '/espace/academy' })));
  for (const r of regs) {
    await sendMail({ to: r.email, ...(await mails.sessionChangedEmail(db, { firstName: r.firstName, course: c, session: s, status: r.status, choice: alreadyTold.includes(r.id) })), tag: 'academy_session_changed', userId: r.userId }).catch((err: unknown) =>
      logger.error({ err, registrationId: r.id }, 'E-mail de modification de session'),
    );
  }
}

/**
 * Annulation d'une session par l'organisateur, en une seule transaction : session, places impayées et leurs paiements,
 * remboursements à examiner, notifications, et e-mails inscrits au journal des envois. Un arrêt avant la validation
 * n'annule rien (on recommence) ; un arrêt après laisse les e-mails au journal, finalisés, repris par la reprise générale (emails.reprise.ts).
 */
export async function commitSessionCancellation(db: Db, userId: string, sessionId: string, reason: string): Promise<{ session: AcademySession; outgoing: Mail[] }> {
  const { c } = await managedSession(db, userId, sessionId);
  return db.transaction(async (tx) => {
    // Ordre des verrous : paiements (par inscription) → session → inscriptions
    const waiting = await tx
      .select({ id: academyRegistrations.id })
      .from(academyRegistrations)
      .where(and(eq(academyRegistrations.sessionId, sessionId), eq(academyRegistrations.status, 'pending_payment')))
      .orderBy(academyRegistrations.id);
    // rien-en-dur: motif interne d'annulation d'un paiement (journal des paiements de l'équipe)
    const motive = 'Session annulée';
    for (const r of waiting) await cancelPendingPayments(tx, 'academy_registration', r.id, motive);
    const [s] = await tx
      .update(academySessions)
      .set({ status: 'cancelled', cancelReason: reason })
      .where(and(eq(academySessions.id, sessionId), eq(academySessions.status, 'scheduled')))
      .returning();
    if (!s) throw AppError.conflict('CANCELLED', 'Session déjà annulée.');
    // Session verrouillée : plus d'inscription ni de promotion possible. Une capture en cours a déjà payé, ou sera refusée.
    const released = await tx
      .update(academyRegistrations)
      .set({ status: 'cancelled', cancelledAt: new Date(), paymentDueAt: null })
      .where(and(eq(academyRegistrations.sessionId, sessionId), eq(academyRegistrations.status, 'pending_payment')))
      .returning({ id: academyRegistrations.id });
    for (const r of released) await cancelPendingPayments(tx, 'academy_registration', r.id, motive, { skipLocked: true });
    const regs = await tx
      .select({ id: academyRegistrations.id, paidOnline: academyRegistrations.paidOnline, userId: users.id, email: users.email, firstName: users.firstName })
      .from(academyRegistrations)
      .innerJoin(users, eq(users.id, academyRegistrations.userId))
      .where(and(eq(academyRegistrations.sessionId, sessionId), or(inArray(academyRegistrations.status, ['confirmed', 'waitlisted']), released.length ? inArray(academyRegistrations.id, released.map((r) => r.id)) : undefined)))
      .orderBy(academyRegistrations.id);
    const paid = regs.filter((r) => r.paidOnline).map((r) => r.id);
    const outgoing = await notifyRefundDue(tx, 'academy_registration', paid, c.title, { reason });
    const nt = await notifText(tx, 'formation_session_annulee');
    await notify(tx, regs.map((r) => ({ userId: r.userId, type: 'academy.session_cancelled', title: nt.title, body: c.title, link: '/espace/academy' })));
    for (const r of regs) {
      const mail = await inscrireMail(tx, { to: r.email, ...(await mails.sessionCancelledEmail(tx, { firstName: r.firstName, course: c, session: s, reason })), tag: 'academy_session_cancelled', userId: r.userId });
      if (mail) outgoing.push(mail);
    }
    await audit(tx, { actorId: userId, action: 'academy.session_cancelled', targetType: 'academy_session', targetId: sessionId, meta: { reason, registrants: regs.length, paidOnline: paid.length } });
    return { session: s, outgoing };
  });
}

export async function cancelSession(db: Db, userId: string, sessionId: string, reason: string) {
  const { session, outgoing } = await commitSessionCancellation(db, userId, sessionId, reason);
  await envoyerInscrits(outgoing);
  return session;
}

// ---------------------------------------------------------------- Catalogue public

const PUBLIC_COURSE = {
  id: academyCourses.id,
  isExample: EXEMPLE.course(),
  slug: academyCourses.slug,
  title: academyCourses.title,
  summary: academyCourses.summary,
  theme: academyCourses.theme,
  format: academyCourses.format,
  level: academyCourses.level,
  language: academyCourses.language,
  audiences: academyCourses.audiences,
  durationHours: academyCourses.durationHours,
  accreditation: academyCourses.accreditation,
  elearningPrice: academyCourses.elearningPrice,
  publishedAt: academyCourses.publishedAt,
};

/** Formation au catalogue, sans autre critère : publiée, avec une session à venir ou en e-learning (même règle que la recherche). */
export const coursVisible = (): SQL => and(eq(academyCourses.status, 'published'), sql`(exists (select 1 from academy_sessions s where s.course_id = ${academyCourses.id} and s.status = 'scheduled' and s.starts_at > now()) or ${academyCourses.format} = 'elearning')`)!;

/**
 * Recherche : formations publiées ayant au moins une session à venir correspondant aux filtres,
 * ou e-learning (sans date ni ville). Les sessions passées, annulées ou complètes restent visibles sur la fiche.
 */
export async function searchCourses(db: Db, q: CatalogQuery) {
  const sess: SQL[] = [sql`s.course_id = ${academyCourses.id}`, sql`s.status = 'scheduled'`, sql`s.starts_at > now()`];
  if (q.city) sess.push(sql`lower(s.city) = lower(${q.city})`);
  if (q.from) sess.push(sql`s.starts_at >= ${q.from}`);
  if (q.to) sess.push(sql`s.starts_at <= ${q.to}`);
  if (q.maxPrice !== undefined) sess.push(sql`s.price <= ${q.maxPrice}`);
  if (q.free === 'true') sess.push(sql`s.price = 0`);
  const sessWhere = sql.join(sess, sql` and `);

  const elearningOk: SQL[] = [eq(academyCourses.format, 'elearning')];
  if (q.city || q.from || q.to) elearningOk.push(sql`false`);
  if (q.maxPrice !== undefined) elearningOk.push(lte(academyCourses.elearningPrice, q.maxPrice));
  if (q.free === 'true') elearningOk.push(eq(academyCourses.elearningPrice, 0));

  const where: SQL[] = [eq(academyCourses.status, 'published'), or(sql`exists (select 1 from academy_sessions s where ${sessWhere})`, and(...elearningOk))!];
  if (q.theme) where.push(eq(academyCourses.theme, q.theme));
  if (q.format) where.push(eq(academyCourses.format, q.format));
  if (q.audience) where.push(sql`${q.audience} = any(${academyCourses.audiences})`);
  if (q.tag?.length) where.push(...(await tagFilterConditions(db, 'course', q.tag, sql`${academyCourses.id}`)));
  if (q.q) {
    const like = `%${likeEscape(q.q)}%`;
    where.push(or(sql`${academyCourses.title} ilike ${like}`, sql`${academyCourses.summary} ilike ${like}`, sql`${academyCourses.trainers} ilike ${like}`, sql`${organizations.name} ilike ${like}`)!);
  }

  const nextStart = sql<Date | null>`(select min(s.starts_at) from academy_sessions s where ${sessWhere})`;
  const minPrice = sql<number | null>`coalesce((select min(s.price) from academy_sessions s where ${sessWhere}), ${academyCourses.elearningPrice})`;
  const order = q.sort === 'price_asc' ? [sql`${minPrice} asc nulls last`, desc(academyCourses.publishedAt)] : q.sort === 'recent' ? [desc(academyCourses.publishedAt)] : [sql`${nextStart} asc nulls last`, desc(academyCourses.publishedAt)];

  const filter = and(...where);
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(academyCourses).leftJoin(organizations, eq(organizations.id, academyCourses.organizationId)).where(filter);
  const rows = await db
    .select({
      ...PUBLIC_COURSE,
      organizationName: organizations.name,
      // Sans organisme : formation proposée par Wisal elle-même
      organizationVerified: sql<boolean>`(${academyCourses.organizationId} is null or ${organizations.verificationStatus} = 'approved')`,
      nextStartsAt: nextStart,
      minPrice,
      upcomingSessions: sql<number>`(select count(*)::int from academy_sessions s where ${sessWhere})`,
      nextCity: sql<string | null>`(select s.city from academy_sessions s where ${sessWhere} order by s.starts_at limit 1)`,
    })
    .from(academyCourses)
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .where(filter)
    .orderBy(...order)
    .limit(q.perPage)
    .offset((q.page - 1) * q.perPage);
  const n = total?.n ?? 0;
  return {
    items: rows.map((r) => ({ ...r, organizationVerified: preuve(r.isExample, r.organizationVerified), organizationName: r.organizationName ?? 'Wisal', nextStartsAt: r.nextStartsAt ? new Date(r.nextStartsAt).toISOString() : null })),
    total: n,
    page: q.page,
    perPage: q.perPage,
    pages: Math.max(1, Math.ceil(n / q.perPage)),
  };
}

/** Villes ayant des sessions à venir (pour le filtre). */
export async function upcomingCities(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ city: academySessions.city })
    .from(academySessions)
    .innerJoin(academyCourses, eq(academyCourses.id, academySessions.courseId))
    .where(and(eq(academySessions.status, 'scheduled'), gt(academySessions.startsAt, new Date()), eq(academyCourses.status, 'published'), sql`${academySessions.city} is not null`));
  return rows.map((r) => r.city!).sort((a, b) => a.localeCompare(b, 'fr'));
}

/**
 * Fiche publique. L'organisateur voit aussi une formation non publiée (aperçu).
 * Les liens privés (e-learning, classe virtuelle) ne sont donnés qu'aux inscrits confirmés.
 */
export async function getCourse(db: Db, slug: string, viewerId?: string) {
  const [row] = await db
    .select({ c: academyCourses, exemple: EXEMPLE.course(), orgName: organizations.name, orgVerified: organizations.verificationStatus, orgCity: organizations.city })
    .from(academyCourses)
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .where(eq(academyCourses.slug, slug));
  if (!row) throw AppError.notFound('Formation introuvable.');
  const c = row.c;
  const manager = viewerId ? await canManageCourse(viewerId, c).catch(() => false) : false;
  if (c.status !== 'published' && !manager) throw AppError.notFound('Formation introuvable.');

  const sessions = await db
    .select()
    .from(academySessions)
    .where(and(eq(academySessions.courseId, c.id), gt(academySessions.endsAt, new Date())))
    .orderBy(asc(academySessions.startsAt));
  const mine = viewerId
    ? await db.select().from(academyRegistrations).where(and(eq(academyRegistrations.courseId, c.id), eq(academyRegistrations.userId, viewerId), ne(academyRegistrations.status, 'cancelled')))
    : [];
  const myFor = (sid: string | null) => mine.find((r) => r.sessionId === sid) ?? null;
  const now = new Date();
  const elearningReg = myFor(null);

  return {
    id: c.id,
    isExample: row.exemple,
    slug: c.slug,
    status: c.status,
    title: c.title,
    summary: c.summary,
    description: c.description,
    objectives: c.objectives,
    theme: c.theme,
    audiences: c.audiences,
    level: c.level,
    format: c.format,
    language: c.language,
    durationHours: c.durationHours,
    trainers: c.trainers,
    accreditation: c.accreditation,
    elearningPrice: c.elearningPrice,
    elearningUrl: manager || elearningReg?.status === 'confirmed' ? c.elearningUrl : null,
    publishedAt: c.publishedAt,
    updatedAt: c.updatedAt,
    organization: c.organizationId ? { id: c.organizationId, name: row.orgName, city: row.orgCity, verified: preuve(row.exemple, row.orgVerified === 'approved') } : { id: null, name: 'Wisal', city: null, verified: !row.exemple },
    canManage: manager,
    /** Formations payantes réglées par carte sur Wisal (sinon directement auprès de l'organisateur). */
    cardPayment: await onlinePaymentFor(db, 1),
    myRegistration: elearningReg ? { id: elearningReg.id, status: elearningReg.status } : null,
    sessions: sessions.map((s) => {
      const reg = myFor(s.id);
      const seatsLeft = s.capacity === null ? null : Math.max(0, s.capacity - s.seatsTaken);
      const open = s.status === 'scheduled' && s.startsAt > now && (!s.registrationDeadline || s.registrationDeadline > now);
      return {
        id: s.id,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        city: s.city,
        venue: s.venue,
        price: s.price,
        capacity: s.capacity,
        seatsLeft,
        full: seatsLeft === 0,
        status: s.status,
        cancelReason: s.status === 'cancelled' ? s.cancelReason : null,
        registrationDeadline: s.registrationDeadline,
        registrationOpen: open,
        onlineUrl: manager || reg?.status === 'confirmed' ? s.onlineUrl : null,
        myRegistration: reg ? { id: reg.id, status: reg.status } : null,
      };
    }),
  };
}

export async function sitemapEntries(db: Db) {
  return db.select({ slug: academyCourses.slug, updatedAt: academyCourses.updatedAt }).from(academyCourses).where(eq(academyCourses.status, 'published')).orderBy(desc(academyCourses.updatedAt)).limit(5000);
}

// ---------------------------------------------------------------- Inscriptions

type RegisterInput = { message?: string | undefined; partnerConsent: boolean; contactNoticeVersion?: string | undefined; source: Record<string, string | undefined> };

/**
 * Inscription à une session : verrou de la ligne de session (FOR UPDATE) pour que deux inscriptions
 * simultanées ne dépassent jamais la capacité. Complet → liste d'attente. Le paiement se fait auprès de l'organisateur.
 */
/** Paiement en ligne d'une formation payante : réglage de l'équipe Wisal + passerelle CMI configurée. */
export async function onlinePaymentFor(db: DbOrTx, priceMad: number | null | undefined): Promise<boolean> {
  if (!priceMad || priceMad <= 0) return false;
  return (await getSetting(db, 'academy.payments')).online && isCardPaymentAvailable();
}

/** Crée le paiement CMI d'une inscription (montant fixé côté serveur : prix de la session ou de l'e-learning). */
async function startRegistrationPayment(tx: DbOrTx, registrationId: string, userId: string, priceMad: number) {
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  if (!u) throw AppError.unauthorized();
  const p = await createPayment(tx, {
    payableType: 'academy_registration',
    payableId: registrationId,
    userId,
    payerEmail: u.email,
    amountCents: priceMad * 100,
    name: `${u.firstName} ${u.lastName}`,
    phone: u.phone ?? undefined,
  });
  return { reference: p.payment.reference, form: p.form, expiresAt: p.payment.expiresAt };
}

export type RegistrationResult = { registration: typeof academyRegistrations.$inferSelect; payment: { reference: string; form: Awaited<ReturnType<typeof startRegistrationPayment>>['form'] } | null };

/** Nom de l'organisme montré au public ; une formation sans organisme est celle de Wisal. */
async function organizerName(db: DbOrTx, c: Pick<AcademyCourse, 'organizationId'>): Promise<string> {
  const [org] = c.organizationId ? await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, c.organizationId)) : [];
  return org?.name ?? 'Wisal';
}

/** Ce que la personne lit avant de s'inscrire à une formation publiée. */
export async function contactNotice(db: Db, courseId: string): Promise<{ name: string; version: string; text: string }> {
  const c = await courseOr404(db, courseId);
  if (c.status !== 'published') throw AppError.notFound('Formation introuvable.');
  const name = await organizerName(db, c);
  return { name, ...(await consentText(db, 'academy_contact', name)) };
}

/** Preuve que la personne a lu à qui vont ses coordonnées : date, texte exact et nom. L'un ou l'autre changé entre-temps : à relire (409). */
const noticeRead = async (tx: DbOrTx, c: AcademyCourse, input: RegisterInput) => (input.contactNoticeVersion ? { contactNoticeAt: new Date(), contactNoticeVersion: await keepText(tx, 'academy_contact', await organizerName(tx, c), input.contactNoticeVersion) } : {});

/**
 * On ne s'inscrit pas à une formation que l'on gère. Pour un client, la base suffit : responsable de l'organisme. OpenFGA arrêté, il s'inscrit
 * donc quand même (B8-6). Membre de l'équipe : droit contrôlé, 503 s'il est illisible. À appeler avant la transaction, jamais dedans.
 */
async function assertNotOwnCourse(db: Db, userId: string, c: Pick<AcademyCourse, 'organizationId'>): Promise<void> {
  const [u] = await db.select({ kind: users.kind }).from(users).where(eq(users.id, userId));
  const own = (await isOrganizer(db, userId, c)) || (u?.kind === 'staff' && (await canManageCourse(userId, c)));
  if (own) throw AppError.badRequest('OWN_COURSE', 'Vous gérez cette formation : vous ne pouvez pas vous y inscrire.');
}
const isOrganizer = async (db: DbOrTx, userId: string, c: Pick<AcademyCourse, 'organizationId'>): Promise<boolean> => (await courseManagers(db, c)).some((m) => m.id === userId);

/**
 * Inscription à une session. Formation payante avec paiement en ligne : la place est réservée (« en attente de paiement »)
 * jusqu'à l'expiration du paiement ; seul le rappel signé de la banque confirme l'inscription.
 */
export async function registerToSession(db: Db, userId: string, sessionId: string, input: RegisterInput): Promise<RegistrationResult> {
  const [aimed] = await db.select({ organizationId: academyCourses.organizationId }).from(academySessions).innerJoin(academyCourses, eq(academyCourses.id, academySessions.courseId)).where(eq(academySessions.id, sessionId));
  if (aimed) await assertNotOwnCourse(db, userId, aimed);
  const result = await db.transaction(async (tx) => {
    const [s] = await tx.select().from(academySessions).where(eq(academySessions.id, sessionId)).for('update');
    if (!s) throw AppError.notFound('Session introuvable.');
    const [c] = await tx.select().from(academyCourses).where(eq(academyCourses.id, s.courseId)).for('share');
    if (!c || c.status !== 'published') throw AppError.notFound('Session introuvable.');
    const now = new Date();
    if (s.status !== 'scheduled' || s.startsAt <= now) throw AppError.conflict('SESSION_CLOSED', 'Les inscriptions à cette session sont fermées.');
    if (s.registrationDeadline && s.registrationDeadline <= now) throw AppError.conflict('DEADLINE_PASSED', 'La date limite d’inscription est dépassée.');
    // Relu en base : nommé responsable entre-temps
    if (await isOrganizer(tx, userId, c)) throw AppError.badRequest('OWN_COURSE', 'Vous gérez cette formation : vous ne pouvez pas vous y inscrire.');
    const [existing] = await tx
      .select({ id: academyRegistrations.id })
      .from(academyRegistrations)
      .where(and(eq(academyRegistrations.sessionId, sessionId), eq(academyRegistrations.userId, userId), ne(academyRegistrations.status, 'cancelled')));
    if (existing) throw AppError.conflict('ALREADY_REGISTERED', 'Vous êtes déjà inscrit(e) à cette session.');
    const hasSeat = s.capacity === null || s.seatsTaken < s.capacity;
    const online = hasSeat && (await onlinePaymentFor(tx, s.price));
    const status = hasSeat ? (online ? ('pending_payment' as const) : ('confirmed' as const)) : ('waitlisted' as const);
    if (hasSeat) await tx.update(academySessions).set({ seatsTaken: sql`${academySessions.seatsTaken} + 1` }).where(eq(academySessions.id, sessionId));
    let [r] = await tx
      .insert(academyRegistrations)
      .values({ sessionId, courseId: c.id, userId, status, message: input.message ?? null, partnerConsent: input.partnerConsent, ...(await noticeRead(tx, c, input)) })
      .returning();
    let payment: RegistrationResult['payment'] = null;
    if (online) {
      const p = await startRegistrationPayment(tx, r!.id, userId, s.price);
      [r] = await tx.update(academyRegistrations).set({ paymentDueAt: p.expiresAt }).where(eq(academyRegistrations.id, r!.id)).returning();
      payment = { reference: p.reference, form: p.form };
    }
    return { registration: r!, course: c, session: s, payment };
  });
  if (result.registration.status !== 'pending_payment') await afterRegistration(db, userId, result.course, result.session, result.registration, input);
  return { registration: result.registration, payment: result.payment };
}

export async function enrollElearning(db: Db, userId: string, courseId: string, input: RegisterInput): Promise<RegistrationResult> {
  const c = await courseOr404(db, courseId);
  if (c.status !== 'published' || c.format !== 'elearning') throw AppError.notFound('Formation introuvable.');
  await assertNotOwnCourse(db, userId, c);
  const online = await onlinePaymentFor(db, c.elearningPrice);
  let res: { r: typeof academyRegistrations.$inferSelect; payment: RegistrationResult['payment'] };
  try {
    res = await db.transaction(async (tx) => {
      let [r] = await tx
        .insert(academyRegistrations)
        .values({ courseId, userId, status: online ? 'pending_payment' : 'confirmed', message: input.message ?? null, partnerConsent: input.partnerConsent, ...(await noticeRead(tx, c, input)) })
        .returning();
      let payment: RegistrationResult['payment'] = null;
      if (online) {
        const p = await startRegistrationPayment(tx, r!.id, userId, c.elearningPrice!);
        [r] = await tx.update(academyRegistrations).set({ paymentDueAt: p.expiresAt }).where(eq(academyRegistrations.id, r!.id)).returning();
        payment = { reference: p.reference, form: p.form };
      }
      return { r: r!, payment };
    });
  } catch (err) {
    if ((err as { code?: string; cause?: { code?: string } }).code === '23505' || (err as { cause?: { code?: string } }).cause?.code === '23505') throw AppError.conflict('ALREADY_REGISTERED', 'Vous êtes déjà inscrit(e) à cette formation.');
    throw err;
  }
  if (!online) await afterRegistration(db, userId, c, null, res.r, input);
  return { registration: res.r, payment: res.payment };
}

/**
 * Nouveau paiement par carte pour une inscription en attente (refus de la carte, onglet fermé, place obtenue
 * depuis la liste d'attente) tant que le délai de paiement court. Un seul paiement en cours à la fois.
 */
export async function payRegistration(db: Db, userId: string, registrationId: string) {
  return db.transaction(async (tx) => {
    const [mine] = await tx.select({ userId: academyRegistrations.userId }).from(academyRegistrations).where(eq(academyRegistrations.id, registrationId));
    if (mine?.userId !== userId) throw AppError.notFound('Inscription introuvable.');
    // Même ordre que le rappel de la banque : paiement, puis inscription. Un rappel arrivé avant l'a déjà confirmée (refus ci-dessous).
    // rien-en-dur: motif interne d'annulation d'un paiement (journal des paiements de l'équipe)
    const replaced = 'Remplacé par un nouveau paiement';
    await cancelPendingPayments(tx, 'academy_registration', registrationId, replaced);
    const [r] = await tx.select().from(academyRegistrations).where(eq(academyRegistrations.id, registrationId)).for('update');
    if (!r) throw AppError.notFound('Inscription introuvable.');
    if (r.status !== 'pending_payment' || !r.paymentDueAt || r.paymentDueAt <= new Date()) throw AppError.conflict('CANNOT_PAY', 'Cette inscription ne peut plus être payée en ligne.');
    const [c] = await tx.select().from(academyCourses).where(eq(academyCourses.id, r.courseId));
    const s = r.sessionId ? (await tx.select().from(academySessions).where(eq(academySessions.id, r.sessionId)))[0] : null;
    const price = s ? s.price : (c?.elearningPrice ?? 0);
    if (!c || price <= 0 || (s ? s.status !== 'scheduled' || s.startsAt <= new Date() : c.status !== 'published')) throw AppError.conflict('CANNOT_PAY', 'Cette inscription ne peut plus être payée en ligne.');
    await cancelPendingPayments(tx, 'academy_registration', r.id, replaced, { skipLocked: true });
    const p = await startRegistrationPayment(tx, r.id, userId, price);
    return { reference: p.reference, form: p.form };
  });
}

/** Un seul e-mail par inscription, destinataire et état (attente, puis confirmée) : la reprise après un arrêt n'envoie que ce qui manque. */
export const cleInscription = (r: { id: string; status: string }, qui: string) => `inscription:${r.id}:${r.status}:${qui}`;

/** Après l'inscription (ou son paiement) : lead CRM Wisal, notifications et emails (organisateur et participant). */
export async function afterRegistration(db: Db, userId: string, c: AcademyCourse, s: AcademySession | null, r: typeof academyRegistrations.$inferSelect, input: RegisterInput) {
  const managers = await courseManagers(db, c);
  const prevenir = async (d: DbOrTx) => {
    const nt = await notifText(d, r.status === 'waitlisted' ? 'formation_inscrit_attente' : 'formation_inscrit');
    await notify(d, managers.map((m) => ({ userId: m.id, type: 'academy.registration', title: nt.title, body: c.title, link: `/espace/academy/organisateur/${c.id}` })));
  };
  if (r.leadId) {
    // Demande déjà liée. Même état : reprise après un arrêt, il ne manque que des e-mails. Autre état (place obtenue depuis la liste d'attente,
    // puis payée) : la demande suit, et l'organisme est prévenu dans la même transaction, donc une seule fois
    const leadId = r.leadId;
    await db.transaction(async (tx) => {
      const suivie = await tx
        .update(leads)
        .set({ data: sql`${leads.data} || ${JSON.stringify({ registrationStatus: r.status, paidOnline: r.paidOnline })}::jsonb` })
        .where(and(eq(leads.id, leadId), sql`${leads.data}->>'registrationStatus' is distinct from ${r.status}`))
        .returning({ id: leads.id });
      if (suivie.length) await prevenir(tx);
    });
  } else try {
    await createLead(db, userId, {
      rubric: 'academy',
      type: 'inscription_formation',
      subjectType: s ? 'academy_session' : 'academy_course',
      subjectId: s ? s.id : c.id,
      ...(s?.city ? { city: s.city } : {}),
      message: input.message,
      data: { courseTitle: c.title, courseSlug: c.slug, organizationId: c.organizationId, sessionStartsAt: s?.startsAt ?? null, registrationStatus: r.status, price: s ? s.price : c.elearningPrice, paidOnline: r.paidOnline },
      source: input.source,
      partnerConsent: input.partnerConsent,
    }, {
      silentAck: true, // le participant reçoit l'e-mail d'inscription ci-dessous (un seul e-mail, admin-13)
      // Dans la transaction de la demande : un arrêt juste après ne la fait pas créer une seconde fois
      within: async (tx, lead) => {
        await tx.update(academyRegistrations).set({ leadId: lead.id }).where(eq(academyRegistrations.id, r.id));
        await prevenir(tx);
      },
    });
  } catch (err) {
    logger.error({ err, registrationId: r.id }, 'Lead d’inscription Academy');
    // Payée en ligne : la reprise recrée la demande et prévient alors ; sinon, l'organisme est prévenu quand même
    if (!r.paidOnline) await prevenir(db);
  }
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (u) await sendMail({ to: u.email, ...(await mails.registrationEmail(db, { firstName: u.firstName, course: c, session: s, status: r.status, paidOnline: r.paidOnline })), tag: 'academy_registration', userId: u.id, cle: cleInscription(r, 'participant') });
  for (const m of managers) {
    await sendMail({ to: m.email, ...(await mails.organizerNewRegistrationEmail(db, { firstName: m.firstName, course: c, session: s, status: r.status, attendee: u ? `${u.firstName} ${u.lastName}` : '', paidOnline: r.paidOnline })), tag: 'academy_organizer_registration', userId: m.id, cle: cleInscription(r, m.id) });
  }
}

/** Administrateurs actifs de l'organisme (pas l'équipe Wisal entière, prévenue par le lead). Compte suspendu : plus aucun nom d'inscrit. */
export async function courseManagers(db: DbOrTx, c: Pick<AcademyCourse, 'organizationId'>) {
  if (!c.organizationId) return [];
  return db
    .select({ id: users.id, email: users.email, firstName: users.firstName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.organizationId, c.organizationId), inArray(memberships.role, ['owner', 'admin']), eq(users.status, 'active')));
}

type Promoted = { registrationId: string; userId: string; courseId: string; sessionId: string; payBy: Date | null };

/**
 * Fait avancer la liste d'attente tant qu'il reste des places (à appeler dans une transaction, session verrouillée).
 * Session payante réglée en ligne : la place est réservée « en attente de paiement » pendant le délai réglé par l'équipe.
 */
export async function promoteWaitlist(tx: DbOrTx, s: AcademySession): Promise<Promoted[]> {
  if (s.status !== 'scheduled' || s.startsAt <= new Date()) return [];
  const free = s.capacity === null ? Number.MAX_SAFE_INTEGER : s.capacity - s.seatsTaken;
  if (free <= 0) return [];
  const waiting = await tx
    .select()
    .from(academyRegistrations)
    .where(and(eq(academyRegistrations.sessionId, s.id), eq(academyRegistrations.status, 'waitlisted')))
    .orderBy(asc(academyRegistrations.createdAt), asc(academyRegistrations.id))
    .limit(Math.min(free, 500))
    .for('update');
  if (!waiting.length) return [];
  const online = await onlinePaymentFor(tx, s.price);
  let payBy: Date | null = null;
  if (online) {
    const { waitlistPayHours } = await getSetting(tx, 'academy.payments');
    // Jamais au-delà du début de la session
    payBy = new Date(Math.min(Date.now() + waitlistPayHours * 3600_000, s.startsAt.getTime()));
  }
  await tx
    .update(academyRegistrations)
    .set(online ? { status: 'pending_payment', promotedAt: new Date(), paymentDueAt: payBy } : { status: 'confirmed', promotedAt: new Date() })
    .where(inArray(academyRegistrations.id, waiting.map((w) => w.id)));
  await tx.update(academySessions).set({ seatsTaken: sql`${academySessions.seatsTaken} + ${waiting.length}` }).where(eq(academySessions.id, s.id));
  return waiting.map((w) => ({ registrationId: w.id, userId: w.userId, courseId: w.courseId, sessionId: s.id, payBy }));
}

export async function notifyPromoted(db: Db, list: Promoted[]) {
  for (const p of list) {
    const [row] = await db
      .select({ u: users, c: academyCourses, s: academySessions })
      .from(academyRegistrations)
      .innerJoin(users, eq(users.id, academyRegistrations.userId))
      .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
      .innerJoin(academySessions, eq(academySessions.id, p.sessionId))
      .where(eq(academyRegistrations.id, p.registrationId));
    if (!row) continue;
    await notify(db, { userId: p.userId, type: 'academy.promoted', title: (await notifText(db, p.payBy ? 'formation_place_a_payer' : 'formation_place')).title, body: row.c.title, link: '/espace/academy' });
    await sendMail({ to: row.u.email, ...(await mails.promotedEmail(db, { firstName: row.u.firstName, course: row.c, session: row.s, payBy: p.payBy })), tag: 'academy_promoted', userId: p.userId });
  }
}

/**
 * Au participant : son inscription a été annulée par quelqu'un d'autre (organisme, remboursement constaté par l'équipe).
 * `refund` : paiement remboursé. `silent` : inscription déjà annulée, l'e-mail de remboursement suffit.
 */
export async function notifyRegistrationCancelled(db: Db, r: typeof academyRegistrations.$inferSelect, opts: { refund?: string; silent?: boolean } = {}) {
  const c = await courseOr404(db, r.courseId);
  const [u] = await db.select({ email: users.email, firstName: users.firstName }).from(users).where(eq(users.id, r.userId));
  const [s] = r.sessionId ? await db.select().from(academySessions).where(eq(academySessions.id, r.sessionId)) : [];
  if (u) {
    const mail = await mails.registrationCancelledEmail(db, { firstName: u.firstName, course: c, session: s ?? null, paidOnline: r.paidOnline, refunded: !!opts.refund });
    await sendMail({ to: u.email, ...mail, tag: 'academy_registration_cancelled', userId: r.userId, ...(opts.refund ? { cle: `remboursement:${opts.refund}` } : {}) }).catch((err: unknown) => logger.error({ err, registrationId: r.id }, 'E-mail d’inscription annulée'));
  }
  if (!opts.silent) await notify(db, { userId: r.userId, type: 'academy.registration_cancelled', title: (await notifText(db, 'formation_inscription_annulee')).title, body: c.title, link: '/espace/academy' });
}

/** Prévient l'autre partie : le participant si l'organisateur a agi, l'organisateur si le participant a annulé. */
async function tellOthers(db: Db, c: AcademyCourse, r: typeof academyRegistrations.$inferSelect, from: string, byParticipant: boolean) {
  if (r.status === 'cancelled' && byParticipant) {
    const { title } = await notifText(db, 'formation_annulation_participant');
    const managers = await courseManagers(db, c);
    await notify(db, managers.map((m) => ({ userId: m.id, type: 'academy.registration_cancelled', title, body: c.title, link: `/espace/academy/organisateur/${c.id}` })));
  } else if (r.status === 'cancelled') await notifyRegistrationCancelled(db, r);
  else if (r.status === 'confirmed' && ['waitlisted', 'pending_payment'].includes(from)) {
    // (une correction de pointage, de « présent » à « confirmé », n'est pas une confirmation)
    await notify(db, { userId: r.userId, type: 'academy.registration_confirmed', title: (await notifText(db, 'formation_inscription_confirmee')).title, body: c.title, link: '/espace/academy' });
    const [u] = await db.select({ email: users.email, firstName: users.firstName }).from(users).where(eq(users.id, r.userId));
    const [s] = r.sessionId ? await db.select().from(academySessions).where(eq(academySessions.id, r.sessionId)) : [];
    if (u) await sendMail({ to: u.email, ...(await mails.registrationEmail(db, { firstName: u.firstName, course: c, session: s ?? null, status: r.status, paidOnline: r.paidOnline })), tag: 'academy_registration', userId: r.userId });
  }
}

/**
 * Changement de statut d'une inscription. Le participant peut seulement annuler la sienne ;
 * l'organisateur peut aussi confirmer (depuis la liste d'attente), marquer présent ou absent.
 */
export async function setRegistrationStatus(db: Db, actorId: string, registrationId: string, status: 'confirmed' | 'attended' | 'no_show' | 'cancelled') {
  const [reg] = await db.select().from(academyRegistrations).where(eq(academyRegistrations.id, registrationId));
  if (!reg) throw AppError.notFound('Inscription introuvable.');
  const course = await courseOr404(db, reg.courseId);
  const isOwner = reg.userId === actorId;
  const isManager = await canManageCourse(actorId, course);
  if (!isManager && !(isOwner && status === 'cancelled')) throw AppError.notFound('Inscription introuvable.');
  // Seuls le participant et l'organisateur (y compris l'équipe Wisal pour ses formations) passent ici

  const res = await db.transaction(async (tx) => {
    // En attente de paiement → confirmée par l'organisateur (règlement reçu hors ligne) ou annulée : la banque ne capturera plus.
    // Paiement verrouillé avant la session et l'inscription, comme le rappel de la banque (pas d'interblocage).
    // rien-en-dur: motif interne d'annulation d'un paiement (journal des paiements de l'équipe)
    const motive = status === 'confirmed' ? 'Confirmée par l’organisateur' : 'Inscription annulée';
    const closesPayment = status === 'confirmed' || status === 'cancelled';
    if (closesPayment) await cancelPendingPayments(tx, 'academy_registration', registrationId, motive);
    const s = reg.sessionId ? (await tx.select().from(academySessions).where(eq(academySessions.id, reg.sessionId)).for('update'))[0]! : null;
    const [cur] = await tx.select().from(academyRegistrations).where(eq(academyRegistrations.id, registrationId)).for('update');
    const from = cur!.status;
    if (from === status) return { reg: cur!, promoted: [] as Promoted[], from, changed: false, refunds: [] as Mail[] };
    if (from === 'cancelled') throw AppError.conflict('CANCELLED', 'Inscription annulée.');
    const holdsSeat = (st: string) => ['confirmed', 'attended', 'no_show', 'pending_payment'].includes(st);
    if (status === 'attended' || status === 'no_show') {
      if (!['confirmed', 'attended', 'no_show'].includes(from)) throw AppError.conflict('NOT_CONFIRMED', 'Seule une inscription confirmée peut être pointée.');
      if (s && s.startsAt > new Date()) throw AppError.conflict('NOT_STARTED', 'La présence se pointe à partir du début de la session.');
    }
    if (status === 'confirmed' && from === 'waitlisted' && s) {
      if (s.capacity !== null && s.seatsTaken >= s.capacity) throw AppError.conflict('FULL', 'Session complète : augmentez la capacité pour confirmer.');
      await tx.update(academySessions).set({ seatsTaken: sql`${academySessions.seatsTaken} + 1` }).where(eq(academySessions.id, s.id));
    }
    if (from === 'pending_payment' && closesPayment) await cancelPendingPayments(tx, 'academy_registration', registrationId, motive, { skipLocked: true });
    const [u] = await tx
      .update(academyRegistrations)
      .set({
        status,
        ...(status === 'cancelled' ? { cancelledAt: new Date() } : {}),
        ...(status === 'confirmed' && from === 'waitlisted' ? { promotedAt: new Date() } : {}),
        ...(from === 'pending_payment' ? { paymentDueAt: null } : {}),
      })
      .where(eq(academyRegistrations.id, registrationId))
      .returning();
    let promoted: Promoted[] = [];
    if (status === 'cancelled' && holdsSeat(from) && s) {
      const [after] = await tx.update(academySessions).set({ seatsTaken: sql`greatest(${academySessions.seatsTaken} - 1, 0)` }).where(eq(academySessions.id, s.id)).returning();
      promoted = await promoteWaitlist(tx, after!);
    }
    await audit(tx, { actorId, action: 'academy.registration_status', targetType: 'academy_registration', targetId: registrationId, meta: { from, to: status, byManager: isManager && !isOwner, paidOnline: cur!.paidOnline } });
    // Remboursement éventuel (conditions de vente) : à la main de l'équipe, qui doit le savoir
    const refunds = status === 'cancelled' && cur!.paidOnline ? await notifyRefundDue(tx, 'academy_registration', [registrationId], course.title) : [];
    return { reg: u!, promoted, from, changed: true, refunds };
  });
  await envoyerInscrits(res.refunds);
  await notifyPromoted(db, res.promoted);
  if (res.changed) await tellOthers(db, course, res.reg, res.from, isOwner).catch((err: unknown) => logger.error({ err, registrationId }, 'Messages de changement d’inscription'));
  return res.reg;
}

/** Inscrits d'une session (organisateur) : coordonnées pour organiser la formation et le règlement. */
export async function sessionRegistrations(db: Db, userId: string, sessionId: string) {
  const { s, c } = await managedSession(db, userId, sessionId);
  const rows = await db
    .select({ r: academyRegistrations, firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone })
    .from(academyRegistrations)
    .innerJoin(users, eq(users.id, academyRegistrations.userId))
    // Une personne qui a annulé n'a plus à transmettre ses coordonnées à l'organisme (liste et export CSV)
    .where(and(eq(academyRegistrations.sessionId, sessionId), ne(academyRegistrations.status, 'cancelled')))
    .orderBy(sql`case ${academyRegistrations.status} when 'confirmed' then 0 when 'attended' then 0 when 'no_show' then 1 when 'pending_payment' then 2 when 'waitlisted' then 3 else 4 end`, asc(academyRegistrations.createdAt));
  return {
    course: { id: c.id, title: c.title },
    session: s,
    items: rows.map((x) => {
      // Coordonnées et message : une fois l'inscription confirmée, et seulement avec la preuve que la personne a lu à qui ils vont (E6).
      // Ancien site, sans cette preuve : inscription valable, nom seul ; l'équipe Wisal a les coordonnées dans la demande
      const confirmed = ['confirmed', 'attended', 'no_show'].includes(x.r.status) && x.r.contactNoticeAt !== null;
      return { id: x.r.id, status: x.r.status, message: confirmed ? x.r.message : null, createdAt: x.r.createdAt, promotedAt: x.r.promotedAt, paidOnline: x.r.paidOnline, paymentDueAt: x.r.paymentDueAt, contactShared: confirmed, firstName: x.firstName, lastName: x.lastName, email: confirmed ? x.email : null, phone: confirmed ? x.phone : null };
    }),
  };
}

/** Cellule CSV sûre : guillemets doublés et neutralisation des formules (=, +, -, @) pour les tableurs. */
const cell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

// @dictionnaire statut.inscription_formation (libellés de la liste, au masculin dans l'export d'origine : repli)
const STATUS_FR: Record<string, string> = { confirmed: 'Confirmé', waitlisted: 'Liste d’attente', cancelled: 'Annulé', attended: 'Présent', no_show: 'Absent', pending_payment: 'En attente de paiement' };

export async function sessionRegistrationsCsv(db: Db, userId: string, sessionId: string): Promise<string> {
  const { items } = await sessionRegistrations(db, userId, sessionId);
  const header = ['prenom', 'nom', 'email', 'telephone', 'statut', 'paye', 'date', 'message'].map((k) => textOf(`api.export.inscrits.${k}`));
  const statusLabel = listLabels('statut.inscription_formation', STATUS_FR);
  const fmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Casablanca' });
  const lines = items.map((i) => [i.firstName, i.lastName, i.email, i.phone, statusLabel[i.status] ?? i.status, i.paidOnline ? textOf('api.export.oui') : textOf('api.export.non'), fmt.format(i.createdAt), i.message].map(cell).join(';'));
  // BOM UTF-8 + point-virgule : ouverture directe dans Excel en français
  return `\uFEFF${header.map(cell).join(';')}\r\n${lines.join('\r\n')}\r\n`;
}

/** Mes inscriptions (participant), avec les liens d'accès pour les inscriptions confirmées. */
export async function myRegistrations(db: Db, userId: string) {
  const rows = await db
    .select({ r: academyRegistrations, c: academyCourses, s: academySessions, orgName: organizations.name })
    .from(academyRegistrations)
    .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
    .leftJoin(academySessions, eq(academySessions.id, academyRegistrations.sessionId))
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .where(eq(academyRegistrations.userId, userId))
    .orderBy(desc(academyRegistrations.createdAt));
  const now = new Date();
  // Paiement par carte coupé : aucun bouton qui mènerait à un refus
  const carte = isCardPaymentAvailable();
  return rows.map(({ r, c, s, orgName }) => {
    const confirmed = r.status === 'confirmed';
    return {
      id: r.id,
      status: r.status,
      createdAt: r.createdAt,
      paidOnline: r.paidOnline,
      paymentDueAt: r.status === 'pending_payment' ? r.paymentDueAt : null,
      canPay: carte && r.status === 'pending_payment' && !!r.paymentDueAt && r.paymentDueAt > now && (s ? s.status === 'scheduled' && s.startsAt > now : c.status === 'published'),
      priceMad: s ? s.price : (c.elearningPrice ?? 0),
      course: { id: c.id, slug: c.slug, title: c.title, format: c.format, organizationName: orgName ?? 'Wisal' },
      session: s ? { id: s.id, startsAt: s.startsAt, endsAt: s.endsAt, city: s.city, venue: s.venue, price: s.price, status: s.status, onlineUrl: confirmed ? s.onlineUrl : null } : null,
      elearningUrl: confirmed && c.format === 'elearning' ? c.elearningUrl : null,
    };
  });
}

// ---------------------------------------------------------------- Modération (équipe Wisal)

export async function listForReview(db: Db, status: AcademyCourse['status'] | undefined, limit: number, offset: number) {
  const where = status ? eq(academyCourses.status, status) : eq(academyCourses.status, 'pending_review');
  const rows = await db
    .select({ c: academyCourses, orgName: organizations.name, orgVerified: organizations.verificationStatus, authorEmail: users.email })
    .from(academyCourses)
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .innerJoin(users, eq(users.id, academyCourses.createdById))
    .where(where)
    .orderBy(asc(academyCourses.submittedAt), asc(academyCourses.createdAt))
    .limit(limit)
    .offset(offset);
  return rows.map((r) => ({ ...r.c, organizationName: r.orgName ?? 'Wisal', organizationVerified: r.orgVerified === 'approved', authorEmail: r.authorEmail }));
}

export async function decide(db: Db, staffId: string, courseId: string, decision: 'approve' | 'reject', reason?: string, ip?: string, updatedAt?: Date) {
  const { c, u } = await db.transaction(async (tx) => {
    const [c] = await tx.select().from(academyCourses).where(eq(academyCourses.id, courseId)).for('update');
    if (!c) throw AppError.notFound('Formation introuvable.');
    if (c.status !== 'pending_review') throw AppError.conflict('INVALID_STATUS', 'Cette formation n’est pas en attente de modération.');
    if (updatedAt && updatedAt.getTime() !== c.updatedAt.getTime()) throw AppError.conflict('COURSE_CHANGED', 'L’organisme a modifié cette formation depuis son affichage : relisez-la avant de décider.');
    const [u] = await tx
      .update(academyCourses)
      .set(decision === 'approve' ? { status: 'published', publishedAt: c.publishedAt ?? new Date(), rejectionReason: null, reviewedById: staffId } : { status: 'rejected', rejectionReason: reason ?? null, reviewedById: staffId })
      .where(eq(academyCourses.id, courseId))
      .returning();
    await audit(tx, { actorId: staffId, action: `academy.course_${decision === 'approve' ? 'approved' : 'rejected'}`, targetType: 'academy_course', targetId: courseId, meta: reason ? { reason } : {}, ip });
    return { c, u: u! };
  });
  const [author] = await db.select().from(users).where(eq(users.id, c.createdById));
  if (author) {
    await notify(db, { userId: author.id, type: 'academy.moderation', title: (await notifText(db, decision === 'approve' ? 'formation_publish' : 'formation_request_changes')).title, body: c.title, link: `/espace/academy/organisateur/${c.id}` });
    await sendMail({ to: author.email, ...(await mails.moderationEmail(db, { firstName: author.firstName, course: u, approved: decision === 'approve', reason })), tag: 'academy_moderation', userId: author.id });
  }
  return u;
}

// ---------------------------------------------------------------- Rappels (worker)

/**
 * Rappels aux inscrits confirmés : J-7 et J-1. La session n'est marquée « rappelée » qu'une fois tous ses inscrits traités :
 * un arrêt au milieu est repris au passage suivant. La clé d'unicité (rappel, session, date, inscrit) évite tout doublon, même
 * si deux workers passent ensemble ; la date en fait partie, car une session déplacée est rappelée de nouveau.
 * Le J-7 n'est pas envoyé si la session commence dans moins de 2 jours (le J-1 suffit).
 */
export async function runReminders(db: Db, now = new Date()): Promise<{ d7: number; d1: number }> {
  const day = 24 * 3600_000;
  // Réglages de l'automatisation « Rappel de formation » (Admin → Automatisations) et préférences des inscrits
  const { ruleConfig, userPrefs } = await import('../automations/automations.engine.js');
  const cfg = await ruleConfig(db, 'academy_reminder');
  if (!cfg.enabled) return { d7: 0, d1: 0 };
  const firstDays = Number(cfg.params.firstDays);
  const lastDays = Number(cfg.params.lastDays);
  const d7Sessions = cfg.params.firstEnabled === true
    ? await db
        .select()
        .from(academySessions)
        .where(
          and(
            eq(academySessions.status, 'scheduled'),
            isNull(academySessions.reminder7SentAt),
            lte(academySessions.startsAt, new Date(now.getTime() + firstDays * day)),
            gt(academySessions.startsAt, new Date(now.getTime() + (lastDays + 1) * day)),
          ),
        )
    : [];
  const d1Sessions = await db
    .select()
    .from(academySessions)
    .where(and(eq(academySessions.status, 'scheduled'), isNull(academySessions.reminder1SentAt), lte(academySessions.startsAt, new Date(now.getTime() + lastDays * day)), gt(academySessions.startsAt, now)));
  const envoyes = { d7: 0, d1: 0 };
  for (const [list, kind] of [[d7Sessions, 'd7'], [d1Sessions, 'd1']] as const) {
    for (const s of list) {
      const [c] = await db.select().from(academyCourses).where(eq(academyCourses.id, s.courseId));
      if (!c) continue; // (formation archivée ou retirée : la session a toujours lieu, les inscrits sont rappelés)
      const regs = await db
        .select({ id: users.id, email: users.email, firstName: users.firstName })
        .from(academyRegistrations)
        .innerJoin(users, eq(users.id, academyRegistrations.userId))
        .where(and(eq(academyRegistrations.sessionId, s.id), eq(academyRegistrations.status, 'confirmed')));
      let complet = true;
      for (const r of regs) {
        try {
          if (!(await userPrefs(db, r.id)).formations.email) continue;
          await sendMail({
            to: r.email,
            ...(await mails.reminderEmail(db, { firstName: r.firstName, course: c, session: s, daysBefore: kind === 'd7' ? firstDays : lastDays })),
            tag: `academy_reminder_${kind}`,
            userId: r.id,
            cle: `rappel:${kind}:${s.id}:${s.startsAt.getTime()}:${r.id}`,
          });
          envoyes[kind]++;
        } catch (err) {
          complet = false; // les autres inscrits sont rappelés quand même ; la session est reprise au passage suivant
          logger.error({ err, sessionId: s.id, kind }, 'Rappel de formation');
        }
      }
      // Déplacée pendant l'envoi : la nouvelle date a droit à son rappel
      if (complet) await db.update(academySessions).set(kind === 'd7' ? { reminder7SentAt: now } : { reminder1SentAt: now }).where(and(eq(academySessions.id, s.id), eq(academySessions.startsAt, s.startsAt)));
    }
  }
  return envoyes;
}

// ---------------------------------------------------------------- Administration : toutes les sessions

export type AdminSessionQuery = {
  status?: 'scheduled' | 'cancelled' | undefined;
  when: 'upcoming' | 'past' | 'all';
  courseId?: string | undefined;
  q?: string | undefined;
  limit: number;
  offset: number;
};

/**
 * Sessions de toutes les formations (publiées ou non) pour l'équipe Wisal : remplissage, liste d'attente,
 * inscriptions en attente de paiement et montant encaissé en ligne. Aucune coordonnée de participant.
 */
export async function listSessionsForAdmin(db: Db, q: AdminSessionQuery) {
  const now = new Date();
  const conds: (SQL | undefined)[] = [
    q.status ? eq(academySessions.status, q.status) : undefined,
    q.when === 'upcoming' ? gt(academySessions.endsAt, now) : q.when === 'past' ? lte(academySessions.endsAt, now) : undefined,
    q.courseId ? eq(academySessions.courseId, q.courseId) : undefined,
  ];
  if (q.q) {
    const like = `%${likeEscape(q.q)}%`;
    conds.push(or(sql`${academyCourses.title} ilike ${like}`, sql`${academySessions.city} ilike ${like}`, sql`${organizations.name} ilike ${like}`));
  }
  const where = and(...conds);
  const base = db
    .select({ s: academySessions, c: { id: academyCourses.id, slug: academyCourses.slug, title: academyCourses.title, status: academyCourses.status, format: academyCourses.format }, orgName: organizations.name })
    .from(academySessions)
    .innerJoin(academyCourses, eq(academyCourses.id, academySessions.courseId))
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .where(where);
  const rows = await base.orderBy(q.when === 'past' ? desc(academySessions.startsAt) : asc(academySessions.startsAt), asc(academySessions.id)).limit(q.limit).offset(q.offset);
  const [{ total }] = (await db
    .select({ total: sql<number>`count(*)::int` })
    .from(academySessions)
    .innerJoin(academyCourses, eq(academyCourses.id, academySessions.courseId))
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .where(where)) as [{ total: number }];
  const ids = rows.map((r) => r.s.id);
  const counts = ids.length
    ? await db
        .select({ sessionId: academyRegistrations.sessionId, status: academyRegistrations.status, paidOnline: academyRegistrations.paidOnline, n: sql<number>`count(*)::int` })
        .from(academyRegistrations)
        .where(inArray(academyRegistrations.sessionId, ids))
        .groupBy(academyRegistrations.sessionId, academyRegistrations.status, academyRegistrations.paidOnline)
    : [];
  const sum = (sid: string, f: (c: (typeof counts)[number]) => boolean) => counts.filter((c) => c.sessionId === sid && f(c)).reduce((a, c) => a + c.n, 0);
  return {
    items: rows.map(({ s, c, orgName }) => ({
      id: s.id,
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      city: s.city,
      venue: s.venue,
      online: !s.city,
      onlineUrl: s.onlineUrl,
      capacity: s.capacity,
      seatsTaken: s.seatsTaken,
      price: s.price,
      status: s.status,
      cancelReason: s.cancelReason,
      registrationDeadline: s.registrationDeadline,
      course: c,
      organizationName: orgName ?? 'Wisal',
      counts: {
        confirmed: sum(s.id, (x) => ['confirmed', 'attended', 'no_show'].includes(x.status)),
        waitlisted: sum(s.id, (x) => x.status === 'waitlisted'),
        pendingPayment: sum(s.id, (x) => x.status === 'pending_payment'),
        cancelled: sum(s.id, (x) => x.status === 'cancelled'),
        paidOnline: sum(s.id, (x) => x.paidOnline && x.status !== 'cancelled'),
      },
    })),
    total,
  };
}
