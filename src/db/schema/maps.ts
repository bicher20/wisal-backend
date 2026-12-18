import { integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Compteurs mensuels d'usage Google Maps Platform (un par SKU) : source de vérité durable
 * pour la bascule automatique vers la carte et la recherche d'adresses hébergées.
 * Mois au format AAAA-MM (UTC) ; un nouveau mois = compteurs remis à zéro de fait.
 */
export const geoUsage = pgTable(
  'geo_usage',
  {
    month: text('month').notNull(),
    sku: text('sku').notNull(),
    count: integer('count').notNull().default(0),
    /** Date de l'alerte envoyée à l'équipe quand le seuil a été franchi ce mois-ci (une seule par mois et par SKU). */
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.month, t.sku] })],
);
