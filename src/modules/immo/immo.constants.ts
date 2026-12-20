/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.unite_prix_immo
export const PRICE_UNITS = { month: 'par mois', total: 'prix total', half_day: 'par demi-journée' } as const;
