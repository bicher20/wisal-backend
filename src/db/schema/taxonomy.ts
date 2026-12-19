/**
 * Taxonomie : catégories et sous-catégories des rubriques, gérées par l'équipe sans code.
 * Les contenus gardent le `code` du terme (colonnes existantes) ; libellés, ordre, arbre, SEO et statut vivent ici.
 * Conception : docs/00-decisions.md (18/12/2026 — Catégories et sous-catégories gérées sans code).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { users } from '../schema.js';

export const taxonomyStatus = pgEnum('taxonomy_status', ['active', 'archived']);

export const taxonomyTerms = pgTable(
  'taxonomy_terms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Schéma (dimension) : `career.profession`, `immo.category`, `lab.work`… (registre : taxonomy.registry.ts). */
    scheme: text('scheme').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => taxonomyTerms.id, { onDelete: 'restrict' }),
    /** Valeur enregistrée dans les contenus : stable, jamais modifiée après création. */
    code: text('code').notNull(),
    slug: text('slug').notNull(),
    labelFr: text('label_fr').notNull(),
    labelAr: text('label_ar'),
    description: text('description'),
    /** Nom d'icône Phosphor (liste fermée côté API). */
    icon: text('icon'),
    sortOrder: integer('sort_order').notNull().default(0),
    status: taxonomyStatus('status').notNull().default('active'),
    /** Terme portant une règle métier : renommer, traduire, réordonner seulement. */
    locked: boolean('locked').notNull().default(false),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    /** Champs propres à un schéma (ex. coefficient de prix des catégories Équipement), déclarés dans le registre. */
    extra: jsonb('extra').$type<Record<string, unknown>>().notNull().default({}),
    /** Donnée d'exemple (démo client, catégories Fournitures d'exemple) : supprimée avec les exemples. */
    isExample: boolean('is_example').notNull().default(false),
    mergedIntoId: uuid('merged_into_id').references((): AnyPgColumn => taxonomyTerms.id, { onDelete: 'set null' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex('taxonomy_scheme_code_uq').on(t.scheme, t.code),
    uniqueIndex('taxonomy_scheme_slug_uq').on(t.scheme, t.slug),
    index('taxonomy_scheme_parent_idx').on(t.scheme, t.parentId, t.sortOrder),
    check('taxonomy_code_format', sql`${t.code} ~ '^[a-z0-9_]{1,60}$'`),
    check('taxonomy_not_own_parent', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    check('taxonomy_label_not_empty', sql`length(trim(${t.labelFr})) > 0`),
  ],
);
