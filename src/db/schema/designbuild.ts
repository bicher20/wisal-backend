/**
 * Wisal Design (conception de cabinets) et Wisal Build (travaux) : annuaire de professionnels,
 * demandes de projet (brief de conception / demande de devis travaux), transmission contrôlée par l'équipe Wisal,
 * devis des professionnels et galerie d'inspiration.
 */
import { sql } from 'drizzle-orm';
import { type AnyPgColumn, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, boolean } from 'drizzle-orm/pg-core';
// Import direct du fichier principal : les tables partagées y sont définies
import { leads, organizations, users } from '../schema.js';
import { photoOrigine } from '../origine.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Rubrique d'un professionnel ou d'une demande : conception (Design) ou travaux (Build). */
export const proRubric = pgEnum('pro_rubric', ['design', 'build']);
/** Cycle de vie d'une fiche professionnelle : modérée par l'équipe avant publication. */
export const proProfileStatus = pgEnum('pro_profile_status', ['draft', 'pending', 'published', 'rejected', 'suspended']);
/** Unité de l'indication de prix affichée sur la fiche. */
export const proPriceUnit = pgEnum('pro_price_unit', ['per_m2', 'per_project', 'per_day']);
/** Avancement d'une demande de projet, visible par le praticien. */
export const projectStatus = pgEnum('project_status', ['received', 'forwarded', 'quoted', 'in_progress', 'completed', 'cancelled']);
/** Transmission d'une demande à un professionnel. */
export const projectForwardStatus = pgEnum('project_forward_status', ['sent', 'viewed', 'quoted', 'declined']);

/** Fiche publique d'un professionnel (une par organisation). Le badge « vérifié » vient de la vérification de l'organisation. */
export const proProfiles = pgTable(
  'pro_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    rubrics: proRubric('rubrics').array().notNull(),
    headline: text('headline').notNull(),
    description: text('description').notNull().default(''),
    /** Clés de services (voir DESIGN_SERVICES / BUILD_TRADES). */
    services: text('services').array().notNull().default(sql`'{}'::text[]`),
    /** Villes desservies. */
    cities: text('cities').array().notNull().default(sql`'{}'::text[]`),
    priceMinMad: integer('price_min_mad'),
    priceMaxMad: integer('price_max_mad'),
    priceUnit: proPriceUnit('price_unit'),
    yearsExperience: integer('years_experience'),
    dentalProjectsCount: integer('dental_projects_count'),
    website: text('website'),
    status: proProfileStatus('status').notNull().default('draft'),
    rejectionReason: text('rejection_reason'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pro_profiles_org_uq').on(t.organizationId),
    uniqueIndex('pro_profiles_slug_uq').on(t.slug),
    index('pro_profiles_status_idx').on(t.status),
    check('pro_profiles_rubrics_ck', sql`cardinality(${t.rubrics}) >= 1`),
    check('pro_profiles_price_ck', sql`${t.priceMinMad} is null or ${t.priceMaxMad} is null or ${t.priceMinMad} <= ${t.priceMaxMad}`),
  ],
);

/** Photos de réalisations (portfolio), traitées par le pipeline d'images (WebP, EXIF supprimé). */
export const proPhotos = pgTable(
  'pro_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => proProfiles.id, { onDelete: 'cascade' }),
    caption: text('caption'),
    storageKey: text('storage_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    position: integer('position').notNull().default(0),
    /** Origine de l'image : voir src/db/origine.ts. */
    origine: photoOrigine('origine').notNull().default('photo'),
    createdAt: createdAt(),
  },
  (t) => [index('pro_photos_profile_idx').on(t.profileId, t.position)],
);

/** Demande de projet : brief de conception (Design) ou demande de devis travaux (Build). Toujours adossée à un lead du CRM. */
export const projectRequests = pgTable(
  'project_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    rubric: proRubric('rubric').notNull(),
    /** Détails validés par le schéma de la rubrique (surface, fauteuils, budget, délais, corps de métier…). */
    details: jsonb('details').notNull().default({}),
    city: text('city').notNull(),
    /** Annonce Immo liée (local trouvé sur Wisal), si renseignée. */
    listingId: uuid('listing_id'),
    /** Professionnels souhaités par le praticien (simple souhait : l'équipe décide de la transmission). */
    wishedProfileIds: uuid('wished_profile_ids').array().notNull().default(sql`'{}'::uuid[]`),
    status: projectStatus('status').notNull().default('received'),
    /** Proposition retenue par le praticien (une transmission de cette demande) ; ne vaut jamais accord de partage de ses coordonnées. */
    chosenForwardId: uuid('chosen_forward_id').references((): AnyPgColumn => projectForwards.id, { onDelete: 'set null' }),
    chosenAt: timestamp('chosen_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('project_requests_lead_uq').on(t.leadId), index('project_requests_status_idx').on(t.rubric, t.status)],
);

/** Historique visible par le praticien (frise d'avancement). */
export const projectEvents = pgTable(
  'project_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => projectRequests.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    actorId: uuid('actor_id'),
    /** Texte destiné au praticien (jamais de donnée interne). */
    note: text('note'),
    /** Texte du dictionnaire (historique.*) affiché quand `note` est vide : modifiable dans l'admin, variables dans message_vars. */
    messageKey: text('message_key'),
    messageVars: jsonb('message_vars').$type<Record<string, string | number>>(),
    createdAt: createdAt(),
  },
  (t) => [index('project_events_request_idx').on(t.requestId, t.createdAt)],
);

/** Transmission décidée par l'équipe Wisal d'une demande à un professionnel. */
export const projectForwards = pgTable(
  'project_forwards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => projectRequests.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => proProfiles.id, { onDelete: 'cascade' }),
    forwardedById: uuid('forwarded_by_id')
      .notNull()
      .references(() => users.id),
    /** Coordonnées du praticien communiquées au professionnel : seulement avec son consentement. */
    contactShared: boolean('contact_shared').notNull().default(false),
    noteToPro: text('note_to_pro'),
    status: projectForwardStatus('status').notNull().default('sent'),
    declineReason: text('decline_reason'),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('project_forwards_uq').on(t.requestId, t.profileId), index('project_forwards_profile_idx').on(t.profileId, t.createdAt)],
);

/** Devis d'un professionnel en réponse à une transmission (montant indicatif + PDF facultatif dans les documents privés). */
export const projectQuotes = pgTable(
  'project_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    forwardId: uuid('forward_id')
      .notNull()
      .references(() => projectForwards.id, { onDelete: 'cascade' }),
    amountMad: integer('amount_mad'),
    delayWeeks: integer('delay_weeks'),
    message: text('message').notNull(),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    documentId: uuid('document_id'),
    createdById: uuid('created_by_id')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('project_quotes_forward_uq').on(t.forwardId)],
);

/** Galerie d'inspiration gérée par l'équipe Wisal (réalisations, idées d'aménagement). */
export const inspirationStatus = pgEnum('inspiration_status', ['draft', 'published']);
export const inspirations = pgTable(
  'inspirations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    rubric: proRubric('rubric').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    /** Professionnel crédité (facultatif). */
    profileId: uuid('profile_id').references(() => proProfiles.id, { onDelete: 'set null' }),
    storageKey: text('storage_key'),
    width: integer('width'),
    height: integer('height'),
    /** Origine de l'image : voir src/db/origine.ts. */
    origine: photoOrigine('origine').notNull().default('photo'),
    status: inspirationStatus('status').notNull().default('draft'),
    position: integer('position').notNull().default(0),
    createdById: uuid('created_by_id'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('inspirations_slug_uq').on(t.slug), index('inspirations_status_idx').on(t.rubric, t.status, t.position)],
);
