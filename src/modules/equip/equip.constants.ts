/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.etat_equipement
export const CONDITIONS = { new: 'Neuf', demo: 'Démonstration', refurbished: 'Reconditionné', used: 'Occasion' } as const;

// @dictionnaire option.mode_prix_equipement
export const PRICE_MODES = { shown: 'Prix affiché', from: 'À partir de', quote: 'Sur devis' } as const;

// @dictionnaire option.services_equipement
export const SERVICES = { installation: 'Installation', training: 'Formation', maintenance: 'Maintenance', extended_warranty: 'Extension de garantie', financing: 'Financement' } as const;
