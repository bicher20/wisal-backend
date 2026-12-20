/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.type_demande
export const LEAD_TYPE_LABELS: Record<string, string> = {
  contact_annonce: 'Contact d’une annonce',
  demande_dossier: 'Accès au dossier de cession',
  financement_reprise: 'Financement d’une reprise',
  demande_financement: 'Demande de financement',
  demande_credits: 'Achat de crédits',
  demande_devis: 'Demande de devis',
  demande_demo: 'Demande de démonstration',
  demande_rappel: 'Demande de rappel',
  cession_cabinet: 'Cession de cabinet',
  // Types créés par les parcours des rubriques (libellés du CRM, admin-05)
  commande_supply: 'Commande de fournitures',
  inscription_formation: 'Inscription à une formation',
  brief_conception: 'Projet d’aménagement',
  devis_travaux: 'Demande de devis travaux',
  recrutement_accompagne: 'Recrutement accompagné',
};
