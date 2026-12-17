import { sql } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { geometryMultiPolygon } from '../geo-types.js';

/**
 * Quartiers : contours géographiques (MultiPolygon WGS 84) rattachés à une ville.
 * Les annonces y sont affectées automatiquement (déclencheur + recalcul par lot), voir docs/rubriques/postgis.md.
 */
export const neighborhoods = pgTable(
  'neighborhoods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Ville telle qu'écrite dans les annonces (ex. « Casablanca »). */
    city: text('city').notNull(),
    slug: text('slug').notNull(),
    nameFr: text('name_fr').notNull(),
    nameAr: text('name_ar'),
    geom: geometryMultiPolygon('geom').notNull(),
    /** Provenance du contour : osm, manuel… (attribution OpenStreetMap obligatoire si osm). */
    source: text('source').notNull().default('manuel'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex('neighborhoods_city_slug_uq').on(sql`lower(${t.city})`, t.slug),
    index('neighborhoods_geom_gist').using('gist', t.geom),
  ],
);

export type Neighborhood = typeof neighborhoods.$inferSelect;
