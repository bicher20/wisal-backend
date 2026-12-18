/**
 * Corbeille commune de l'admin (agent ADMIN-CRUD, 18/12/2026) : un contenu supprimé par l'équipe est d'abord
 * retiré du site (statut « archivé ») et placé ici 30 jours, restaurable dans son état d'origine ;
 * passé ce délai (ou sur demande d'un super admin) il est supprimé définitivement, avec ses dépendances.
 */
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from '../schema.js';

export const contentTrash = pgTable(
  'content_trash',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Type de contenu : listing (Immobilier, Cession, Emploi), academy_course, cms_page. */
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    /** Rubrique ou type (immo, transfer, career, academy, article…) : filtre de la corbeille. */
    rubric: text('rubric').notNull(),
    title: text('title').notNull(),
    /** Statut avant suppression : rétabli à la restauration. */
    previousStatus: text('previous_status').notNull(),
    reason: text('reason'),
    /** Copie de contrôle (sans fichiers) au moment de la suppression. */
    snapshot: jsonb('snapshot'),
    deletedById: uuid('deleted_by_id').references(() => users.id, { onDelete: 'set null' }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
    purgeAfter: timestamp('purge_after', { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex('content_trash_target_uq').on(t.targetType, t.targetId), index('content_trash_purge_idx').on(t.purgeAfter)],
);

export type ContentTrash = typeof contentTrash.$inferSelect;
