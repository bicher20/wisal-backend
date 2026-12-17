import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  academyCourses,
  academyRegistrations,
  academySessions,
  memberships,
  organizations,
  users,
  type AcademyCourse,
  type AcademySession,
} from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { uniqueSlug } from '../../shared/utils/slug.js';
import { audit } from '../audit/audit.service.js';
import { check, orgRef, PLATFORM } from '../authz/authz.service.js';
import { createLead } from '../leads/leads.service.js';
import { notify } from '../notifications/notifications.service.js';
import * as mails from './academy.emails.js';
import type { CatalogQuery } from './academy.schema.js';

type CourseInput = Partial<Omit<AcademyCourse, 'id' | 'slug' | 'status' | 'createdAt' | 'updatedAt'>> & Record<string, unknown>;

// ---------------------------------------------------------------- Droits

/** Peut gérer une formation : membre administrateur de l'organisme, ou équipe contenus pour une formation Wisal. */
export async function canManageCourse(userId: string, course: Pick<AcademyCourse, 'organizationId'>): Promise<boolean> {
  return course.organizationId ? check(userId, 'can_manage', orgRef(course.organizationId)) : check(userId, 'can_edit_content', PLATFORM);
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
  const [c] = await db
    .insert(academyCourses)
    .values({ ...(rest as object), organizationId: orgId, createdById: userId, slug: uniqueSlug(String(input.title)), status: 'draft' } as typeof academyCourses.$inferInsert)
    .returning();
  await audit(db, { actorId: userId, action: 'academy.course_created', targetType: 'academy_course', targetId: c!.id });
  return c!;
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

export async function archiveCourse(db: Db, userId: string, id: string) {
  await managedCourse(db, userId, id);
  const [u] = await db.update(academyCourses).set({ status: 'archived' }).where(eq(academyCourses.id, id)).returning();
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
  return rows.map((r) => ({ ...r.c, organizationName: r.orgName ?? 'Wisal', upcomingSessions: r.sessions, registrations: r.registrations, waitlisted: r.waitlisted }));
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
  await managedSession(db, userId, sessionId);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(academySessions).where(eq(academySessions.id, sessionId)).for('update');
    if (s!.status === 'cancelled') throw AppError.conflict('CANCELLED', 'Session annulée.');
    const next = { ...s!, ...input };
    if (next.endsAt < next.startsAt) throw AppError.badRequest('DATES', 'La fin doit être après le début.');
    if (next.capacity !== null && next.capacity < s!.seatsTaken) {
      throw AppError.conflict('CAPACITY_BELOW_TAKEN', `${s!.seatsTaken} places sont déjà confirmées : la capacité ne peut pas être inférieure.`);
    }
    const [u] = await tx.update(academySessions).set(input).where(eq(academySessions.id, sessionId)).returning();
    // Capacité augmentée : la liste d'attente avance automatiquement
    const promoted = await promoteWaitlist(tx, u!);
    await audit(tx, { actorId: userId, action: 'academy.session_updated', targetType: 'academy_session', targetId: sessionId, meta: { fields: Object.keys(input), promoted: promoted.length } });
    return { session: u!, promoted };
  }).then(async (r) => {
    await notifyPromoted(db, r.promoted);
    return r.session;
  });
}

/** Annulation d'une session par l'organisateur : tous les inscrits sont prévenus par email. */
export async function cancelSession(db: Db, userId: string, sessionId: string, reason: string) {
  const { c } = await managedSession(db, userId, sessionId);
  const [s] = await db
    .update(academySessions)
    .set({ status: 'cancelled', cancelReason: reason })
    .where(and(eq(academySessions.id, sessionId), eq(academySessions.status, 'scheduled')))
    .returning();
  if (!s) throw AppError.conflict('CANCELLED', 'Session déjà annulée.');
  const regs = await db
    .select({ email: users.email, firstName: users.firstName, userId: users.id })
    .from(academyRegistrations)
    .innerJoin(users, eq(users.id, academyRegistrations.userId))
    .where(and(eq(academyRegistrations.sessionId, sessionId), inArray(academyRegistrations.status, ['confirmed', 'waitlisted'])));
  await audit(db, { actorId: userId, action: 'academy.session_cancelled', targetType: 'academy_session', targetId: sessionId, meta: { reason, registrants: regs.length } });
  await notify(db, regs.map((r) => ({ userId: r.userId, type: 'academy.session_cancelled', title: 'Session annulée', body: c.title, link: '/espace/academy' })));
  for (const r of regs) await sendMail({ to: r.email, ...mails.sessionCancelledEmail({ firstName: r.firstName, course: c, session: s, reason }), tag: 'academy_session_cancelled' });
  return s;
}

// ---------------------------------------------------------------- Catalogue public

const PUBLIC_COURSE = {
  id: academyCourses.id,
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
  if (q.q) {
    const like = `%${q.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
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
      organizationVerified: sql<boolean>`coalesce(${organizations.verificationStatus} = 'approved', true)`,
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
    items: rows.map((r) => ({ ...r, organizationName: r.organizationName ?? 'Wisal', nextStartsAt: r.nextStartsAt ? new Date(r.nextStartsAt).toISOString() : null })),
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
    .select({ c: academyCourses, orgName: organizations.name, orgVerified: organizations.verificationStatus, orgCity: organizations.city })
    .from(academyCourses)
    .leftJoin(organizations, eq(organizations.id, academyCourses.organizationId))
    .where(eq(academyCourses.slug, slug));
  if (!row) throw AppError.notFound('Formation introuvable.');
  const c = row.c;
  const manager = viewerId ? await canManageCourse(viewerId, c) : false;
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
    organization: c.organizationId ? { id: c.organizationId, name: row.orgName, city: row.orgCity, verified: row.orgVerified === 'approved' } : { id: null, name: 'Wisal', city: null, verified: true },
    canManage: manager,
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

type RegisterInput = { message?: string | undefined; partnerConsent: boolean; source: Record<string, string | undefined> };

/**
 * Inscription à une session : verrou de la ligne de session (FOR UPDATE) pour que deux inscriptions
 * simultanées ne dépassent jamais la capacité. Complet → liste d'attente. Le paiement se fait auprès de l'organisateur.
 */
export async function registerToSession(db: Db, userId: string, sessionId: string, input: RegisterInput) {
  const result = await db.transaction(async (tx) => {
    const [s] = await tx.select().from(academySessions).where(eq(academySessions.id, sessionId)).for('update');
    if (!s) throw AppError.notFound('Session introuvable.');
    const [c] = await tx.select().from(academyCourses).where(eq(academyCourses.id, s.courseId));
    if (!c || c.status !== 'published') throw AppError.notFound('Session introuvable.');
    const now = new Date();
    if (s.status !== 'scheduled' || s.startsAt <= now) throw AppError.conflict('SESSION_CLOSED', 'Les inscriptions à cette session sont fermées.');
    if (s.registrationDeadline && s.registrationDeadline <= now) throw AppError.conflict('DEADLINE_PASSED', 'La date limite d’inscription est dépassée.');
    if (await canManageCourse(userId, c)) throw AppError.badRequest('OWN_COURSE', 'Vous gérez cette formation : vous ne pouvez pas vous y inscrire.');
    const [existing] = await tx
      .select({ id: academyRegistrations.id })
      .from(academyRegistrations)
      .where(and(eq(academyRegistrations.sessionId, sessionId), eq(academyRegistrations.userId, userId), ne(academyRegistrations.status, 'cancelled')));
    if (existing) throw AppError.conflict('ALREADY_REGISTERED', 'Vous êtes déjà inscrit(e) à cette session.');
    const hasSeat = s.capacity === null || s.seatsTaken < s.capacity;
    const status = hasSeat ? ('confirmed' as const) : ('waitlisted' as const);
    if (hasSeat) await tx.update(academySessions).set({ seatsTaken: sql`${academySessions.seatsTaken} + 1` }).where(eq(academySessions.id, sessionId));
    const [r] = await tx
      .insert(academyRegistrations)
      .values({ sessionId, courseId: c.id, userId, status, message: input.message ?? null, partnerConsent: input.partnerConsent })
      .returning();
    return { registration: r!, course: c, session: s };
  });
  await afterRegistration(db, userId, result.course, result.session, result.registration, input);
  return result.registration;
}

/** Inscription à un e-learning : pas de capacité, accès confirmé immédiatement. */
export async function enrollElearning(db: Db, userId: string, courseId: string, input: RegisterInput) {
  const c = await courseOr404(db, courseId);
  if (c.status !== 'published' || c.format !== 'elearning') throw AppError.notFound('Formation introuvable.');
  if (await canManageCourse(userId, c)) throw AppError.badRequest('OWN_COURSE', 'Vous gérez cette formation : vous ne pouvez pas vous y inscrire.');
  let r;
  try {
    [r] = await db.insert(academyRegistrations).values({ courseId, userId, status: 'confirmed', message: input.message ?? null, partnerConsent: input.partnerConsent }).returning();
  } catch (err) {
    if ((err as { code?: string; cause?: { code?: string } }).code === '23505' || (err as { cause?: { code?: string } }).cause?.code === '23505') throw AppError.conflict('ALREADY_REGISTERED', 'Vous êtes déjà inscrit(e) à cette formation.');
    throw err;
  }
  await afterRegistration(db, userId, c, null, r!, input);
  return r!;
}

/** Après l'inscription : lead CRM Wisal, notifications et emails (organisateur et participant). */
async function afterRegistration(db: Db, userId: string, c: AcademyCourse, s: AcademySession | null, r: typeof academyRegistrations.$inferSelect, input: RegisterInput) {
  try {
    const lead = await createLead(db, userId, {
      rubric: 'academy',
      type: 'inscription_formation',
      subjectType: s ? 'academy_session' : 'academy_course',
      subjectId: s ? s.id : c.id,
      ...(s?.city ? { city: s.city } : {}),
      message: input.message,
      data: { courseTitle: c.title, courseSlug: c.slug, organizationId: c.organizationId, sessionStartsAt: s?.startsAt ?? null, registrationStatus: r.status, price: s ? s.price : c.elearningPrice },
      source: input.source,
      partnerConsent: input.partnerConsent,
    });
    await db.update(academyRegistrations).set({ leadId: lead.id }).where(eq(academyRegistrations.id, r.id));
  } catch (err) {
    logger.error({ err, registrationId: r.id }, 'Lead d’inscription Academy');
  }
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (u) await sendMail({ to: u.email, ...mails.registrationEmail({ firstName: u.firstName, course: c, session: s, status: r.status }), tag: 'academy_registration' });
  const managers = await courseManagers(db, c);
  await notify(
    db,
    managers.map((m) => ({ userId: m.id, type: 'academy.registration', title: r.status === 'waitlisted' ? 'Nouvelle inscription en liste d’attente' : 'Nouvelle inscription', body: c.title, link: `/espace/academy/organisateur/${c.id}` })),
  );
  for (const m of managers) {
    await sendMail({ to: m.email, ...mails.organizerNewRegistrationEmail({ firstName: m.firstName, course: c, session: s, status: r.status, attendee: u ? `${u.firstName} ${u.lastName}` : '' }), tag: 'academy_organizer_registration' });
  }
}

/** Administrateurs de l'organisme (pas l'équipe Wisal entière, prévenue par le lead). */
async function courseManagers(db: DbOrTx, c: Pick<AcademyCourse, 'organizationId'>) {
  if (!c.organizationId) return [];
  return db
    .select({ id: users.id, email: users.email, firstName: users.firstName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.organizationId, c.organizationId), inArray(memberships.role, ['owner', 'admin'])));
}

type Promoted = { registrationId: string; userId: string; courseId: string; sessionId: string };

/** Fait avancer la liste d'attente tant qu'il reste des places (à appeler dans une transaction, session verrouillée). */
async function promoteWaitlist(tx: DbOrTx, s: AcademySession): Promise<Promoted[]> {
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
  await tx.update(academyRegistrations).set({ status: 'confirmed', promotedAt: new Date() }).where(inArray(academyRegistrations.id, waiting.map((w) => w.id)));
  await tx.update(academySessions).set({ seatsTaken: sql`${academySessions.seatsTaken} + ${waiting.length}` }).where(eq(academySessions.id, s.id));
  return waiting.map((w) => ({ registrationId: w.id, userId: w.userId, courseId: w.courseId, sessionId: s.id }));
}

async function notifyPromoted(db: Db, list: Promoted[]) {
  for (const p of list) {
    const [row] = await db
      .select({ u: users, c: academyCourses, s: academySessions })
      .from(academyRegistrations)
      .innerJoin(users, eq(users.id, academyRegistrations.userId))
      .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
      .innerJoin(academySessions, eq(academySessions.id, p.sessionId))
      .where(eq(academyRegistrations.id, p.registrationId));
    if (!row) continue;
    await notify(db, { userId: p.userId, type: 'academy.promoted', title: 'Une place s’est libérée', body: row.c.title, link: '/espace/academy' });
    await sendMail({ to: row.u.email, ...mails.promotedEmail({ firstName: row.u.firstName, course: row.c, session: row.s }), tag: 'academy_promoted' });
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

  const res = await db.transaction(async (tx) => {
    const s = reg.sessionId ? (await tx.select().from(academySessions).where(eq(academySessions.id, reg.sessionId)).for('update'))[0]! : null;
    const [cur] = await tx.select().from(academyRegistrations).where(eq(academyRegistrations.id, registrationId)).for('update');
    const from = cur!.status;
    if (from === status) return { reg: cur!, promoted: [] as Promoted[] };
    if (from === 'cancelled') throw AppError.conflict('CANCELLED', 'Inscription annulée.');
    const holdsSeat = (st: string) => ['confirmed', 'attended', 'no_show'].includes(st);
    if (status === 'attended' || status === 'no_show') {
      if (!holdsSeat(from)) throw AppError.conflict('NOT_CONFIRMED', 'Seule une inscription confirmée peut être pointée.');
      if (s && s.startsAt > new Date()) throw AppError.conflict('NOT_STARTED', 'La présence se pointe à partir du début de la session.');
    }
    if (status === 'confirmed' && from === 'waitlisted' && s) {
      if (s.capacity !== null && s.seatsTaken >= s.capacity) throw AppError.conflict('FULL', 'Session complète : augmentez la capacité pour confirmer.');
      await tx.update(academySessions).set({ seatsTaken: sql`${academySessions.seatsTaken} + 1` }).where(eq(academySessions.id, s.id));
    }
    const [u] = await tx
      .update(academyRegistrations)
      .set({ status, ...(status === 'cancelled' ? { cancelledAt: new Date() } : {}), ...(status === 'confirmed' && from === 'waitlisted' ? { promotedAt: new Date() } : {}) })
      .where(eq(academyRegistrations.id, registrationId))
      .returning();
    let promoted: Promoted[] = [];
    if (status === 'cancelled' && holdsSeat(from) && s) {
      const [after] = await tx.update(academySessions).set({ seatsTaken: sql`greatest(${academySessions.seatsTaken} - 1, 0)` }).where(eq(academySessions.id, s.id)).returning();
      promoted = await promoteWaitlist(tx, after!);
    }
    await audit(tx, { actorId, action: 'academy.registration_status', targetType: 'academy_registration', targetId: registrationId, meta: { from, to: status, byManager: isManager && !isOwner } });
    return { reg: u!, promoted };
  });
  await notifyPromoted(db, res.promoted);
  return res.reg;
}

/** Inscrits d'une session (organisateur) : coordonnées pour organiser la formation et le règlement. */
export async function sessionRegistrations(db: Db, userId: string, sessionId: string) {
  const { s, c } = await managedSession(db, userId, sessionId);
  const rows = await db
    .select({ r: academyRegistrations, firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone })
    .from(academyRegistrations)
    .innerJoin(users, eq(users.id, academyRegistrations.userId))
    .where(eq(academyRegistrations.sessionId, sessionId))
    .orderBy(sql`case ${academyRegistrations.status} when 'confirmed' then 0 when 'attended' then 0 when 'no_show' then 1 when 'waitlisted' then 2 else 3 end`, asc(academyRegistrations.createdAt));
  return {
    course: { id: c.id, title: c.title },
    session: s,
    items: rows.map((x) => ({ id: x.r.id, status: x.r.status, message: x.r.message, createdAt: x.r.createdAt, promotedAt: x.r.promotedAt, firstName: x.firstName, lastName: x.lastName, email: x.email, phone: x.phone })),
  };
}

/** Cellule CSV sûre : guillemets doublés et neutralisation des formules (=, +, -, @) pour les tableurs. */
const cell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

const STATUS_FR: Record<string, string> = { confirmed: 'Confirmé', waitlisted: 'Liste d’attente', cancelled: 'Annulé', attended: 'Présent', no_show: 'Absent' };

export async function sessionRegistrationsCsv(db: Db, userId: string, sessionId: string): Promise<string> {
  const { items } = await sessionRegistrations(db, userId, sessionId);
  const header = ['Prénom', 'Nom', 'Email', 'Téléphone', 'Statut', 'Inscrit le', 'Message'];
  const fmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Casablanca' });
  const lines = items.map((i) => [i.firstName, i.lastName, i.email, i.phone, STATUS_FR[i.status] ?? i.status, fmt.format(i.createdAt), i.message].map(cell).join(';'));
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
  return rows.map(({ r, c, s, orgName }) => {
    const confirmed = r.status === 'confirmed';
    return {
      id: r.id,
      status: r.status,
      createdAt: r.createdAt,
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

export async function decide(db: Db, staffId: string, courseId: string, decision: 'approve' | 'reject', reason?: string, ip?: string) {
  const c = await courseOr404(db, courseId);
  if (c.status !== 'pending_review') throw AppError.conflict('INVALID_STATUS', 'Cette formation n’est pas en attente de modération.');
  const [u] = await db
    .update(academyCourses)
    .set(decision === 'approve' ? { status: 'published', publishedAt: c.publishedAt ?? new Date(), rejectionReason: null, reviewedById: staffId } : { status: 'rejected', rejectionReason: reason ?? null, reviewedById: staffId })
    .where(and(eq(academyCourses.id, courseId), eq(academyCourses.status, 'pending_review')))
    .returning();
  if (!u) throw AppError.conflict('INVALID_STATUS', 'Cette formation vient d’être traitée.');
  await audit(db, { actorId: staffId, action: `academy.course_${decision === 'approve' ? 'approved' : 'rejected'}`, targetType: 'academy_course', targetId: courseId, meta: reason ? { reason } : {}, ip });
  const [author] = await db.select().from(users).where(eq(users.id, c.createdById));
  if (author) {
    await notify(db, { userId: author.id, type: 'academy.moderation', title: decision === 'approve' ? 'Formation publiée' : 'Formation à corriger', body: c.title, link: `/espace/academy/organisateur/${c.id}` });
    await sendMail({ to: author.email, ...mails.moderationEmail({ firstName: author.firstName, course: u, approved: decision === 'approve', reason }), tag: 'academy_moderation' });
  }
  return u;
}

// ---------------------------------------------------------------- Rappels (worker)

/**
 * Rappels aux inscrits confirmés : J-7 et J-1. La date d'envoi est posée par un UPDATE … RETURNING
 * atomique : deux exécutions simultanées ne peuvent pas envoyer deux fois le même rappel.
 * Le J-7 n'est pas envoyé si la session commence dans moins de 2 jours (le J-1 suffit).
 */
export async function runReminders(db: Db, now = new Date()): Promise<{ d7: number; d1: number }> {
  const day = 24 * 3600_000;
  const d7Sessions = await db
    .update(academySessions)
    .set({ reminder7SentAt: now })
    .where(and(eq(academySessions.status, 'scheduled'), isNull(academySessions.reminder7SentAt), lte(academySessions.startsAt, new Date(now.getTime() + 7 * day)), gt(academySessions.startsAt, new Date(now.getTime() + 2 * day))))
    .returning();
  const d1Sessions = await db
    .update(academySessions)
    .set({ reminder1SentAt: now })
    .where(and(eq(academySessions.status, 'scheduled'), isNull(academySessions.reminder1SentAt), lte(academySessions.startsAt, new Date(now.getTime() + day)), gt(academySessions.startsAt, now)))
    .returning();
  let d7 = 0;
  let d1 = 0;
  for (const [list, kind] of [[d7Sessions, 'd7'], [d1Sessions, 'd1']] as const) {
    for (const s of list) {
      const [c] = await db.select().from(academyCourses).where(eq(academyCourses.id, s.courseId));
      if (!c || c.status !== 'published') continue;
      const regs = await db
        .select({ email: users.email, firstName: users.firstName })
        .from(academyRegistrations)
        .innerJoin(users, eq(users.id, academyRegistrations.userId))
        .where(and(eq(academyRegistrations.sessionId, s.id), eq(academyRegistrations.status, 'confirmed')));
      for (const r of regs) {
        await sendMail({ to: r.email, ...mails.reminderEmail({ firstName: r.firstName, course: c, session: s, daysBefore: kind === 'd7' ? 7 : 1 }), tag: `academy_reminder_${kind}` });
        if (kind === 'd7') d7++;
        else d1++;
      }
    }
  }
  return { d7, d1 };
}
