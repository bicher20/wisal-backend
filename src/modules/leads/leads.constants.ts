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

/**
 * Où en est une demande : LA table du site, des notifications, de l'API et du CRM (décision du 27/12/2026). Ordre du parcours. Le libellé dit ce qui
 * est fait, la description ce que l'étape veut dire tant qu'elle n'a pas eu lieu.
 */
// @dictionnaire statut.demande
export const LEAD_STEPS = {
  received: ['Reçue', 'Votre demande est enregistrée. Seule l’équipe Wisal la lit.'],
  in_progress: ['Prise en charge par Wisal', 'Un conseiller lit votre demande et prend contact avec vous.'],
  consent_requested: ['Accord demandé', 'Wisal vous dit à qui vos coordonnées seraient transmises. Vous acceptez ou non, nom par nom.'],
  transferred: ['Transmise avec accord', 'Seuls ceux que vous avez acceptés reçoivent vos coordonnées.'],
  answered: ['Réponse reçue', 'Les devis reçus s’affichent ici. Pour une offre suivie par l’équipe, votre conseiller vous en donne le détail.'],
  closed: ['Clôturée', 'La demande est terminée.'],
  cancelled: ['Annulée', 'La demande est arrêtée : plus rien n’est transmis.'],
} as const satisfies Record<string, readonly [string, string]>;
export type LeadStep = keyof typeof LEAD_STEPS;
export const LEAD_STEP_LABELS = Object.fromEntries(Object.entries(LEAD_STEPS).map(([k, [label]]) => [k, label])) as Record<LeadStep, string>;

/** Commande et inscription : confirmées par leur propre parcours, personne n'a promis de rappeler. */
export const NO_CALLBACK_TYPES: readonly string[] = ['commande_supply', 'inscription_formation'];
