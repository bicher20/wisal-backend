/**
 * Dictionnaire de la recherche (lot L8, 22/12/2026) : champ de recherche avec suggestions, filtres actifs,
 * tri par pertinence et états vides d'une recherche libre (Immobilier et Cession). Mêmes textes par défaut que le site.
 */
import { text, type ContentDef } from './content.defs.js';

const S = 'search' as const;
const E = 'empty' as const;

export const RECHERCHE_DEFS: ContentDef[] = [
  text('recherche.champ', S, 'Recherche libre : libellé du champ', 'Rechercher', { max: 40 }),
  text('recherche.bouton', S, 'Recherche libre : bouton de recherche', 'Rechercher', { max: 30 }),
  text('recherche.effacer', S, 'Recherche libre : bouton pour vider le champ (lecteurs d’écran)', 'Effacer la recherche', { max: 60 }),
  text('recherche.immo.exemple', S, 'Recherche Immobilier : exemple dans le champ', 'Quartier, type de local, mot-clé…', { max: 80, path: '/immo' }),
  text('recherche.transfer.exemple', S, 'Recherche Cession : exemple dans le champ', 'Ville, activité, mot-clé…', { max: 80, path: '/transfer' }),
  text('recherche.suggestions', S, 'Suggestions de recherche : nom de la liste (lecteurs d’écran)', 'Suggestions', { max: 40 }),
  text('recherche.groupe_annonces', S, 'Suggestions de recherche : groupe des annonces', 'Annonces', { max: 40 }),
  text('recherche.groupe_villes', S, 'Suggestions de recherche : groupe des villes', 'Villes', { max: 40 }),
  text('recherche.ville_compte_n', S, 'Suggestions de recherche : nombre d’annonces d’une ville (pluriel)', '{n} annonces', { max: 40, vars: ['n'] }),
  text('recherche.ville_compte_1', S, 'Suggestions de recherche : nombre d’annonces d’une ville (singulier)', '{n} annonce', { max: 40, vars: ['n'] }),
  text('filtres_actifs.titre', S, 'Filtres actifs : nom du groupe de pastilles (lecteurs d’écran)', 'Filtres actifs', { max: 40 }),
  text('filtres_actifs.retirer', S, 'Filtres actifs : action d’une pastille (lecteurs d’écran)', 'Retirer le filtre {filtre}', { max: 80, vars: ['filtre'] }),
  text('filtres_actifs.tout_reinitialiser', S, 'Filtres actifs : bouton qui retire tous les filtres', 'Tout réinitialiser', { max: 40 }),
  text('filtres_actifs.recherche', S, 'Filtres actifs : pastille de la recherche libre', '« {q} »', { max: 40, vars: ['q'] }),
  text('filtres_actifs.budget_max', S, 'Filtres actifs : budget maximal hors liste', 'Jusqu’à {montant} MAD', { max: 60, vars: ['montant'] }),
  text('filtres_actifs.surface_min', S, 'Filtres actifs : surface minimale', '{surface} m² et plus', { max: 60, vars: ['surface'], path: '/immo' }),
  text('filtre.immo.pertinence', 'forms', 'Filtres Immobilier : « Pertinence » (tri par défaut d’une recherche libre)', 'Pertinence', { max: 120, path: '/immo' }),
  text('filtre.cession.pertinence', 'forms', 'Filtres Cession : « Pertinence » (tri par défaut d’une recherche libre)', 'Pertinence', { max: 120, path: '/transfer' }),
  text(
    'vide.recherche.texte',
    E,
    'Recherche libre sans résultat : texte',
    'Aucune annonce ne correspond à « {q} » avec ces critères. Vérifiez l’orthographe, essayez un mot plus général ou retirez un filtre.',
    { max: 300, multiline: true, vars: ['q'] },
  ),
  text('vide.recherche.sans_texte', E, 'Recherche libre sans résultat : lien qui garde les filtres sans le texte', 'Rechercher sans « {q} »', { max: 60, vars: ['q'] }),
];
