import type { DbOrTx } from '../../db/client.js';
import { audit } from '../audit/audit.service.js';

/** Champs techniques jamais rapportés dans les différences (bruit). */
const IGNORED = new Set(['updatedAt', 'createdAt', 'location', 'locationPublic', 'locationFlag', 'viewsCount', 'contactsCount', 'version']);

const norm = (v: unknown) => (v instanceof Date ? v.toISOString() : v === undefined ? null : v);

/** Différence avant/après limitée aux champs modifiés (valeurs JSON). */
export function diffValues(before: Record<string, unknown> | null, after: Record<string, unknown> | null) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of keys) {
    if (IGNORED.has(k)) continue;
    const x = norm(before?.[k]);
    const y = norm(after?.[k]);
    if (JSON.stringify(x) !== JSON.stringify(y)) {
      b[k] = x;
      a[k] = y;
    }
  }
  return { before: b, after: a, fields: Object.keys(a) };
}

/**
 * Journal d'audit d'une action de l'équipe avec l'état avant/après (champs modifiés seulement).
 * `meta.byStaff` distingue les actions de l'équipe de celles de l'annonceur dans l'historique.
 */
export async function auditChange(
  db: DbOrTx,
  e: { actorId: string | null; action: string; targetType: string; targetId: string; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; ip?: string | undefined; extra?: Record<string, unknown> },
) {
  const d = diffValues(e.before ?? null, e.after ?? null);
  await audit(db, {
    actorId: e.actorId,
    action: e.action,
    targetType: e.targetType,
    targetId: e.targetId,
    ip: e.ip,
    meta: { byStaff: true, ...(d.fields.length ? { before: d.before, after: d.after, fields: d.fields } : {}), ...(e.extra ?? {}) },
  });
}
