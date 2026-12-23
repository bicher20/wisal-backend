import { z } from 'zod';

type Effacable<S extends z.ZodRawShape> = { [K in keyof S]: S[K] extends z.ZodOptional<infer T extends z.ZodType> ? z.ZodOptional<z.ZodNullable<T>> : S[K] };

/**
 * Schéma de modification : un champ facultatif accepte aussi `null`, qui veut dire « efface cette valeur » ; un champ absent
 * reste inchangé (S-3, A01-16). Les champs obligatoires et ceux qui ont une valeur par défaut ne changent pas.
 */
export function effacable<S extends z.ZodRawShape>(shape: S): Effacable<S> {
  return Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, v instanceof z.ZodOptional ? z.nullable(v.unwrap()).optional() : v])) as Effacable<S>;
}

/** Détails d'une annonce après modification : une valeur `null` retire la clé. */
export function fusionnerDetails(avant: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries({ ...(avant as object), ...patch }).filter(([, v]) => v !== null));
}
