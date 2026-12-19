import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, pgView, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { cmsPages } from '../schema.js';
import { taxonomyTerms } from './taxonomy.js';

// ---------------------------------------------------------------- Wisal Media (articles et guides)
// Le contenu (titre, blocs, SEO, publication programmée, versions) vit dans cms_pages (types « article » et « guide ») ;
// ces tables ajoutent ce qui est propre à un média : rubriques éditoriales, mots-clés, sources, mise en avant.

/**
 * Rubrique éditoriale (Actualités, Installation, Gestion du cabinet…) : terme de la taxonomie (schéma `media.category`, #50),
 * vue en lecture seule (termes actifs), mêmes identifiants et adresses (/media/categorie/<slug>).
 */
export const mediaCategories = pgView('media_categories', {
  id: uuid('id').notNull(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  sortOrder: integer('sort_order').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}).existing();

/** Métadonnées éditoriales d'un article ou d'un guide du CMS (une ligne par page). */
export const mediaArticleMeta = pgTable(
  'media_article_meta',
  {
    pageId: uuid('page_id')
      .primaryKey()
      .references(() => cmsPages.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').references(() => taxonomyTerms.id, { onDelete: 'set null' }),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Sources citées : [{ label, url }] — affichées en bas d'article (crédibilité, moteurs génératifs). */
    sources: jsonb('sources').notNull().default([]),
    featured: boolean('featured').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('media_meta_category_idx').on(t.categoryId), index('media_meta_tags_idx').using('gin', t.tags)],
);
