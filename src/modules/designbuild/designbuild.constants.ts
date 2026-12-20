/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.delai_projet
export const TIMELINES = {
  asap: 'Dès que possible',
  within_3_months: 'Dans les 3 mois',
  within_6_months: 'Dans les 6 mois',
  later: 'Plus tard / je me renseigne',
} as const;

// @dictionnaire option.local_projet
export const PREMISES_STATUS = {
  found_on_wisal: 'Local trouvé sur Wisal',
  found_elsewhere: 'Local trouvé ailleurs',
  searching: 'Je cherche encore un local',
  existing_cabinet: 'Cabinet existant à réaménager',
} as const;

// @dictionnaire option.unite_prix_pro
export const PRICE_UNITS = { per_m2: 'MAD / m²', per_project: 'MAD par projet', per_day: 'MAD par jour' } as const;
