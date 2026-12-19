/**
 * Dictionnaire, suite (« rien en dur », lot 2 du 19/12/2026) : villes, budgets des filtres, Campus, encadrés Emploi,
 * en-têtes et états vides des pages de recherche, fil d'Ariane, pagination, textes des PDF.
 * Les valeurs par défaut sont les textes affichés jusqu'ici (aucun changement visible tant que l'équipe ne modifie rien).
 */
import { fromRecord, list, text, withHints, type ContentDef, type ListItemDefault } from './content.defs.js';

/** Adresse de ville sans accents (« Béni Mellal » → « beni-mellal ») : même règle que le site (citySlug). */
export const citySlug = (city: string) =>
  city
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** Villes proposées partout (filtres, formulaires, pages ville, annuaire Lab) : une seule liste. */
export const CITIES_DEFAULT = ['Casablanca', 'Rabat', 'Marrakech', 'Tanger', 'Fès', 'Agadir', 'Meknès', 'Oujda', 'Kénitra', 'Tétouan', 'Salé', 'Témara', 'Mohammédia', 'El Jadida', 'Béni Mellal', 'Nador', 'Safi', 'Laâyoune'];
const CITY_ITEMS: ListItemDefault[] = CITIES_DEFAULT.map((c) => ({ value: citySlug(c), label: c }));

const DIGITS = { regex: '^[0-9]{1,9}$', message: 'Valeur : un montant en chiffres, sans espace (ex. 50000).' };
const money = (items: [string, string][]): ListItemDefault[] => items.map(([value, label]) => ({ value, label }));

const S = 'search' as const;
const E = 'empty' as const;
const D = 'documents' as const;
const P = 'pages' as const;
const N = 'navigation' as const;
const O = 'options' as const;

export const MORE_DEFS: ContentDef[] = [
  // ------------------------------------------------------------ Navigation commune
  text('commun.precedent', N, 'Pagination : lien vers la page précédente', 'Précédent', { max: 30 }),
  text('commun.suivant', N, 'Pagination : lien vers la page suivante', 'Suivant', { max: 30 }),
  text('commun.page', N, 'Pagination : position', 'Page {page} sur {pages}', { max: 60, vars: ['page', 'pages'] }),
  text('commun.lieu_ville', S, 'Titres des recherches : lieu quand une ville est choisie', 'à {ville}', { max: 40, vars: ['ville'], help: 'Complète les titres « … {lieu} » des pages de recherche.' }),
  text('commun.lieu_maroc', S, 'Titres des recherches : lieu sans ville choisie', 'au Maroc', { max: 40 }),
  text('commun.toutes_villes', S, 'Filtres : choix « toutes les villes » et lien d’élargissement', 'Toutes les villes', { max: 40 }),
  text('commun.effacer_filtres', E, 'Aucun résultat : lien pour effacer les filtres', 'Effacer les filtres', { max: 40 }),
  text('ariane.estimation', N, 'Fil d’Ariane : page Estimer un cabinet', 'Estimation', { max: 60, path: '/transfer/estimation' }),
  text('ariane.ceder', N, 'Fil d’Ariane : page Céder mon cabinet', 'Céder mon cabinet', { max: 60, path: '/transfer/ceder' }),
  text('ariane.comparer', N, 'Fil d’Ariane : comparateur d’équipement', 'Comparer', { max: 60, path: '/equip/comparer' }),
  text('ariane.occasion', N, 'Fil d’Ariane : équipement d’occasion', 'Occasion vérifiée', { max: 60, path: '/equip/occasion' }),
  text('ariane.demande', N, 'Fil d’Ariane : demande de financement', 'Demande', { max: 60, path: '/finance/demande' }),
  text('ariane.guides', N, 'Fil d’Ariane : guides des actualités', 'Guides', { max: 60, path: '/media/guides' }),

  // ------------------------------------------------------------ Listes d'options : villes, budgets
  list('villes', O, 'Villes proposées (filtres, formulaires, pages ville, annuaire des laboratoires)', 'free', CITY_ITEMS, {
    maxItems: 80,
    help: 'Une seule liste pour tout le site. Le code (ex. « beni-mellal ») sert d’adresse aux pages ville (/immo/ville/beni-mellal) : ne le changez pas. Renommer une ville ne renomme pas les annonces déjà publiées.',
  }),
  list('budget.immo', O, 'Immobilier : budgets du filtre « Budget max »', 'free', money([['10000', '10 000 MAD'], ['20000', '20 000 MAD'], ['30000', '30 000 MAD'], ['1000000', '1 000 000 MAD'], ['3000000', '3 000 000 MAD']]), { valuePattern: DIGITS, path: '/immo', maxItems: 12 }),
  list('budget.equip', O, 'Équipement : budgets du filtre « Budget max »', 'free', money([['10000', '10 000 MAD'], ['50000', '50 000 MAD'], ['100000', '100 000 MAD'], ['200000', '200 000 MAD']]), { valuePattern: DIGITS, path: '/equip', maxItems: 12 }),
  list('budget.fournitures', O, 'Fournitures : budgets du filtre « Prix max »', 'free', money([['100', '100 MAD'], ['250', '250 MAD'], ['500', '500 MAD'], ['1000', '1 000 MAD'], ['2500', '2 500 MAD']]), { valuePattern: DIGITS, path: '/supply', maxItems: 12 }),
  list('budget.formation', O, 'Formation : choix du filtre « Prix »', 'free', money([['gratuit', 'Gratuites'], ['1000', 'Jusqu’à 1 000 MAD'], ['3000', 'Jusqu’à 3 000 MAD'], ['6000', 'Jusqu’à 6 000 MAD']]), {
    valuePattern: { regex: '^(gratuit|[0-9]{1,9})$', message: 'Valeur : « gratuit » ou un montant en chiffres (ex. 3000).' },
    path: '/academy',
    maxItems: 12,
  }),
  list('budget.cession', O, 'Cession : choix du filtre « Prix affiché »', 'free', money([['500000', 'Jusqu’à 500 000 MAD'], ['1000000', 'Jusqu’à 1 M MAD'], ['2000000', 'Jusqu’à 2 M MAD'], ['4000000', 'Jusqu’à 4 M MAD']]), { valuePattern: DIGITS, path: '/transfer', maxItems: 12 }),
  list('option.fauteuils', O, 'Cession : choix du filtre « Fauteuils »', 'free', money([['1', '1 fauteuil et plus'], ['2', '2 fauteuils et plus'], ['3', '3 fauteuils et plus'], ['4', '4 fauteuils et plus']]), {
    valuePattern: { regex: '^[0-9]{1,2}$', message: 'Valeur : un nombre de fauteuils (ex. 2).' },
    path: '/transfer',
    maxItems: 10,
  }),

  // ------------------------------------------------------------ Campus
  text('campus.titre', P, 'Campus : titre principal', 'Votre premier pas dans le dentaire.', { max: 120, path: '/campus' }),
  text('campus.texte', P, 'Campus : texte d’introduction', 'Stages, premiers emplois, guides pratiques et événements pour les étudiants et jeunes diplômés en médecine dentaire, assistanat et prothèse.', { max: 400, multiline: true, path: '/campus' }),
  text('campus.bouton_stage', P, 'Campus : bouton principal', 'Trouver un stage', { max: 40, path: '/campus' }),
  text('campus.bouton_profil', P, 'Campus : bouton « profil étudiant »', 'Créer mon profil étudiant', { max: 40, path: '/campus' }),
  list(
    'campus.avantages',
    P,
    'Campus : encadrés à droite du titre (titre, texte)',
    'free',
    [
      { value: 'profil', label: 'Un profil, toutes les offres', description: 'Postulez en un clic à chaque stage ou poste avec votre CV.' },
      { value: 'visible', label: 'Visible par les bons recruteurs', description: 'Vous choisissez qui voit votre profil : candidatures seulement, ou la CVthèque des cabinets.' },
      { value: 'guides', label: 'Des guides pour s’installer', description: 'Choisir son local, financer son matériel, reprendre un cabinet.' },
    ],
    { withDescription: true, maxItems: 6, path: '/campus' },
  ),
  text('campus.stages_titre', P, 'Campus : titre de la section des stages', 'Stages', { max: 60, path: '/campus' }),
  text('campus.stages_voir_n', P, 'Campus : lien vers les stages (s’il y en a plus que ceux affichés)', 'Voir les {n} stages', { max: 60, vars: ['n'], path: '/campus' }),
  text('campus.stages_tous', P, 'Campus : lien vers les stages', 'Tous les stages', { max: 60, path: '/campus' }),
  text('campus.premiers_titre', P, 'Campus : titre de la section des premiers emplois', 'Premiers emplois', { max: 60, path: '/campus' }),
  text('campus.premiers_voir_n', P, 'Campus : lien vers les premiers emplois (s’il y en a plus que ceux affichés)', 'Voir les {n} premiers emplois', { max: 60, vars: ['n'], path: '/campus' }),
  text('campus.premiers_tous', P, 'Campus : lien vers les premiers emplois', 'Tous les premiers emplois', { max: 60, path: '/campus' }),
  text('campus.agenda_titre', P, 'Campus : titre de l’agenda', 'Agenda', { max: 60, path: '/campus' }),
  text('campus.guides_titre', P, 'Campus : titre des guides', 'Guides', { max: 60, path: '/campus' }),
  text('campus.alerte_stages', P, 'Campus : nom de l’alerte créée pour les stages', 'Stages dentaires', { max: 60, path: '/campus' }),
  text('campus.alerte_premiers', P, 'Campus : nom de l’alerte créée pour les premiers emplois', 'Premiers emplois dentaires', { max: 60, path: '/campus' }),
  text('vide.campus_stages.titre', E, 'Campus, aucun stage : titre', 'Pas de stage publié pour l’instant', { max: 120, path: '/campus' }),
  text('vide.campus_stages.texte', E, 'Campus, aucun stage : texte', 'Soyez prévenu(e) par email dès qu’un cabinet publie un stage, et créez votre profil étudiant : les cabinets peuvent vous trouver dans la CVthèque.', { max: 300, multiline: true, path: '/campus' }),
  text('vide.campus_premiers.titre', E, 'Campus, aucun premier emploi : titre', 'Aucune offre débutant pour l’instant', { max: 120, path: '/campus' }),
  text('vide.campus_premiers.texte', E, 'Campus, aucun premier emploi : texte', 'Créez une alerte pour recevoir les premiers postes dès leur publication.', { max: 300, multiline: true, path: '/campus' }),
  text('vide.lien_offres_emploi', E, 'Aucun résultat (Campus) : lien vers les offres d’emploi', 'Voir toutes les offres d’emploi', { max: 60, path: '/campus' }),
  text('vide.campus_agenda', E, 'Campus, aucun événement : texte', 'Les prochains salons et journées portes ouvertes seront annoncés ici.', { max: 200, path: '/campus' }),

  // ------------------------------------------------------------ Emploi (recherche, encadrés)
  text('career.recherche.titre', S, 'Emploi : titre de la recherche', '{quoi} {lieu}', { max: 120, vars: ['quoi', 'lieu'], path: '/career', help: '{quoi} = métier choisi ou « Emplois dentaires » ; {lieu} = « à Casablanca » ou « au Maroc ».' }),
  text('career.recherche.quoi', S, 'Emploi : titre sans métier choisi', 'Emplois dentaires', { max: 80, path: '/career' }),
  text('career.recherche.quoi_tag', S, 'Emploi : titre filtré par tag', 'Emplois dentaires · {tag}', { max: 80, vars: ['tag'], path: '/career' }),
  text('career.total_1', S, 'Emploi : nombre de résultats (un)', '{n} offre', { max: 40, vars: ['n'], path: '/career' }),
  text('career.total_n', S, 'Emploi : nombre de résultats (plusieurs ou zéro)', '{n} offres', { max: 40, vars: ['n'], path: '/career' }),
  text('career.filtre_tag', S, 'Emploi : mention du filtre par tag', 'Filtré par tag :', { max: 40, path: '/career' }),
  text('career.filtre_tag_lien', S, 'Emploi : lien vers la page du tag', 'Formations et articles sur ce sujet', { max: 80, path: '/career' }),
  text('vide.career.titre', E, 'Emploi, aucune offre : titre', 'Aucune offre ne correspond à ces critères pour l’instant', { max: 120, path: '/career' }),
  text('vide.career.texte', E, 'Emploi, aucune offre : texte', 'Créez une alerte : vous recevrez un email dès qu’une offre correspondante est publiée. Votre profil candidat permet aussi aux recruteurs de vous trouver.', { max: 300, multiline: true, path: '/career' }),
  text('career.recruteur_titre', S, 'Emploi : encadré recruteurs, titre', 'Vous recrutez ?', { max: 60, path: '/career' }),
  text('career.recruteur_texte', S, 'Emploi : encadré recruteurs, texte', 'Publiez votre offre gratuitement, recevez les candidatures avec CV et consultez la CVthèque.', { max: 300, multiline: true, path: '/career' }),
  text('career.recruteur_bouton', S, 'Emploi : encadré recruteurs, bouton', 'Publier une offre', { max: 40, path: '/career' }),
  text('career.candidat_titre', S, 'Emploi : encadré candidats, titre', 'Vous cherchez un poste ?', { max: 60, path: '/career' }),
  text('career.candidat_profil', S, 'Emploi : encadré candidats, 1er point', 'Profil visible seulement par les recruteurs choisis', { max: 120, path: '/career' }),
  text('career.candidat_suivi', S, 'Emploi : encadré candidats, 2e point', 'Suivi de chaque candidature, étape par étape', { max: 120, path: '/career' }),
  text('career.candidat_campus', S, 'Emploi : encadré candidats, 3e point', 'Étudiant ? Stages et premiers emplois sur {campus}', { max: 160, vars: ['campus'], path: '/career', help: '{campus} devient le lien vers le Campus.' }),
  text('career.candidat_campus_lien', S, 'Emploi : encadré candidats, texte du lien Campus', 'le Campus Wisal', { max: 60, path: '/career' }),
  text('career.candidat_bouton', S, 'Emploi : encadré candidats, bouton (et lien des recherches vides)', 'Créer mon profil candidat', { max: 40, path: '/career' }),

  // ------------------------------------------------------------ Immobilier
  text('immo.recherche.titre', S, 'Immobilier : titre de la recherche', 'Locaux pour cabinet dentaire {lieu}', { max: 120, vars: ['lieu'], path: '/immo' }),
  text('immo.total_1', S, 'Immobilier : nombre de résultats (un)', '{n} annonce', { max: 40, vars: ['n'], path: '/immo' }),
  text('immo.total_n', S, 'Immobilier : nombre de résultats (plusieurs ou zéro)', '{n} annonces', { max: 40, vars: ['n'], path: '/immo' }),
  text('immo.alerte', S, 'Immobilier : nom de l’alerte créée depuis une recherche', 'Locaux pour cabinet {lieu}', { max: 120, vars: ['lieu'], path: '/immo' }),
  text('vide.immo.titre', E, 'Immobilier, aucune annonce : titre', 'Aucun local ne correspond à ces critères pour l’instant', { max: 120, path: '/immo' }),
  text('vide.immo.texte', E, 'Immobilier, aucune annonce : texte', 'Créez une alerte avec ces critères : vous recevez les nouvelles annonces par email dès leur publication. Vous pouvez aussi élargir la zone ou le budget.', { max: 300, multiline: true, path: '/immo' }),
  text('vide.immo.lien', E, 'Immobilier, aucune annonce : lien vers une rubrique proche', 'Voir les cabinets à reprendre', { max: 60, path: '/immo' }),

  // ------------------------------------------------------------ Cession
  text('transfer.recherche.titre', S, 'Cession : titre de la recherche', 'Cabinets dentaires à reprendre {lieu}', { max: 120, vars: ['lieu'], path: '/transfer' }),
  text('transfer.total_1', S, 'Cession : nombre de résultats (un)', '{n} annonce confidentielle', { max: 60, vars: ['n'], path: '/transfer' }),
  text('transfer.total_n', S, 'Cession : nombre de résultats (plusieurs ou zéro)', '{n} annonces confidentielles', { max: 60, vars: ['n'], path: '/transfer' }),
  text('transfer.alerte', S, 'Cession : nom de l’alerte créée depuis une recherche', 'Cabinets à reprendre {lieu}', { max: 120, vars: ['lieu'], path: '/transfer' }),
  text('vide.transfer.titre', E, 'Cession, aucune annonce : titre', 'Aucun cabinet à reprendre ne correspond à ces critères pour l’instant', { max: 120, path: '/transfer' }),
  text('vide.transfer.texte', E, 'Cession, aucune annonce : texte', 'Les cessions sont rares et partent vite : créez une alerte pour être prévenu(e) le jour de la publication.', { max: 300, multiline: true, path: '/transfer' }),
  text('vide.transfer.lien', E, 'Cession, aucune annonce : lien vers une rubrique proche', 'Voir les locaux pour cabinet', { max: 60, path: '/transfer' }),
  text('transfer.etapes_titre', S, 'Cession : titre de l’encadré « Comment ça marche »', 'Comment ça marche', { max: 60, path: '/transfer' }),
  list(
    'transfer.etapes',
    S,
    'Cession : les 3 points de « Comment ça marche » (l’icône suit la position)',
    'labels',
    fromRecord({
      anonyme: 'Les annonces sont anonymes : ni nom de cabinet, ni adresse.',
      engagement: 'Vous présentez votre projet et acceptez l’engagement de confidentialité.',
      validation: 'L’équipe Wisal valide votre profil, puis le cédant ouvre son dossier complet.',
    }),
    { path: '/transfer' },
  ),
  text('transfer.estimer_titre', S, 'Cession : lien vers l’estimation, titre', 'Estimer un cabinet', { max: 60, path: '/transfer' }),
  text('transfer.estimer_texte', S, 'Cession : lien vers l’estimation, texte', 'Fourchette indicative en 1 minute', { max: 80, path: '/transfer' }),
  text('transfer.ceder_bouton', S, 'Cession : bouton « Céder mon cabinet »', 'Céder mon cabinet', { max: 40, path: '/transfer' }),

  // ------------------------------------------------------------ Formation
  text('academy.recherche.titre', S, 'Formation : titre de la recherche (sans ville)', 'Formations continues', { max: 120, path: '/academy' }),
  text('academy.recherche.titre_ville', S, 'Formation : titre de la recherche (ville choisie)', 'Formations continues {lieu}', { max: 120, vars: ['lieu'], path: '/academy' }),
  text('academy.total_1', S, 'Formation : nombre de résultats et mention (un)', '{n} formation pour chirurgiens-dentistes, assistant(e)s et prothésistes. Inscription gratuite sur Wisal, règlement auprès de l’organisateur.', { max: 300, vars: ['n'], multiline: true, path: '/academy' }),
  text('academy.total_n', S, 'Formation : nombre de résultats et mention (plusieurs ou zéro)', '{n} formations pour chirurgiens-dentistes, assistant(e)s et prothésistes. Inscription gratuite sur Wisal, règlement auprès de l’organisateur.', { max: 300, vars: ['n'], multiline: true, path: '/academy' }),
  text('vide.academy.titre', E, 'Formation, aucune formation : titre', 'Aucune formation ne correspond à ces critères.', { max: 120, path: '/academy' }),
  text('vide.academy.texte', E, 'Formation, aucune formation : texte', 'Élargissez la période ou le thème. Vous êtes un organisme de formation ? Publiez vos formations depuis votre espace.', { max: 300, multiline: true, path: '/academy' }),
  text('academy.organisateur_titre', S, 'Formation : encadré organisateurs, titre', 'Vous organisez des formations ?', { max: 80, path: '/academy' }),
  text('academy.organisateur_texte', S, 'Formation : encadré organisateurs, texte', 'Publiez vos sessions, gérez les inscriptions et la liste d’attente, exportez vos inscrits.', { max: 300, path: '/academy' }),
  text('academy.organisateur_bouton', S, 'Formation : encadré organisateurs, bouton', 'Publier une formation', { max: 40, path: '/academy' }),

  // ------------------------------------------------------------ Laboratoires
  text('lab.titre', S, 'Laboratoires : titre', 'Laboratoires de prothèse dentaire', { max: 120, path: '/lab' }),
  text('lab.texte', S, 'Laboratoires : texte d’introduction', 'Trouvez un laboratoire vérifié, envoyez votre bon de travail avec vos empreintes numériques et suivez chaque étape, de la réception à la livraison.', { max: 400, multiline: true, path: '/lab' }),
  text('lab.inscription', S, 'Laboratoires : lien d’inscription des laboratoires', 'Vous êtes un laboratoire ? Inscrivez-vous gratuitement', { max: 100, path: '/lab' }),
  list(
    'lab.etapes',
    S,
    'Laboratoires : les 3 étapes (titre, texte ; l’icône suit la position)',
    'labels',
    withHints({
      choisir: ['Choisissez un laboratoire', 'Filtrez par ville, type de travail et matériau.'],
      envoyer: ['Envoyez le bon de travail', 'Schéma dentaire, teinte, date souhaitée, fichiers STL ou photos.'],
      suivre: ['Suivez chaque étape', 'Reçu, en fabrication, essayage, expédié, livré, avec une messagerie dédiée.'],
    }),
    { withDescription: true, path: '/lab' },
  ),
  text('lab.total_1', S, 'Laboratoires : nombre de résultats (un)', '{n} laboratoire', { max: 40, vars: ['n'], path: '/lab' }),
  text('lab.total_n', S, 'Laboratoires : nombre de résultats (plusieurs ou zéro)', '{n} laboratoires', { max: 40, vars: ['n'], path: '/lab' }),
  text('vide.lab.titre', E, 'Laboratoires, aucun résultat : titre', 'Aucun laboratoire ne correspond à ces critères.', { max: 120, path: '/lab' }),
  text('vide.lab.texte', E, 'Laboratoires, aucun résultat : texte', 'Élargissez la ville ou le type de travail.', { max: 300, path: '/lab' }),

  // ------------------------------------------------------------ Actualités
  text('media.titre', S, 'Actualités : titre', 'Actualités', { max: 80, path: '/media' }),
  text('media.titre_guides', S, 'Actualités : titre quand on filtre les guides', 'Guides pratiques', { max: 80, path: '/media' }),
  text('media.titre_recherche', S, 'Actualités : titre d’une recherche', 'Résultats pour « {q} »', { max: 80, vars: ['q'], path: '/media' }),
  text('media.texte', S, 'Actualités : texte sous le titre', 'Actualités, guides et conseils pour les dentistes au Maroc.', { max: 200, path: '/media' }),
  text('media.total_1', S, 'Actualités : nombre de résultats (un)', '{n} contenu', { max: 40, vars: ['n'], path: '/media' }),
  text('media.total_n', S, 'Actualités : nombre de résultats (plusieurs ou zéro)', '{n} contenus', { max: 40, vars: ['n'], path: '/media' }),
  text('vide.media.recherche', E, 'Actualités, recherche sans résultat', 'Aucun contenu ne correspond à votre recherche.', { max: 120, path: '/media' }),
  text('vide.media.titre', E, 'Actualités, aucun article publié', 'Les premiers articles arrivent bientôt.', { max: 120, path: '/media' }),
  text('vide.media.lien', E, 'Actualités, recherche sans résultat : lien', 'Voir tous les articles', { max: 60, path: '/media' }),

  // ------------------------------------------------------------ Aménagement et Travaux (annuaire)
  text('designbuild.total_1', S, 'Aménagement et Travaux : nombre de professionnels (un)', '{n} professionnel', { max: 40, vars: ['n'], path: '/design' }),
  text('designbuild.total_n', S, 'Aménagement et Travaux : nombre de professionnels (plusieurs)', '{n} professionnels', { max: 40, vars: ['n'], path: '/design' }),
  text('designbuild.inspirations', S, 'Aménagement et Travaux : titre de la galerie d’inspirations', 'Inspirations', { max: 60, path: '/design' }),
  text('vide.designbuild.titre', E, 'Aménagement et Travaux, annuaire vide : titre', 'Aucun professionnel ne correspond encore à ces critères.', { max: 120, path: '/design' }),
  text('vide.designbuild.texte', E, 'Aménagement et Travaux, annuaire vide : texte', 'Envoyez quand même votre demande : l’équipe Wisal cherche pour vous parmi son réseau.', { max: 300, path: '/design' }),

  // ------------------------------------------------------------ Documents PDF (servis par l'API)
  ...pdfDefs(),
];

function pdfDefs(): ContentDef[] {
  const t = (key: string, label: string, def: string, vars?: string[], max = 120) => text(key, D, label, def, { max, public: false, ...(vars ? { vars } : {}) });
  return [
    t('pdf.recu.titre', 'Reçu de commande : titre', 'REÇU DE COMMANDE'),
    t('pdf.devis.titre', 'Devis : titre', 'DEVIS'),
    t('pdf.recu.document', 'Reçu : nom du document (propriétés du fichier)', 'Reçu {numero}', ['numero']),
    t('pdf.devis.document', 'Devis : nom du document (propriétés du fichier)', 'Devis {numero}', ['numero']),
    t('pdf.numero', 'Reçu et devis : numéro', 'N° {numero}', ['numero']),
    t('pdf.date', 'Reçu et devis : date', 'Date : {date}', ['date']),
    t('pdf.validite', 'Devis : date de validité', 'Valable jusqu’au {date}', ['date']),
    t('pdf.client', 'Reçu et devis : titre du bloc client', 'Client'),
    t('pdf.col.designation', 'Tableau : colonne désignation', 'Désignation', undefined, 30),
    t('pdf.col.tva', 'Tableau : colonne TVA', 'TVA', undefined, 12),
    t('pdf.col.qte', 'Tableau : colonne quantité', 'Qté', undefined, 12),
    t('pdf.col.pu', 'Tableau : colonne prix unitaire', 'P.U. TTC', undefined, 20),
    t('pdf.col.total', 'Tableau : colonne total', 'Total TTC', undefined, 20),
    t('pdf.ref', 'Tableau : référence du produit', 'Réf. {sku}', ['sku'], 40),
    t('pdf.sous_total', 'Totaux : sous-total', 'Sous-total TTC', undefined, 40),
    t('pdf.remise', 'Totaux : remise', 'Remise', undefined, 40),
    t('pdf.livraison', 'Totaux : livraison', 'Livraison', undefined, 40),
    t('pdf.livraison_offerte', 'Totaux : livraison offerte', 'Offerte', undefined, 30),
    t('pdf.total_ht', 'Totaux : total HT', 'Total HT', undefined, 40),
    t('pdf.tva', 'Totaux : TVA (un seul taux)', 'TVA {taux}', ['taux'], 40),
    t('pdf.tva_base', 'Totaux : TVA (plusieurs taux)', 'TVA {taux} (base {base})', ['taux', 'base'], 60),
    t('pdf.total_ttc', 'Totaux : total TTC (reçu)', 'Total TTC', undefined, 40),
    t('pdf.total_devis', 'Totaux : total (devis)', 'Total TTC estimé (hors livraison)', undefined, 60),
    t('pdf.paiement', 'Reçu : mode de paiement', 'Paiement : {mode}', ['mode'], 80),
    t('pdf.recu.pied', 'Reçu : mention en bas de page', 'Document généré par Wisal.ma. Conservez-le avec votre numéro de commande.', undefined, 200),
    t('pdf.devis.pied', 'Devis : mention en bas de page', 'Devis établi à partir des prix en vigueur ; les frais de livraison sont calculés à la commande selon la ville.', undefined, 200),
    t('pdf.bon.titre', 'Bon de travail (laboratoires) : titre', 'Bon de travail — Wisal', undefined, 80),
    t('pdf.bon.document', 'Bon de travail : nom du document', 'Bon de travail {reference}', ['reference'], 80),
    t('pdf.bon.sous_titre', 'Bon de travail : référence et date', 'Référence {reference} · créé le {date}', ['reference', 'date'], 120),
    t('pdf.bon.laboratoire', 'Bon de travail : laboratoire', 'Laboratoire', undefined, 40),
    t('pdf.bon.praticien', 'Bon de travail : praticien', 'Praticien', undefined, 40),
    t('pdf.bon.patient', 'Bon de travail : référence patient', 'Référence patient', undefined, 40),
    t('pdf.bon.travail', 'Bon de travail : type de travail', 'Travail', undefined, 40),
    t('pdf.bon.dents', 'Bon de travail : dents', 'Dents (FDI)', undefined, 40),
    t('pdf.bon.materiau', 'Bon de travail : matériau', 'Matériau', undefined, 40),
    t('pdf.bon.teinte', 'Bon de travail : teinte', 'Teinte', undefined, 40),
    t('pdf.bon.date', 'Bon de travail : date souhaitée', 'Date souhaitée', undefined, 40),
    t('pdf.bon.etape', 'Bon de travail : étape', 'Étape', undefined, 40),
    t('pdf.bon.instructions', 'Bon de travail : titre des instructions', 'Instructions', undefined, 40),
    t('pdf.bon.mention', 'Bon de travail : mention en bas', 'Le patient est désigné par une référence interne du cabinet (loi 09-08 : aucune donnée nominative). Le règlement des travaux se fait directement entre le cabinet et le laboratoire.', undefined, 400),
  ];
}
