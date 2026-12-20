/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.experience
export const EXPERIENCE_LEVELS = {
  student: 'Étudiant(e) / stage',
  junior: 'Débutant(e) (0 à 2 ans)',
  experienced: 'Confirmé(e) (3 à 7 ans)',
  senior: 'Expert(e) (8 ans et plus)',
} as const;

// @dictionnaire option.horaires
export const SCHEDULES = { full_time: 'Temps plein', part_time: 'Temps partiel' } as const;

// @dictionnaire option.periode_salaire
export const SALARY_PERIODS = { month: 'par mois', day: 'par jour', percent: '% des honoraires (rétrocession)' } as const;

// @dictionnaire option.specialites
export const SPECIALTIES = {
  general: 'Omnipratique',
  orthodontics: 'Orthodontie',
  implantology: 'Implantologie',
  endodontics: 'Endodontie',
  periodontics: 'Parodontologie',
  pediatric: 'Pédodontie',
  prosthodontics: 'Prothèse',
  aesthetics: 'Esthétique',
  surgery: 'Chirurgie orale',
} as const;

// @dictionnaire option.langues
export const LANGUAGES = { fr: 'Français', ar: 'Arabe', amz: 'Amazigh', en: 'Anglais', es: 'Espagnol' } as const;

// @dictionnaire option.avantages
export const BENEFITS = {
  health_insurance: 'Mutuelle / assurance maladie',
  transport: 'Prime de transport',
  bonus: 'Primes / intéressement',
  training: 'Formation continue prise en charge',
  equipment: 'Plateau technique récent',
  flexible_hours: 'Horaires aménageables',
} as const;

// @dictionnaire statut.candidature
export const APPLICATION_STATUSES = {
  submitted: 'Envoyée',
  viewed: 'Vue par le recruteur',
  shortlisted: 'Présélectionnée',
  interview: 'Entretien',
  offer: 'Proposition',
  hired: 'Recrutée',
  rejected: 'Non retenue',
  withdrawn: 'Retirée',
} as const;
