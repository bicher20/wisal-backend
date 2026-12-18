import { sql } from 'drizzle-orm';
import { check, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Compteurs d'envois Resend (offre gratuite : 100/jour, 3 000/mois ; décision #48).
 * kind = day (période AAAA-MM-JJ, UTC) ou month (AAAA-MM, UTC) ; une nouvelle période = compteur à zéro de fait.
 */
export const emailUsage = pgTable(
  'email_usage',
  {
    kind: text('kind').notNull(),
    period: text('period').notNull(),
    count: integer('count').notNull().default(0),
    /** Alerte de l'équipe envoyée pour cette période (une seule fois). */
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.period] }), check('email_usage_kind_chk', sql`${t.kind} in ('day', 'month')`)],
);

/**
 * Liste de suppression : adresses auxquelles on n'écrit plus.
 * - bounce (rejet définitif) : plus aucun e-mail ;
 * - complaint (signalé comme spam) et manual (ajout par l'équipe) : seuls les e-mails critiques (codes, commandes, reçus) partent encore ;
 * - unsubscribe (désinscription en un clic) : plus d'e-mails non transactionnels (priorité faible).
 */
export const emailSuppressions = pgTable(
  'email_suppressions',
  {
    email: text('email').primaryKey(),
    reason: text('reason').notNull(),
    detail: text('detail'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('email_suppressions_reason_chk', sql`${t.reason} in ('bounce', 'complaint', 'unsubscribe', 'manual')`)],
);
