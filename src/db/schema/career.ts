/**
 * Rubriques Career (emploi et remplacements) et Campus (étudiants, jeunes diplômés).
 * Les offres d'emploi sont des annonces génériques (`listings`, rubrique `career`) : modération, expiration,
 * favoris, signalements et administration sont partagés avec les autres rubriques.
 */
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { listings, organizations, users } from '../schema.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/**
 * Visibilité du profil candidat :
 * - applications_only (défaut) : visible uniquement par les recruteurs auxquels le candidat postule ;
 * - searchable : présent dans la CVthèque, anonyme tant que le recruteur n'a pas débloqué le profil (crédits) ;
 * - hidden : invisible, même pour les candidatures déjà envoyées (le recruteur garde la candidature reçue).
 */
export const candidateVisibility = pgEnum('candidate_visibility', ['applications_only', 'searchable', 'hidden']);

export const applicationStatus = pgEnum('application_status', ['submitted', 'viewed', 'shortlisted', 'interview', 'offer', 'hired', 'rejected', 'withdrawn']);

/** Profil candidat (un par compte). Les étudiants Campus ont le même profil, avec école et année de diplôme. */
export const candidateProfiles = pgTable(
  'candidate_profiles',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    headline: text('headline').notNull(),
    profession: text('profession').notNull(),
    specialties: jsonb('specialties').$type<string[]>().notNull().default([]),
    experienceLevel: text('experience_level').notNull(),
    yearsExperience: integer('years_experience').notNull().default(0),
    city: text('city').notNull(),
    mobilityCities: jsonb('mobility_cities').$type<string[]>().notNull().default([]),
    contractTypes: jsonb('contract_types').$type<string[]>().notNull().default([]),
    availableFrom: date('available_from'),
    summary: text('summary'),
    skills: jsonb('skills').$type<string[]>().notNull().default([]),
    languages: jsonb('languages').$type<string[]>().notNull().default([]),
    experiences: jsonb('experiences').$type<{ title: string; employer: string; city?: string; from: string; to?: string }[]>().notNull().default([]),
    education: jsonb('education').$type<{ diploma: string; school: string; year?: number }[]>().notNull().default([]),
    /** Campus */
    isStudent: boolean('is_student').notNull().default(false),
    school: text('school'),
    graduationYear: integer('graduation_year'),
    visibility: candidateVisibility('visibility').notNull().default('applications_only'),
    cvDocumentId: uuid('cv_document_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('candidate_profiles_search_idx').on(t.visibility, t.profession, t.city)],
);

/** Candidature à une offre. Un candidat postule une seule fois par offre. */
export const jobApplications = pgTable(
  'job_applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    coverLetter: text('cover_letter'),
    /** CV joint à la candidature (copie figée au moment de l'envoi). */
    cvDocumentId: uuid('cv_document_id').notNull(),
    status: applicationStatus('status').notNull().default('submitted'),
    statusChangedAt: timestamp('status_changed_at', { withTimezone: true }).notNull().defaultNow(),
    /** Note privée du recruteur, jamais montrée au candidat. */
    recruiterNote: text('recruiter_note'),
    reminderSentAt: timestamp('reminder_sent_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('job_applications_listing_candidate_uq').on(t.listingId, t.candidateId),
    index('job_applications_candidate_idx').on(t.candidateId),
    index('job_applications_listing_status_idx').on(t.listingId, t.status),
  ],
);

/** Historique des changements de statut (fil de suivi visible par le candidat, sans les notes privées). */
export const jobApplicationEvents = pgTable(
  'job_application_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => jobApplications.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id'),
    fromStatus: applicationStatus('from_status'),
    toStatus: applicationStatus('to_status').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('job_application_events_app_idx').on(t.applicationId, t.createdAt)],
);

/**
 * Déblocage d'un profil de la CVthèque par un recruteur (payé en crédits, une seule fois).
 * Le candidat peut voir qui a débloqué son profil (transparence).
 */
export const cvUnlocks = pgTable(
  'cv_unlocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    recruiterId: uuid('recruiter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    creditsSpent: integer('credits_spent').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('cv_unlocks_recruiter_candidate_uq').on(t.recruiterId, t.candidateId), index('cv_unlocks_candidate_idx').on(t.candidateId)],
);

export const campusEventStatus = pgEnum('campus_event_status', ['draft', 'published', 'archived']);

/** Événements Campus (salons, journées portes ouvertes, congrès étudiants), gérés par l'équipe Wisal. */
export const campusEvents = pgTable(
  'campus_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    description: text('description').notNull(),
    city: text('city').notNull(),
    venue: text('venue'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    organizer: text('organizer'),
    externalUrl: text('external_url'),
    status: campusEventStatus('status').notNull().default('draft'),
    createdById: uuid('created_by_id'),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('campus_events_slug_uq').on(t.slug),
    index('campus_events_upcoming_idx').on(t.status, t.startsAt),
    check('campus_events_dates_chk', sql`${t.endsAt} is null or ${t.endsAt} >= ${t.startsAt}`),
  ],
);

/** Membres d'une structure chargés du recrutement (droit OpenFGA `recruiter` sur l'organisation). */
export const organizationRecruiters = pgTable(
  'organization_recruiters',
  {
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    grantedById: uuid('granted_by_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('organization_recruiters_uq').on(t.organizationId, t.userId)],
);
