/**
 * Wisal Lab : annuaire des laboratoires de prothèse + bons de travail numériques + suivi.
 * Version simple (décision du 17/12/2026) : pas de devis en ligne ni de retouches (phase 2).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgEnum, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations, users } from '../schema.js';
import { photoOrigine } from '../origine.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Fiche publique d'un laboratoire (une par structure de type « lab »). */
export const labProfiles = pgTable(
  'lab_profiles',
  {
    organizationId: uuid('organization_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    workTypes: text('work_types').array().notNull().default(sql`'{}'::text[]`),
    materials: text('materials').array().notNull().default(sql`'{}'::text[]`),
    citiesServed: text('cities_served').array().notNull().default(sql`'{}'::text[]`),
    turnaroundDays: smallint('turnaround_days'),
    acceptsDigital: boolean('accepts_digital').notNull().default(true),
    phone: text('phone'),
    website: text('website'),
    published: boolean('published').notNull().default(false),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('lab_profiles_slug_uq').on(t.slug), index('lab_profiles_published_idx').on(t.published)],
);

export const labProfilePhotos = pgTable(
  'lab_profile_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    position: smallint('position').notNull().default(0),
    /** Origine de l'image : voir src/db/origine.ts. */
    origine: photoOrigine('origine').notNull().default('photo'),
    createdAt: createdAt(),
  },
  (t) => [index('lab_profile_photos_org_idx').on(t.organizationId, t.position)],
);

export const labOrderStatus = pgEnum('lab_order_status', [
  'sent', // envoyé par le praticien
  'received', // reçu par le laboratoire
  'in_production', // en fabrication
  'try_in', // essayage
  'shipped', // expédié
  'delivered', // livré
  'cancelled', // annulé
]);

/** Bon de travail : du praticien vers un laboratoire. Patient désigné par une référence pseudonyme uniquement. */
export const labOrders = pgTable(
  'lab_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reference: text('reference').notNull(),
    labOrganizationId: uuid('lab_organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    dentistId: uuid('dentist_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    patientRef: text('patient_ref').notNull(),
    workType: text('work_type').notNull(),
    teeth: smallint('teeth').array().notNull().default(sql`'{}'::smallint[]`),
    material: text('material'),
    shadeSystem: text('shade_system'),
    shade: text('shade'),
    dueDate: date('due_date'),
    notes: text('notes').notNull().default(''),
    /** Détails propres au type de travail (ex. implant : système, diamètre). */
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    status: labOrderStatus('status').notNull().default('sent'),
    cancelReason: text('cancel_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('lab_orders_reference_uq').on(t.reference),
    index('lab_orders_lab_idx').on(t.labOrganizationId, t.status, t.createdAt),
    index('lab_orders_dentist_idx').on(t.dentistId, t.createdAt),
    check('lab_orders_patient_ref_len', sql`char_length(${t.patientRef}) between 2 and 40`),
  ],
);

export const labOrderEvents = pgTable(
  'lab_order_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => labOrders.id, { onDelete: 'cascade' }),
    status: labOrderStatus('status').notNull(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [index('lab_order_events_order_idx').on(t.orderId, t.createdAt)],
);

export const labOrderMessages = pgTable(
  'lab_order_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => labOrders.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    fromLab: boolean('from_lab').notNull(),
    body: text('body').notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('lab_order_messages_order_idx').on(t.orderId, t.createdAt)],
);
