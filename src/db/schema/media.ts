import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { cmsPages } from '../schema.js';

// ---------------------------------------------------------------- Wisal Media (articles et guides)
// Le contenu (titre, blocs, SEO, publication programmée, versions) vit dans cms_pages (types « article » et « guide ») ;
// ces tables ajoutent ce qui est propre à un média : rubriques éditoriales, mots-clés, sources, mise en avant.

/** Rubrique éditoriale (Actualités, Installation, Gestion du cabinet…), réglable par la rédaction. */
export const mediaCategories = pgTable(
  'media_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('media_categories_slug_uq').on(t.slug)],
);

/** Métadonnées éditoriales d'un article ou d'un guide du CMS (une ligne par page). */
export const mediaArticleMeta = pgTable(
  'media_article_meta',
  {
    pageId: uuid('page_id')
      .primaryKey()
      .references(() => cmsPages.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').references(() => mediaCategories.id, { onDelete: 'set null' }),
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
