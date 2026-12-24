/**
 * Wisal Academy : formations continues pour chirurgiens-dentistes, assistant(e)s et prothésistes.
 * Une formation (cours) appartient à un organisme de formation (organisation) ou à Wisal (organisation nulle),
 * et propose des sessions datées (présentiel ou en ligne en direct) ; l'e-learning n'a pas de date.
 * Formation payante : paiement par carte (CMI) via le module de paiement commun quand il est disponible
 * (inscription « en attente de paiement », place réservée) ; sinon règlement direct auprès de l'organisateur.
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { consentTexts, leads, organizations, users } from '../schema.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const academyCourseStatus = pgEnum('academy_course_status', ['draft', 'pending_review', 'published', 'rejected', 'archived']);
export const academyFormat = pgEnum('academy_format', ['in_person', 'live_online', 'elearning']);
export const academySessionStatus = pgEnum('academy_session_status', ['scheduled', 'cancelled']);
/** pending_payment : place réservée en attendant le paiement par carte (annulée automatiquement après le délai). */
export const academyRegistrationStatus = pgEnum('academy_registration_status', ['confirmed', 'waitlisted', 'cancelled', 'attended', 'no_show', 'pending_payment']);

export const academyCourses = pgTable(
  'academy_courses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    /** Organisme de formation ; nul = formation proposée par Wisal. */
    organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'restrict' }),
    createdById: uuid('created_by_id')
      .notNull()
      .references(() => users.id),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    /** Texte brut (paragraphes séparés par des lignes vides) : pas de HTML stocké. */
    description: text('description').notNull(),
    objectives: text('objectives').array().notNull().default(sql`'{}'::text[]`),
    theme: text('theme').notNull(),
    audiences: text('audiences').array().notNull().default(sql`'{}'::text[]`),
    level: text('level').notNull().default('all'),
    format: academyFormat('format').notNull(),
    language: text('language').notNull().default('fr'),
    durationHours: integer('duration_hours'),
    trainers: text('trainers'),
    /** Mention d'accréditation déclarée par l'organisme (ex. heures de formation continue) : non vérifiée par Wisal. */
    accreditation: text('accreditation'),
    /** E-learning : prix (MAD, 0 = gratuit) et lien d'accès communiqué aux seuls inscrits. */
    elearningPrice: integer('elearning_price'),
    elearningUrl: text('elearning_url'),
    status: academyCourseStatus('status').notNull().default('draft'),
    rejectionReason: text('rejection_reason'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    reviewedById: uuid('reviewed_by_id').references(() => users.id),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('academy_courses_slug_uq').on(t.slug),
    index('academy_courses_status_idx').on(t.status, t.publishedAt),
    index('academy_courses_org_idx').on(t.organizationId),
  ],
);

export const academySessions = pgTable(
  'academy_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => academyCourses.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    /** Présentiel : ville et lieu ; en ligne : nuls. */
    city: text('city'),
    venue: text('venue'),
    /** Lien de la classe virtuelle : communiqué aux seuls inscrits confirmés. */
    onlineUrl: text('online_url'),
    /** Nombre de places ; nul = illimité. */
    capacity: integer('capacity'),
    /** Places confirmées, tenu à jour dans la même transaction que les inscriptions. */
    seatsTaken: integer('seats_taken').notNull().default(0),
    price: integer('price').notNull().default(0),
    registrationDeadline: timestamp('registration_deadline', { withTimezone: true }),
    status: academySessionStatus('status').notNull().default('scheduled'),
    cancelReason: text('cancel_reason'),
    reminder7SentAt: timestamp('reminder7_sent_at', { withTimezone: true }),
    reminder1SentAt: timestamp('reminder1_sent_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('academy_sessions_course_idx').on(t.courseId, t.startsAt),
    index('academy_sessions_upcoming_idx').on(t.status, t.startsAt),
    check('academy_sessions_dates_ck', sql`${t.endsAt} >= ${t.startsAt}`),
    check('academy_sessions_capacity_ck', sql`${t.capacity} is null or (${t.capacity} > 0 and ${t.seatsTaken} <= ${t.capacity})`),
    check('academy_sessions_price_ck', sql`${t.price} >= 0`),
  ],
);

export const academyRegistrations = pgTable(
  'academy_registrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Session datée ; nulle pour une inscription à un e-learning (accès au cours). */
    sessionId: uuid('session_id').references(() => academySessions.id, { onDelete: 'cascade' }),
    courseId: uuid('course_id')
      .notNull()
      .references(() => academyCourses.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: academyRegistrationStatus('status').notNull(),
    message: text('message'),
    /** Lead créé dans le CRM Wisal pour cette inscription. */
    leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    partnerConsent: boolean('partner_consent').notNull().default(false),
    /** Preuve que l'inscrit a lu à qui vont ses coordonnées (A03-4) : date et texte exact. Vide : preuve non enregistrée. */
    contactNoticeAt: timestamp('contact_notice_at', { withTimezone: true }),
    contactNoticeVersion: text('contact_notice_version').references(() => consentTexts.version),
    promotedAt: timestamp('promoted_at', { withTimezone: true }),
    /** Inscription payante en attente : date limite de paiement (place rendue ensuite). */
    paymentDueAt: timestamp('payment_due_at', { withTimezone: true }),
    /** Payée par carte sur Wisal (module de paiement commun). */
    paidOnline: boolean('paid_online').notNull().default(false),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Une seule inscription active par personne et par session (ou par e-learning)
    uniqueIndex('academy_registrations_active_uq')
      .on(t.courseId, t.userId, sql`coalesce(${t.sessionId}, '00000000-0000-0000-0000-000000000000'::uuid)`)
      .where(sql`${t.status} <> 'cancelled'`),
    index('academy_registrations_session_idx').on(t.sessionId, t.status, t.createdAt),
    index('academy_registrations_user_idx').on(t.userId, t.createdAt),
    index('academy_registrations_due_idx').on(t.status, t.paymentDueAt),
  ],
);

export type AcademyCourse = typeof academyCourses.$inferSelect;
export type AcademySession = typeof academySessions.$inferSelect;
export type AcademyRegistration = typeof academyRegistrations.$inferSelect;
