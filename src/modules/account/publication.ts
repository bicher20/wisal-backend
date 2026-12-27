/**
 * Qui peut publier quoi : une seule source pour les routes de publication (refus 403) et pour l'espace du site
 * (GET /api/account/usages : choix du type d'annonce, menu). L'équipe Wisal publie pour tous.
 * La cession n'y figure pas : « Céder mon cabinet » est une demande ouverte à tous, même sans compte.
 */
export const IMMO_PUBLISHERS: ReadonlySet<string> = new Set(['practitioner', 'agency', 'owner']);
/** Annonce de cession (praticien) ou de recherche (repreneur) gérée depuis l'espace. */
export const TRANSFER_PUBLISHERS: ReadonlySet<string> = new Set(['practitioner', 'buyer']);
export const RESALE_PUBLISHERS: ReadonlySet<string> = new Set(['practitioner']);
/** Comptes qui publient des offres et consultent la CVthèque (structures qui recrutent). */
export const RECRUITER_TYPES: ReadonlySet<string> = new Set(['practitioner', 'lab', 'supplier', 'training_org']);
