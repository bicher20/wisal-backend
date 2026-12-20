/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.tranche_ca
export const REVENUE_RANGES = {
  lt_500k: 'Moins de 500 000 MAD',
  '500k_1m': '500 000 à 1 M MAD',
  '1m_2m': '1 à 2 M MAD',
  '2m_4m': '2 à 4 M MAD',
  gt_4m: 'Plus de 4 M MAD',
} as const;
