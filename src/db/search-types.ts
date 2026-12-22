import { sql, type SQL } from 'drizzle-orm';
import { customType } from 'drizzle-orm/pg-core';

/**
 * Recherche PostgreSQL (lot L8, décision du 22/12/2026) : colonnes générées par la base et indexées (GIN).
 * Elles servent uniquement dans les conditions et le tri des recherches : jamais lues par l'application.
 * `fromDriver` renvoie `undefined` pour qu'elles n'apparaissent pas dans les réponses JSON qui renvoient
 * une ligne entière (contrat des API inchangé).
 */
export const searchVector = customType<{ data: undefined; driverData: string }>({
  dataType() {
    return 'tsvector';
  },
  fromDriver() {
    return undefined;
  },
});

/** Texte normalisé (minuscules, sans accents) indexé par trigrammes (`gin_trgm_ops`). */
export const searchText = customType<{ data: undefined; driverData: string }>({
  dataType() {
    return 'text';
  },
  fromDriver() {
    return undefined;
  },
});

/**
 * Normalisation commune, identique à celle des colonnes générées : `wisal_unaccent(lower(...))`.
 * `wisal_unaccent` est l'enveloppe IMMUTABLE de `unaccent` créée par la migration 0054 (seule une fonction
 * IMMUTABLE est permise dans une colonne générée ou un index).
 */
export const norm = (value: SQL | string): SQL => sql`wisal_unaccent(lower(${value}))`;
