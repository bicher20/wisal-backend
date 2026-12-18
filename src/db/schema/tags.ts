/**
 * Tags communs (vocabulaire unique géré par l'équipe) et étiquettes internes du CRM.
 * Conception : docs/00-decisions.md (18/12/2026 — Tags communs) et docs/rubriques/tags.md.
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { cmsPages, leads, listings, organizations, users } from '../schema.js';
import { academyCourses } from './academy.js';
import { candidateProfiles } from './career.js';
import { inspirations } from './designbuild.js';
import { supplyProducts } from './supply.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Facettes du vocabulaire : spécialité clinique, compétence, thème, usage clinique (produits), espace du cabinet. */
export const tagFacet = pgEnum('tag_facet', ['specialty', 'skill', 'theme', 'clinical_use', 'space']);
export const tagStatus = pgEnum('tag_status', ['active', 'archived']);
/** Types de contenus qui portent des tags (une colonne de clé étrangère par type dans `tag_links`). */
export const tagTarget = pgEnum('tag_target', ['listing', 'candidate', 'course', 'page', 'product', 'inspiration']);
/** manual : choisi par l'auteur ; derived : recalculé depuis un champ structuré (spécialités, thème). */
export const tagLinkOrigin = pgEnum('tag_link_origin', ['manual', 'derived']);

export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    facet: tagFacet('facet').notNull(),
    labelFr: text('label_fr').notNull(),
    labelAr: text('label_ar'),
    description: text('description'),
    /** Libellé normalisé (minuscules, sans accents ni ponctuation, pluriels simples retirés) : unicité par facette. */
    norm: text('norm').notNull(),
    /** Synonymes normalisés (recherche, fusion). */
    synonyms: text('synonyms').array().notNull().default(sql`'{}'::text[]`),
    /** Clés des listes fixes existantes reliées à ce tag (ex. `career.specialty:orthodontics`). */
    sourceKeys: text('source_keys').array().notNull().default(sql`'{}'::text[]`),
    status: tagStatus('status').notNull().default('active'),
    sortOrder: integer('sort_order').notNull().default(0),
    /** Tag fusionné : son ancienne page redirige vers ce tag. */
    mergedIntoId: uuid('merged_into_id').references((): AnyPgColumn => tags.id, { onDelete: 'set null' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('tags_slug_uq').on(t.slug),
    uniqueIndex('tags_facet_norm_uq').on(t.facet, t.norm),
    index('tags_facet_status_idx').on(t.facet, t.status, t.sortOrder),
    index('tags_synonyms_idx').using('gin', t.synonyms),
    index('tags_source_keys_idx').using('gin', t.sourceKeys),
    check('tags_label_not_empty', sql`length(trim(${t.labelFr})) > 0`),
    check('tags_not_merged_into_self', sql`${t.mergedIntoId} is null or ${t.mergedIntoId} <> ${t.id}`),
  ],
);

/**
 * Liaison tag ↔ contenu en « arc exclusif » : une colonne de clé étrangère par type de contenu, exactement une
 * renseignée (et conforme à `target`). PostgreSQL garantit l'intégrité (cascade à la suppression du contenu ou du tag).
 */
export const tagLinks = pgTable(
  'tag_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    target: tagTarget('target').notNull(),
    listingId: uuid('listing_id').references(() => listings.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id').references(() => candidateProfiles.userId, { onDelete: 'cascade' }),
    courseId: uuid('course_id').references(() => academyCourses.id, { onDelete: 'cascade' }),
    pageId: uuid('page_id').references(() => cmsPages.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').references(() => supplyProducts.id, { onDelete: 'cascade' }),
    inspirationId: uuid('inspiration_id').references(() => inspirations.id, { onDelete: 'cascade' }),
    origin: tagLinkOrigin('origin').notNull().default('manual'),
    createdAt: createdAt(),
  },
  (t) => [
    check('tag_links_one_target', sql`num_nonnulls(${t.listingId}, ${t.candidateId}, ${t.courseId}, ${t.pageId}, ${t.productId}, ${t.inspirationId}) = 1`),
    check(
      'tag_links_target_matches',
      sql`(${t.target} = 'listing' and ${t.listingId} is not null) or (${t.target} = 'candidate' and ${t.candidateId} is not null) or (${t.target} = 'course' and ${t.courseId} is not null) or (${t.target} = 'page' and ${t.pageId} is not null) or (${t.target} = 'product' and ${t.productId} is not null) or (${t.target} = 'inspiration' and ${t.inspirationId} is not null)`,
    ),
    uniqueIndex('tag_links_listing_uq').on(t.listingId, t.tagId).where(sql`${t.listingId} is not null`),
    uniqueIndex('tag_links_candidate_uq').on(t.candidateId, t.tagId).where(sql`${t.candidateId} is not null`),
    uniqueIndex('tag_links_course_uq').on(t.courseId, t.tagId).where(sql`${t.courseId} is not null`),
    uniqueIndex('tag_links_page_uq').on(t.pageId, t.tagId).where(sql`${t.pageId} is not null`),
    uniqueIndex('tag_links_product_uq').on(t.productId, t.tagId).where(sql`${t.productId} is not null`),
    uniqueIndex('tag_links_inspiration_uq').on(t.inspirationId, t.tagId).where(sql`${t.inspirationId} is not null`),
    index('tag_links_tag_target_idx').on(t.tagId, t.target),
  ],
);

/** Couleurs des étiquettes CRM : palette fixe (lisible sur fond clair, comme Pipedrive). */
export const crmLabelColor = pgEnum('crm_label_color', ['blue', 'green', 'orange', 'red', 'purple', 'gray']);

/** Étiquettes internes du CRM (équipe seulement, jamais exposées au public). */
export const crmLabels = pgTable(
  'crm_labels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    color: crmLabelColor('color').notNull().default('blue'),
    archived: boolean('archived').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('crm_labels_name_uq').on(sql`lower(${t.name})`)],
);

export const crmLabelLinks = pgTable(
  'crm_label_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    labelId: uuid('label_id')
      .notNull()
      .references(() => crmLabels.id, { onDelete: 'cascade' }),
    leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'cascade' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    check('crm_label_links_one_target', sql`num_nonnulls(${t.leadId}, ${t.organizationId}) = 1`),
    uniqueIndex('crm_label_links_lead_uq').on(t.leadId, t.labelId).where(sql`${t.leadId} is not null`),
    uniqueIndex('crm_label_links_org_uq').on(t.organizationId, t.labelId).where(sql`${t.organizationId} is not null`),
    index('crm_label_links_label_idx').on(t.labelId),
  ],
);
