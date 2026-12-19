/**
 * Correspondance CV ↔ offres (#52, 19/12/2026) : textes des blocs « Profils correspondants » (fiche offre du recruteur)
 * et « Offres pour vous » (espace Emploi du candidat), groupe « Espace personnel ». Repli du site :
 * wisal-front/src/components/career/espace/matching.tsx (mêmes textes).
 */
import { text, type ContentDef } from './content.defs.js';

const E = 'espace' as const;
const OFFRE = '/espace/career/offres';
const HUB = '/espace/career';

export const MATCHING_DEFS: ContentDef[] = [
  text('espace.correspondance.titre_profils', E, 'Fiche offre : titre du bloc des profils correspondants', 'Profils correspondants', { max: 80, path: OFFRE }),
  text('espace.correspondance.intro_profils', E, 'Fiche offre : explication des profils correspondants', 'Candidats de la CVthèque dont le profil correspond à cette offre : tags en commun, ville, expérience, métier. Anonymes jusqu’au déblocage.', { max: 300, path: OFFRE }),
  text('espace.correspondance.aucun_profil', E, 'Fiche offre : aucun profil correspondant', 'Aucun profil de la CVthèque ne correspond encore à cette offre. Ajoutez des tags (compétences, spécialités) à l’offre pour élargir la recherche.', { max: 300, path: OFFRE }),
  text('espace.correspondance.tags_un', E, 'Correspondance : un tag en commun', '1 tag en commun sur {total}', { max: 80, vars: ['total'], path: OFFRE }),
  text('espace.correspondance.tags_n', E, 'Correspondance : plusieurs tags en commun', '{n} tags en commun sur {total}', { max: 80, vars: ['n', 'total'], path: OFFRE }),
  text('espace.correspondance.meme_ville', E, 'Correspondance : même ville', 'Même ville', { max: 40, path: OFFRE }),
  text('espace.correspondance.experience', E, 'Correspondance : expérience demandée', 'Expérience demandée', { max: 40, path: OFFRE }),
  text('espace.correspondance.metier', E, 'Correspondance : même métier', 'Même métier', { max: 40, path: OFFRE }),
  text('espace.correspondance.voir', E, 'Profils correspondants : bouton (profil anonyme)', 'Voir et débloquer', { max: 40, path: OFFRE }),
  text('espace.correspondance.voir_debloque', E, 'Profils correspondants : bouton (profil débloqué)', 'Voir le profil', { max: 40, path: OFFRE }),
  text('espace.correspondance.titre_offres', E, 'Espace Emploi : titre du bloc « Offres pour vous »', 'Offres pour vous', { max: 80, path: HUB }),
  text('espace.correspondance.intro_offres', E, 'Espace Emploi : explication des offres proposées', 'Sélectionnées d’après votre profil : tags en commun, ville, expérience et métier.', { max: 300, path: HUB }),
  text('espace.correspondance.aucune_offre', E, 'Espace Emploi : aucune offre correspondante', 'Aucune offre ne correspond à votre profil pour le moment. Ajoutez vos compétences à votre profil pour en recevoir davantage.', { max: 300, path: HUB }),
  text('espace.correspondance.sans_profil', E, 'Espace Emploi : invitation à créer son profil', 'Créez votre profil candidat pour recevoir des offres qui vous correspondent.', { max: 300, path: HUB }),
  text('espace.correspondance.creer_profil', E, 'Espace Emploi : bouton « Créer mon profil »', 'Créer mon profil', { max: 40, path: HUB }),
];
