/**
 * Cache mémoire de la taxonomie (codes actifs, libellés ordonnés) : validation synchrone des formulaires (Zod)
 * et routes `/meta` des rubriques. Rechargé au démarrage, toutes les 30 s et après chaque modification dans l'admin.
 * Tant qu'un schéma n'est pas chargé, la liste fixe historique de la rubrique sert de repli.
 */
import { z } from 'zod';

export type CachedTerm = { code: string; label: string; parentCode: string | null; status: 'active' | 'archived' };
const state = new Map<string, CachedTerm[]>();

export function setScheme(scheme: string, terms: CachedTerm[]) {
  state.set(scheme, terms);
}
export function dropScheme(scheme: string) {
  state.delete(scheme);
}
export function clearCache() {
  state.clear();
}
export function cachedTerms(scheme: string): CachedTerm[] | undefined {
  return state.get(scheme);
}

/** Libellés actifs ordonnés `{ code: libellé }` (même format que les anciennes constantes). */
export function termLabels<T extends Record<string, string>>(scheme: string, fallback: T): Record<string, string> {
  const terms = state.get(scheme);
  if (!terms) return fallback;
  return Object.fromEntries(terms.filter((t) => t.status === 'active').map((t) => [t.code, t.label]));
}

/** Libellé d'un code, archivé compris (affichage des contenus existants). */
export function termLabel(scheme: string, code: string, fallback: Record<string, string> = {}): string {
  return state.get(scheme)?.find((t) => t.code === code)?.label ?? fallback[code] ?? code;
}

export function isActiveCode(scheme: string, code: string, fallback: Record<string, unknown>): boolean {
  const terms = state.get(scheme);
  if (!terms) return Object.hasOwn(fallback, code);
  return terms.some((t) => t.code === code && t.status === 'active');
}

/** Champ Zod : code actif d'un schéma de la taxonomie. */
export function termCode(scheme: string, fallback: Record<string, unknown>, message = 'Valeur inconnue : choisissez dans la liste.') {
  return z
    .string()
    .trim()
    .max(60)
    .refine((v) => isActiveCode(scheme, v, fallback), message);
}
