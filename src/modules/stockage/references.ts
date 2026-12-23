import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';

/** Journaux (trace d'événements passés) : une mention dans un journal ne garde pas un fichier en vie. */
const JOURNAL_TABLES = ['automation_sends', 'staff_notifications', 'email_deliveries', 'audit_logs', 'outbox', 'payment_events'];

/**
 * Identifiants (UUID) cités n'importe où dans la base, parmi ceux donnés, avec les tables qui les citent : un fichier dont
 * un UUID est cité est gardé, même par une table que le code appelant ne connaît pas.
 * `exclude` : tables supplémentaires à ignorer (ex. la table des documents elle-même pour savoir si un document est utilisé).
 */
export async function referencesUuids(db: DbOrTx, candidates: string[], exclude: string[] = []): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  if (candidates.length === 0) return found;
  const cols = await db.execute<{ table_name: string; column_name: string }>(sql`
    select c.table_name, c.column_name from information_schema.columns c
    join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema and t.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.data_type in ('text', 'character varying', 'jsonb', 'json', 'uuid', 'ARRAY')
      and c.table_name not in (${sql.join([...JOURNAL_TABLES, ...exclude].map((t) => sql`${t}`), sql`, `)})`);
  for (const c of cols.rows) {
    const res = await db.execute<{ u: string }>(
      sql`select distinct m[1] as u from ${sql.identifier(c.table_name)} t, lateral regexp_matches(t.${sql.identifier(c.column_name)}::text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'g') m where m[1] = any(string_to_array(${candidates.join(',')}, ','))`,
    );
    for (const r of res.rows) found.set(r.u, (found.get(r.u) ?? new Set()).add(c.table_name));
  }
  return found;
}

export async function referencedUuids(db: DbOrTx, candidates: string[], exclude: string[] = []): Promise<Set<string>> {
  return new Set((await referencesUuids(db, candidates, exclude)).keys());
}
