/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.type_financement
export const FINANCE_TYPES = { credit: 'Crédit bancaire', leasing: 'Leasing (crédit-bail)' } as const;

// @dictionnaire option.situation_financement
export const SITUATIONS = { installed: 'Déjà installé', installing: 'En cours d’installation', student: 'Étudiant / jeune diplômé' } as const;
