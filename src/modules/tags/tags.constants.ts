/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.facettes_tags
export const TAG_FACETS = {
  specialty: 'Spécialité clinique',
  skill: 'Compétence',
  theme: 'Thème',
  clinical_use: 'Usage clinique',
  space: 'Espace du cabinet',
} as const;
