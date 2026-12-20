/**
 * Constantes de valeurs de la rubrique, SANS AUCUN IMPORT : elles sont lues par le dictionnaire (content.registry*)
 * au chargement. Les garder ici évite l'import circulaire schémas ↔ content.service (voir tests/import-order.test.ts).
 */

// @dictionnaire option.format_formation
export const FORMATS = { in_person: 'Présentiel', live_online: 'En ligne (direct)', elearning: 'E-learning (à votre rythme)' } as const;

// @dictionnaire option.public_formation
export const AUDIENCES = { dentist: 'Chirurgiens-dentistes', assistant: 'Assistant(e)s dentaires', prosthetist: 'Prothésistes', student: 'Étudiants' } as const;

// @dictionnaire option.niveau_formation
export const LEVELS = { all: 'Tous niveaux', beginner: 'Débutant', intermediate: 'Intermédiaire', advanced: 'Avancé' } as const;

// @dictionnaire option.langue_formation
export const LANGUAGES = { fr: 'Français', ar: 'Arabe', en: 'Anglais' } as const;
