/**
 * Dictionnaire, lot 4 (« rien en dur », 19/12/2026) : listes d'options servies par les /meta des rubriques et proposées
 * par le site. Valeurs techniques stables (validées par l'API) : l'équipe change les libellés et l'ordre (`labels`) ;
 * elle peut aussi masquer une option là où la logique le permet (`hideable` : types de compte, l'option masquée n'est
 * plus proposée à l'inscription, les comptes existants gardent leur type).
 * Valeur par défaut = constante du code (texte affiché jusqu'ici). Les /meta appliquent `listLabels(clé, CONSTANTE)`.
 */
import { AUDIENCES, FORMATS, LANGUAGES as ACADEMY_LANGUAGES, LEVELS } from '../academy/academy.constants.js';
import { LANGUAGES as CAREER_LANGUAGES, SPECIALTIES } from '../career/career.constants.js';
import { PREMISES_STATUS, PRICE_UNITS as PRO_PRICE_UNITS, TIMELINES } from '../designbuild/designbuild.constants.js';
import { CONDITIONS, PRICE_MODES, SERVICES } from '../equip/equip.constants.js';
import { FINANCE_TYPES, SITUATIONS } from '../finance/finance.constants.js';
import { PRICE_UNITS as IMMO_PRICE_UNITS } from '../immo/immo.constants.js';
import { MATERIALS, SHADE_SYSTEMS } from '../lab/lab.constants.js';
import { LEAD_TYPE_LABELS } from '../leads/leads.constants.js';
import { TAG_FACETS } from '../tags/tags.constants.js';
import { fromRecord, list, text, withHints, type ContentDef } from './content.defs.js';

/**
 * Types de compte proposés à l'inscription (libellé, aide sous le libellé). Valeurs = PUBLIC_ACCOUNT_TYPES de l'API.
 * « Annonceur » masqué par défaut (#64, décision du 19/12 : pas encore de parcours propre) ; réaffichable dans
 * Libellés et listes › Listes d'options.
 */
export const ACCOUNT_TYPES_DEFAULT = withHints({
  practitioner: ['Chirurgien-dentiste', 'Je cherche un local, un cabinet, du matériel ou un financement'],
  student: ['Étudiant ou jeune diplômé', 'Je cherche un stage, un premier emploi ou je prépare mon installation'],
  owner: ['Propriétaire', 'Je loue ou vends un local'],
  agency: ['Agence immobilière', 'Je publie des annonces pour mes clients'],
  supplier: ['Fournisseur', 'Je vends du matériel ou des consommables'],
  lab: ['Laboratoire de prothèse', 'Je propose mes services aux cabinets'],
  training_org: ['Organisme de formation', 'Je propose des formations'],
  candidate: ['Candidat à un emploi', 'Assistant(e), secrétaire, prothésiste, hygiéniste… je cherche un poste'],
  buyer: ['Repreneur', 'Je veux reprendre un cabinet'],
  designbuild_pro: ['Architecte / entreprise de travaux', 'Je conçois ou réalise des cabinets dentaires'],
  advertiser: ['Annonceur', 'Je veux communiquer auprès des dentistes'],
}).map((i) => (i.value === 'advertiser' ? { ...i, hidden: true } : i));

/** Texte de l'avertissement des simulations de financement (renvoyé par /api/finance/meta et /simulate). */
export const FINANCE_DISCLAIMER = 'Simulation indicative, sans valeur d’offre. Le taux, la durée et l’accord dépendent de l’étude de votre dossier par le partenaire financier.';

const shades = Object.fromEntries(Object.entries(SHADE_SYSTEMS).map(([k, v]) => [k, v.label]));

export const LISTES_DEFS: ContentDef[] = [
  // ------------------------------------------------------------ Comptes
  list('option.type_compte', 'options', 'Inscription : types de compte proposés (libellé et aide)', 'hideable', ACCOUNT_TYPES_DEFAULT, {
    withDescription: true,
    path: '/inscription',
    help: 'Masquer un type : il n’est plus proposé à l’inscription ; les comptes existants le gardent.',
  }),
  text('inscription.organisation.practitioner', 'account', 'Inscription : champ « nom de la structure » (chirurgien-dentiste)', 'Nom du cabinet', { max: 60, path: '/inscription' }),
  text('inscription.organisation.agency', 'account', 'Inscription : champ « nom de la structure » (agence immobilière)', 'Nom de l’agence', { max: 60, path: '/inscription' }),
  text('inscription.organisation.supplier', 'account', 'Inscription : champ « nom de la structure » (fournisseur)', 'Nom de la société', { max: 60, path: '/inscription' }),
  text('inscription.organisation.lab', 'account', 'Inscription : champ « nom de la structure » (laboratoire)', 'Nom du laboratoire', { max: 60, path: '/inscription' }),
  text('inscription.organisation.training_org', 'account', 'Inscription : champ « nom de la structure » (organisme de formation)', 'Nom de l’organisme', { max: 60, path: '/inscription' }),
  text('inscription.organisation.advertiser', 'account', 'Inscription : champ « nom de la structure » (annonceur)', 'Nom de la société', { max: 60, path: '/inscription' }),

  // ------------------------------------------------------------ Formation
  list('option.format_formation', 'options', 'Formation : formats', 'labels', fromRecord(FORMATS), { path: '/academy' }),
  list('option.public_formation', 'options', 'Formation : publics visés', 'labels', fromRecord(AUDIENCES), { path: '/academy' }),
  list('option.niveau_formation', 'options', 'Formation : niveaux', 'labels', fromRecord(LEVELS), { path: '/academy' }),
  list('option.langue_formation', 'options', 'Formation : langues', 'labels', fromRecord(ACADEMY_LANGUAGES), { path: '/academy' }),

  // ------------------------------------------------------------ Équipement
  list('option.etat_equipement', 'options', 'Équipement : état du matériel', 'labels', fromRecord(CONDITIONS), { path: '/equip' }),
  list('option.mode_prix_equipement', 'options', 'Équipement : affichage du prix', 'labels', fromRecord(PRICE_MODES), { path: '/equip' }),
  list('option.services_equipement', 'options', 'Équipement : services proposés par le vendeur', 'labels', fromRecord(SERVICES), { path: '/equip' }),

  // ------------------------------------------------------------ Financement
  list('option.type_financement', 'options', 'Financement : types de financement', 'labels', fromRecord(FINANCE_TYPES), { path: '/finance' }),
  list('option.situation_financement', 'options', 'Financement : situation du demandeur', 'labels', fromRecord(SITUATIONS), { path: '/finance' }),
  text('finance.avertissement', 'pages', 'Financement : avertissement sous les simulations', FINANCE_DISCLAIMER, { max: 300, multiline: true, path: '/finance' }),

  // ------------------------------------------------------------ Immobilier
  list('option.unite_prix_immo', 'options', 'Immobilier : unité du prix (par mois, prix total…)', 'labels', fromRecord(IMMO_PRICE_UNITS), { path: '/immo' }),

  // ------------------------------------------------------------ Emploi
  list('option.specialites', 'options', 'Emploi : spécialités', 'labels', fromRecord(SPECIALTIES), { path: '/career' }),
  list('option.langues', 'options', 'Emploi : langues parlées', 'labels', fromRecord(CAREER_LANGUAGES), { path: '/career' }),

  // ------------------------------------------------------------ Laboratoires
  list('option.materiaux_labo', 'options', 'Laboratoires : matériaux', 'labels', fromRecord(MATERIALS), { path: '/espace/lab/nouveau' }),
  list('option.teintier_labo', 'options', 'Laboratoires : teintiers', 'labels', fromRecord(shades), { path: '/espace/lab/nouveau' }),

  // ------------------------------------------------------------ Aménagement et travaux
  list('option.delai_projet', 'options', 'Aménagement / Travaux : délai de démarrage', 'labels', fromRecord(TIMELINES), { path: '/design/projet' }),
  list('option.local_projet', 'options', 'Aménagement / Travaux : situation du local', 'labels', fromRecord(PREMISES_STATUS), { path: '/design/projet' }),
  list('option.unite_prix_pro', 'options', 'Aménagement / Travaux : unité des tarifs des professionnels', 'labels', fromRecord(PRO_PRICE_UNITS), { path: '/design' }),
  // ------------------------------------------------------------ Listes affichées par le site (tables du site, valeurs fixées par le code)
  list('option.patients_cession', 'options', 'Cession : patientèle active', 'labels', fromRecord({ lt_500: 'Moins de 500', '500_1500': '500 à 1 500', '1500_3000': '1 500 à 3 000', gt_3000: 'Plus de 3 000' }), { path: '/transfer' }),
  list('option.motif_cession', 'options', 'Cession : motif de la cession', 'labels', fromRecord({ retirement: 'Départ à la retraite', relocation: 'Déménagement', career_change: 'Changement de projet', health: 'Raisons de santé', other: 'Autre' }), { path: '/transfer' }),
  list('option.delai_cession', 'options', 'Cession : délai de disponibilité', 'labels', fromRecord({ immediate: 'Immédiate', lt_6_months: 'Moins de 6 mois', '6_12_months': '6 à 12 mois', gt_12_months: 'Plus de 12 mois' }), { path: '/transfer' }),
  list('option.local_cession', 'options', 'Cession : situation du local', 'labels', fromRecord({ lease: 'Local en location (bail)', owned: 'Murs en propriété' }), { path: '/transfer' }),
  list('option.transaction_cession_courte', 'options', 'Cession : nom court du type d’opération (cartes, fiches)', 'labels', fromRecord({ full_sale: 'Cession totale', progressive_sale: 'Cession progressive', collaboration: 'Collaboration', association: 'Association', wanted: 'Recherche' }), { path: '/transfer' }),
  list('option.format_formation_court', 'options', 'Formation : nom court du format (cartes, fiches)', 'labels', fromRecord({ in_person: 'Présentiel', live_online: 'En ligne', elearning: 'E-learning' }), { path: '/academy' }),
  list('option.type_demande', 'options', 'Mes demandes : type de demande', 'labels', fromRecord({ ...LEAD_TYPE_LABELS, devis: 'Demande de devis' }), { path: '/espace/demandes' }),
  list('option.details_immo', 'options', 'Immobilier : caractéristiques d’un local (fiche, dépôt d’annonce)', 'labels', fromRecord({ floor: 'Étage', elevator: 'Ascenseur', roomsPossible: 'Salles possibles', waterAndDrainage: 'Arrivées d’eau et évacuations', electricalPowerKva: 'Puissance électrique (kVA)', parking: 'Parking', accessibility: 'Accessible PMR', airConditioning: 'Climatisation', streetVisibility: 'Visibilité sur rue', professionalUseAllowed: 'Usage professionnel autorisé', availableFrom: 'Disponible à partir du', monthlyCharges: 'Charges mensuelles (MAD)', depositMonths: 'Caution (mois)' }), { path: '/immo' }),
  list('option.etapes_depot_immo', 'options', 'Immobilier : étapes du dépôt d’annonce', 'labels', fromRecord({ bien: 'Bien', localisation: 'Localisation', details: 'Détails', photos: 'Photos', prix: 'Prix et contact', recap: 'Récapitulatif' }), { path: '/immo/publier' }),
  list('option.contenus_tag', 'options', 'Pages tag : titre des blocs par type de contenu', 'labels', fromRecord({ listing: 'Offres d’emploi et stages', course: 'Formations', page: 'Articles et guides', product: 'Fournitures', inspiration: 'Idées d’aménagement' }), { path: '/tags' }),
  list('option.dent_position', 'options', 'Laboratoires : nom des dents permanentes (position depuis le milieu)', 'labels', fromRecord({ 1: 'incisive centrale', 2: 'incisive latérale', 3: 'canine', 4: '1re prémolaire', 5: '2e prémolaire', 6: '1re molaire', 7: '2e molaire', 8: '3e molaire' }), { path: '/espace/lab/nouveau' }),
  list('option.dent_position_lacteale', 'options', 'Laboratoires : nom des dents temporaires', 'labels', fromRecord({ 1: 'incisive centrale lactéale', 2: 'incisive latérale lactéale', 3: 'canine lactéale', 4: '1re molaire lactéale', 5: '2e molaire lactéale' }), { path: '/espace/lab/nouveau' }),
  list('option.dent_quadrant', 'options', 'Laboratoires : côté de l’arcade (quadrant)', 'labels', fromRecord({ 1: 'haut droite', 2: 'haut gauche', 3: 'bas gauche', 4: 'bas droite' }), { path: '/espace/lab/nouveau' }),
  list('option.facettes_tags', 'options', 'Tags : nom des familles de tags (spécialité, thème…)', 'labels', fromRecord(TAG_FACETS), { path: '/tags' }),
  list('option.motif_credits', 'options', 'Crédits : motif d’un mouvement de crédits', 'labels', fromRecord({ welcome: 'Crédits de bienvenue', referral_sponsor: 'Parrainage : filleul inscrit', referral_referee: 'Parrainage : bonus d’inscription', purchase: 'Pack de crédits', admin_adjustment: 'Crédits attribués par l’équipe Wisal', spend: 'CV consulté', refund: 'Pack de crédits remboursé' }), { path: '/espace/credits' }),
  list('option.donnees_demande', 'options', 'Mes demandes : libellés des informations d’une demande', 'labels', fromRecord({ listingTitle: 'Annonce', montant: 'Montant', objet: 'Objet', purpose: 'Objet', askingPrice: 'Prix demandé', personalContribution: 'Apport personnel', revenueRange: 'Chiffre d’affaires', transaction: 'Opération', timeline: 'Calendrier', wantsFinancing: 'Financement souhaité', financement: 'Type de financement', duree: 'Durée', situation: 'Situation' }), { path: '/espace/demandes' }),
  list('option.actions_bon_labo', 'options', 'Laboratoires : boutons d’étape d’un bon de travail (laboratoire)', 'labels', fromRecord({ received: 'Accuser réception', in_production: 'Passer en fabrication', try_in: 'Envoyer en essayage', shipped: 'Marquer comme expédié', delivered: 'Marquer comme livré' }), { path: '/espace/lab' }),
  list('statut.bon_labo_court', 'statuses', 'Laboratoires : nom court des étapes d’un bon (suivi, historique)', 'labels', fromRecord({ sent: 'Envoyé', received: 'Reçu', in_production: 'En fabrication', try_in: 'Essayage', shipped: 'Expédié', delivered: 'Livré', cancelled: 'Annulé' }), { path: '/espace/lab' }),
  list('option.titres_suggestions', 'options', 'Suggestions croisées : titre des blocs « liés » par type de contenu', 'labels', fromRecord({ course: 'Formations liées', page: 'Articles liés', product: 'Produits utiles', listing: 'Offres liées', inspiration: 'Idées d’aménagement' }), { path: '/media' }),
  list('option.actions_devis_equipement', 'options', 'Équipement : choix de la demande (devis, démonstration, rappel)', 'labels', fromRecord({ quote: 'Devis', demo: 'Démonstration', callback: 'Être rappelé' }), { path: '/equip' }),
  list('option.problemes_panier', 'options', 'Fournitures : message d’un article à retirer du panier', 'labels', fromRecord({ unavailable: 'Produit plus disponible : retirez-le pour commander.', out_of_stock: 'Rupture de stock : retirez-le pour commander.', insufficient_stock: 'Stock insuffisant pour cette quantité.' }), { path: '/supply/panier' }),
];
