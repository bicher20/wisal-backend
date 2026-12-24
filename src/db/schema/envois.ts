/** Clés d'envoi (en-tête Idempotency-Key) : première réponse d'une écriture, gardée 24 heures (src/shared/envoi-unique.ts). */
import { index, integer, json, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from '../schema.js';

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Méthode et modèle de l'adresse (ex. `POST /api/admin/credits/:id`). */
    route: text('route').notNull(),
    key: text('key').notNull(),
    /** Empreinte (HMAC) des paramètres et du corps validés : le contenu lui-même n'est pas gardé. */
    contentHash: text('content_hash').notNull(),
    status: integer('status').notNull(),
    /** Réponse rendue, dans l'ordre d'origine de ses champs (`json`, pas `jsonb`). Nulle : réponse sans corps. */
    response: json('response'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.route, t.key] }), index('idempotency_keys_created_idx').on(t.createdAt)],
);
