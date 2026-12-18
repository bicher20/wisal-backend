/**
 * Libellés et listes du site modifiables par l'équipe Wisal (« rien en dur », décision du 18/12/2026).
 * La liste des clés, leur valeur par défaut et leurs contraintes sont déclarées dans le code
 * (src/modules/content/content.registry.ts) ; la base ne garde que les textes modifiés et leur historique.
 */
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Valeur modifiée d'un libellé ({ fr, ar }) ou d'une liste ({ items }) ; absente = valeur par défaut du code. */
export const contentEntries = pgTable('content_entries', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  version: integer('version').notNull().default(1),
  updatedById: uuid('updated_by_id'),
  updatedAt: updatedAt(),
});

/** Historique de chaque libellé : toutes les valeurs successives (null = retour à la valeur par défaut). */
export const contentEntryVersions = pgTable(
  'content_entry_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    version: integer('version').notNull(),
    value: jsonb('value'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('content_versions_key_version_uq').on(t.key, t.version), index('content_versions_key_idx').on(t.key)],
);
