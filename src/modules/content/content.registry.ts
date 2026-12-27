import { APPLICATION_STATUSES, BENEFITS, EXPERIENCE_LEVELS, SALARY_PERIODS, SCHEDULES } from '../career/career.constants.js';
import { ORDER_STATUSES as LAB_ORDER_STATUSES } from '../lab/lab.constants.js';
import { LEAD_STEPS } from '../leads/leads.constants.js';
import { REVENUE_RANGES } from '../transfer/transfer.constants.js';
import { ERROR_MESSAGES } from './errors.generated.js';

/**
 * Dictionnaire du site : libellés et listes visibles par les utilisateurs, modifiables par l'équipe Wisal (« rien en dur »).
 *
 * - Chaque clé est déclarée ici avec sa valeur par défaut (le texte actuel du site) : une clé jamais modifiée sert
 *   la valeur par défaut, une nouvelle clé apparaît d'elle-même dans l'admin, sans migration.
 * - `text` : un texte (français obligatoire, arabe facultatif ; repli sur le français). `{variable}` = valeur insérée par le site.
 * - `list` : liste de valeurs ; `mode` dit ce que l'équipe peut changer :
 *     `labels`   libellés (et descriptions) seulement — valeurs liées au code (statuts, valeurs validées par l'API) ;
 *     `hideable` libellés + masquer une option (le site ne la propose plus) ;
 *     `free`     ajouter, retirer, réordonner (listes purement éditoriales).
 * - La logique (machine à états, valeurs acceptées par l'API) reste dans le code ; seuls les textes affichés changent.
 */

export * from './content.defs.js';
import { fromRecord, list, text, withHints, type ContentDef, type TextDef } from './content.defs.js';
import { MORE_DEFS } from './content.registry.more.js';
import { ESPACE_ANNONCES_DEFS } from './content.registry.espace.js';
import { EMAIL_FRAGMENT_DEFS, NOTIFICATION_DEFS } from './content.registry.notifications.js';
import { FORM_DEFS } from './content.registry.forms.js';
import { CATEGORY_PAGE_DEFS } from './content.registry.categories.js';
import { MATCHING_DEFS } from './content.registry.matching.js';
import { LISTES_DEFS } from './content.registry.listes.js';
import { HISTORY_DEFS } from './content.registry.historiques.js';
import { SITE_DEFS } from './content.registry.site.js';
import { SITE_SUITE_DEFS } from './content.registry.site-suite.js';
import { API_DEFS } from './content.registry.api.js';
import { RECHERCHE_DEFS } from './content.registry.recherche.js';
import { JURIDIQUE_DEFS } from './content.registry.juridique.js';
import { PROJETS_DEFS } from './content.registry.projets.js';
import { PARCOURS_DEFS } from './content.registry.parcours.js';
import { CRM_SUIVI_DEFS } from './content.registry.crm-suivi.js';
import { UX_PROJET_DEFS } from './content.registry.ux-projet.js';
import { UX_CONFIANCE_DEFS } from './content.registry.ux-confiance.js';
import { UX_NAVIGATION_DEFS } from './content.registry.ux-navigation.js';
import { UX_DEMANDES_DEFS } from './content.registry.ux-demandes.js';

/** Les 12 rubriques : mêmes libellés que le site (src/lib/rubrics.ts), adresses et clés techniques inchangées. */
const RUBRICS_DEFAULT = withHints({
  immo: ['Immobilier', 'Locaux et cabinets à louer ou à vendre'],
  transfer: ['Cession de cabinets', 'Reprendre ou céder un cabinet'],
  finance: ['Financement', 'Crédit et leasing'],
  equip: ['Équipement', 'Matériel dentaire neuf et d’occasion'],
  career: ['Emploi', 'Offres d’emploi et remplacements'],
  academy: ['Formation', 'Formation continue'],
  design: ['Aménagement', 'Architectes et designers de cabinet'],
  build: ['Travaux', 'Entreprises de travaux de cabinet'],
  supply: ['Fournitures', 'Consommables livrés au cabinet'],
  campus: ['Campus', 'Étudiants et jeunes diplômés'],
  lab: ['Laboratoires', 'Prothèse dentaire'],
  media: ['Actualités', 'Actualités et guides'],
});

export const CONTENT_DEFS: ContentDef[] = [
  // ------------------------------------------------------------ Navigation
  text('menu.more', 'navigation', 'Menu ordinateur : bouton qui ouvre les autres rubriques', 'Plus', { max: 20 }),
  text('menu.login', 'navigation', 'Bouton de connexion (menu mobile)', 'Se connecter', { max: 30 }),
  text('menu.breadcrumb_home', 'navigation', 'Fil d’Ariane : premier lien', 'Accueil', { max: 30 }),

  // ------------------------------------------------------------ Pied de page
  text('footer.tagline', 'footer', 'Phrase sous le logo', 'L’écosystème dentaire au Maroc. Plateforme marocaine pour s’installer, céder, financer et équiper son cabinet.', { max: 240, multiline: true }),
  text('footer.copyright', 'footer', 'Ligne du bas (éditeur, droits)', '© Wisal.ma — édité par ALL MEDICAL SARL AU, Meknès — Tous droits réservés', { max: 200 }),

  // ------------------------------------------------------------ Rubriques
  list('rubriques', 'rubrics', 'Nom et description de chaque rubrique (menus, accueil, fil d’Ariane, espace)', 'labels', RUBRICS_DEFAULT, {
    withDescription: true,
    help: 'Le nom suit partout où un menu ou une page fait référence à la rubrique. Les adresses (/immo…) ne changent pas.',
  }),

  // ------------------------------------------------------------ Statuts (machine à états dans le code, libellés ici)
  list('statut.demande', 'statuses', 'Étapes d’une demande : espace client, notifications et CRM', 'labels', withHints(Object.fromEntries(Object.entries(LEAD_STEPS).map(([k, [label, hint]]) => [k, [label, hint]]))), { withDescription: true, path: '/espace/demandes', help: 'Une seule liste pour le client et pour l’équipe. La description dit ce que l’étape veut dire tant qu’elle n’a pas eu lieu.' }),
  list(
    'statut.annonce',
    'statuses',
    'Mes annonces : statut et explication',
    'labels',
    withHints({
      draft: ['Brouillon', 'Terminez l’annonce et envoyez-la en vérification.'],
      pending_review: ['En modération', 'L’équipe Wisal vérifie l’annonce, en général sous 24 heures ouvrées.'],
      published: ['Publiée', 'Visible par tous.'],
      rejected: ['À corriger', 'Corrigez l’annonce puis renvoyez-la.'],
      expired: ['Expirée', 'Prolongez-la pour la remettre en ligne.'],
      archived: ['Archivée', 'Retirée du site.'],
    }),
    { withDescription: true, path: '/espace/annonces' },
  ),
  list('statut.commande', 'statuses', 'Fournitures : statut d’une commande', 'labels', fromRecord({ pending: 'En attente', confirmed: 'Confirmée', shipped: 'Expédiée', delivered: 'Livrée', cancelled: 'Annulée' }), { path: '/espace/commandes' }),
  list('statut.paiement', 'statuses', 'Fournitures : état du paiement d’une commande', 'labels', fromRecord({ unpaid: 'À payer', pending: 'Paiement en cours', paid: 'Payée', failed: 'Paiement refusé', refunded: 'Remboursée' }), { path: '/espace/commandes' }),
  list(
    'statut.inscription_formation',
    'statuses',
    'Formation : statut d’une inscription',
    'labels',
    fromRecord({ confirmed: 'Confirmée', waitlisted: 'Liste d’attente', cancelled: 'Annulée', attended: 'Présent(e)', no_show: 'Absent(e)', pending_payment: 'En attente de paiement' }),
    { path: '/espace/academy' },
  ),
  list('statut.formation', 'statuses', 'Formation : statut d’une formation (organisateur)', 'labels', fromRecord({ draft: 'Brouillon', pending_review: 'En modération', published: 'Publiée', rejected: 'À corriger', archived: 'Archivée' }), { path: '/espace/academy/organisateur' }),
  list(
    'statut.projet',
    'statuses',
    'Aménagement et travaux : statut d’un projet',
    'labels',
    fromRecord({ received: 'Reçue', forwarded: 'Présentée aux professionnels', quoted: 'Réponse reçue', in_progress: 'En cours', completed: 'Clôturée', cancelled: 'Annulée' }),
  ),
  list('statut.transmission', 'statuses', 'Aménagement et travaux : demande reçue par un professionnel', 'labels', fromRecord({ sent: 'Nouvelle', viewed: 'À traiter', quoted: 'Devis envoyé', declined: 'Déclinée' })),
  list('statut.profil_pro', 'statuses', 'Aménagement et travaux : statut de la fiche professionnelle', 'labels', fromRecord({ draft: 'Brouillon', pending: 'En vérification', published: 'En ligne', rejected: 'À corriger', suspended: 'Suspendu' })),
  list('statut.offre_emploi', 'statuses', 'Emploi : statut d’une offre (recruteur)', 'labels', fromRecord({ draft: 'Brouillon', pending_review: 'En vérification', published: 'En ligne', rejected: 'Refusée', expired: 'Expirée', archived: 'Archivée' })),
  list('statut.candidature', 'statuses', 'Emploi : statut d’une candidature (candidat, recruteur, e-mails)', 'labels', fromRecord(APPLICATION_STATUSES)),
  list('statut.acces_dossier', 'statuses', 'Cession : demande d’accès à un dossier', 'labels', fromRecord({ requested: 'En cours d’étude', prequalified: 'Transmise au cédant', approved: 'Dossier ouvert', declined: 'Non retenue' }), { path: '/espace/demandes' }),
  list('statut.bon_labo', 'statuses', 'Laboratoires : statut d’un bon de travail', 'labels', fromRecord(LAB_ORDER_STATUSES), { path: '/espace/lab' }),

  // ------------------------------------------------------------ Listes d'options (hors catégories, gérées dans « Catégories »)
  list(
    'option.motif_signalement',
    'options',
    'Signaler une annonce : motifs proposés',
    'hideable',
    fromRecord({ fraud: 'Arnaque ou annonce suspecte', wrong_info: 'Informations erronées', already_rented: 'Bien déjà loué ou vendu', duplicate: 'Annonce en double', inappropriate: 'Contenu inapproprié', other: 'Autre' }),
    { help: 'Un motif masqué n’est plus proposé ; les signalements déjà reçus gardent leur motif. « Autre » ne peut pas être masqué.' },
  ),
  list('option.tranche_ca', 'options', 'Cession : tranches de chiffre d’affaires', 'labels', fromRecord(REVENUE_RANGES)),
  list('option.experience', 'options', 'Emploi : niveaux d’expérience', 'labels', fromRecord(EXPERIENCE_LEVELS)),
  list('option.horaires', 'options', 'Emploi : temps de travail', 'labels', fromRecord(SCHEDULES)),
  list('option.periode_salaire', 'options', 'Emploi : période du salaire', 'labels', fromRecord(SALARY_PERIODS)),
  list('option.avantages', 'options', 'Emploi : avantages proposés', 'hideable', fromRecord(BENEFITS)),

  // ------------------------------------------------------------ Inscription et compte
  text('inscription.mention', 'account', 'Mention sous le bouton « Créer mon compte »', 'En créant votre compte, vous acceptez les {conditions} et la {confidentialite}.', {
    max: 300,
    vars: ['conditions', 'confidentialite'],
    help: '{conditions} et {confidentialite} deviennent les liens vers les textes légaux (à garder).',
    path: '/inscription',
  }),
  text('inscription.lien_conditions', 'account', 'Texte du lien vers les conditions', 'conditions générales', { max: 60, path: '/inscription' }),
  text('inscription.lien_confidentialite', 'account', 'Texte du lien vers la confidentialité', 'politique de confidentialité', { max: 60, path: '/inscription' }),
  // #59 : écran d'acceptation des conditions (compte créé par l'équipe, ou nouvelle version réglée dans Paramètres)
  text('cgu.titre', 'account', 'Acceptation des conditions : titre', 'Conditions d’utilisation', { max: 80, path: '/conditions/accepter' }),
  text('cgu.intro_premiere', 'account', 'Acceptation des conditions : texte (compte créé par l’équipe Wisal)', 'Votre compte Wisal a été créé par notre équipe. Avant de l’utiliser, prenez connaissance des {conditions} et de la {confidentialite}.', {
    max: 300,
    vars: ['conditions', 'confidentialite'],
    help: '{conditions} et {confidentialite} deviennent les liens vers les textes légaux (à garder).',
    path: '/conditions/accepter',
  }),
  text('cgu.intro_maj', 'account', 'Acceptation des conditions : texte (nouvelle version)', 'Nos {conditions} et notre {confidentialite} ont été mises à jour. Pour continuer à utiliser votre compte, merci de les accepter.', {
    max: 300,
    vars: ['conditions', 'confidentialite'],
    help: '{conditions} et {confidentialite} deviennent les liens vers les textes légaux (à garder).',
    path: '/conditions/accepter',
  }),
  text('cgu.mention', 'account', 'Acceptation des conditions : mention au-dessus du bouton', 'En cliquant sur « Accepter et continuer », vous acceptez ces textes. La date et la version acceptées sont enregistrées.', { max: 300, path: '/conditions/accepter' }),
  text('cgu.bouton', 'account', 'Acceptation des conditions : bouton', 'Accepter et continuer', { max: 60, path: '/conditions/accepter' }),
  text('cgu.deconnexion', 'account', 'Acceptation des conditions : lien de déconnexion', 'Se déconnecter', { max: 60, path: '/conditions/accepter' }),

  // ------------------------------------------------------------ Paiement
  text('paiement.titre', 'payment', 'Retour de paiement : titre de la page', 'Résultat du paiement', { max: 80, path: '/paiement/ok' }),
  text('paiement.accepte', 'payment', 'Paiement accepté : titre', 'Paiement accepté', { max: 80 }),
  text('paiement.accepte_texte', 'payment', 'Paiement accepté : texte', '{objet}{montant} payés. Référence {reference}.', { max: 300, vars: ['objet', 'montant', 'reference'] }),
  text('paiement.email_envoye', 'payment', 'Paiement accepté : phrase sur l’e-mail de confirmation', 'Un email de confirmation vous a été envoyé.', { max: 200 }),
  text('paiement.attente', 'payment', 'Paiement en attente : titre', 'Paiement en cours de vérification', { max: 80 }),
  text('paiement.attente_texte', 'payment', 'Paiement en attente : texte', 'Nous attendons la confirmation de la banque, cela prend quelques secondes.', { max: 300 }),
  text('paiement.attente_longue', 'payment', 'Paiement en attente (banque lente) : texte', 'La banque n’a pas encore confirmé. Vous recevrez un email dès que le paiement sera validé ; vous pouvez fermer cette page.', { max: 300 }),
  text('paiement.echec', 'payment', 'Paiement non abouti : titre', 'Paiement non abouti', { max: 80 }),
  text('paiement.echec_texte', 'payment', 'Paiement refusé : texte (si la banque ne donne pas de motif)', 'Le paiement n’a pas abouti.', { max: 200 }),
  text('paiement.aucun_debit', 'payment', 'Paiement refusé : phrase rassurante', 'Aucun montant n’a été débité.', { max: 200 }),
  text('paiement.rembourse', 'payment', 'Paiement remboursé : titre', 'Paiement remboursé', { max: 80 }),
  // ------------------------------------------------------------ Textes des pages (mise en page propre à la page)
  text('finance.objets_titre', 'pages', 'Financement : titre de la liste « Ce que nous finançons »', 'Ce que nous finançons', { max: 80, path: '/finance' }),
  // Espace candidats : la page est composée de blocs (Contenus > Pages et blocs > Espace candidats) ; restent ici
  // les textes du bloc « Contenu de la rubrique » (les deux encadrés d'entrée).
  list(
    'candidats.profils',
    'pages',
    'Espace candidats : les deux encadrés (titre, texte)',
    'labels',
    withHints({
      candidate: ['Je cherche un emploi', 'Chirurgien-dentiste, assistant(e), secrétaire médicale, prothésiste, hygiéniste : CDI, CDD, remplacements et vacations.'],
      student: ['Je cherche un stage ou un premier emploi', 'Étudiants et jeunes diplômés : stages, premiers postes, événements et guides pour démarrer avec le Campus Wisal.'],
    }),
    { withDescription: true, path: '/candidats' },
  ),
  list('candidats.liens', 'pages', 'Espace candidats : lien sous chaque encadré', 'labels', fromRecord({ candidate: 'Voir les offres d’emploi', student: 'Découvrir le Campus' }), { path: '/candidats' }),
  // Aménagement et Travaux : pages composées de blocs (Pages et blocs) ; restent ici les textes de l'annuaire et de la demande
  ...(['design', 'build'] as const).flatMap((r) => {
    const name = r === 'design' ? 'Aménagement' : 'Travaux';
    const path = `/${r}`;
    return [
      text(`${r}.bouton`, 'pages', `${name} : nom de la demande (fil d’Ariane de la demande, annuaire vide)`, r === 'design' ? 'Décrire mon projet' : 'Demander des devis', { max: 40, path }),
      text(`${r}.pros`, 'pages', `${name} : nom des professionnels (titre de l’annuaire « Les … »)`, r === 'design' ? 'architectes et designers de cabinets' : 'entreprises de travaux', { max: 80, path }),
    ];
  }),
  text('designbuild.annuaire_titre', 'pages', 'Aménagement et Travaux : titre de l’annuaire', 'Les {pros}', { max: 80, vars: ['pros'], path: '/design' }),
  text('commun.etape', 'pages', 'Blocs « Étapes » : numéro d’étape (numérotation « Étape n »)', 'Étape {n}', { max: 30, vars: ['n'] }),
  text('blocs.faq_titre', 'pages', 'Blocs « Questions fréquentes » : titre si le bloc n’en a pas', 'Questions fréquentes', { max: 80 }),
  text('blocs.source', 'pages', 'Blocs « Chiffres » : mention de la source', 'Source : {source}', { max: 60, vars: ['source'] }),
];

/** Noms lisibles des modules de l'API (libellé des messages d'erreur dans l'admin). */
const MODULE_LABELS: Record<string, string> = {
  academy: 'Formation', account: 'Compte', admin: 'Admin', 'admin-content': 'Admin (contenus)', ads: 'Publicité', alerts: 'Alertes', auth: 'Connexion et inscription',
  authz: 'Droits', career: 'Emploi', chat: 'Messagerie', cms: 'Pages', commun: 'Commun', content: 'Libellés', credits: 'Crédits', designbuild: 'Aménagement et travaux',
  documents: 'Documents', emails: 'E-mails', equip: 'Équipement', finance: 'Financement', geo: 'Cartes et adresses', immo: 'Immobilier', lab: 'Laboratoires', leads: 'Demandes',
  listings: 'Annonces', media: 'Actualités', mediatheque: 'Médiathèque', mfa: 'Double authentification', moderation: 'Modération', newsletter: 'Lettre d’information',
  notifications: 'Notifications', organizations: 'Structures', payments: 'Paiements', promotions: 'Mises en avant', seo: 'Référencement', settings: 'Réglages', supply: 'Fournitures',
  tags: 'Tags', taxonomy: 'Catégories', 'team-notifications': 'Notifications équipe', transfer: 'Cession', uploads: 'Fichiers',
};

/**
 * Messages d'erreur métier (AppError) : une clé par texte, générée depuis le code (scripts/errors-extract.ts).
 * L'API les traduit au moment de répondre ; le code d'erreur (`code`) reste stable pour le site et les intégrations.
 */
export const ERROR_DEFS: TextDef[] = ERROR_MESSAGES.map((e) =>
  text(e.key, 'errors', `${e.modules.map((m) => MODULE_LABELS[m] ?? m).join(', ')} — ${e.codes.join(', ')}`, e.message, {
    max: 400,
    multiline: true,
    vars: e.vars,
    public: false,
    help: `Message montré à l’utilisateur quand l’API refuse l’action (code technique ${e.codes.join(', ')}, inchangé).${e.vars.length ? ' Les variables {…} sont remplacées par les valeurs du moment.' : ''}`,
  }),
);
CONTENT_DEFS.push(...MORE_DEFS, ...ESPACE_ANNONCES_DEFS, ...ERROR_DEFS, ...NOTIFICATION_DEFS, ...EMAIL_FRAGMENT_DEFS, ...FORM_DEFS, ...LISTES_DEFS, ...HISTORY_DEFS, ...SITE_DEFS, ...SITE_SUITE_DEFS, ...API_DEFS, ...RECHERCHE_DEFS);
// Pages catégories (#51)
CONTENT_DEFS.push(...CATEGORY_PAGE_DEFS);
// Correspondance CV ↔ offres (#52)
CONTENT_DEFS.push(...MATCHING_DEFS);

// Identité de l'éditeur, contact, WhatsApp et paiement sur demande (21/12/2026)
CONTENT_DEFS.push(...JURIDIQUE_DEFS, ...PROJETS_DEFS, ...PARCOURS_DEFS, ...CRM_SUIVI_DEFS, ...UX_PROJET_DEFS, ...UX_CONFIANCE_DEFS, ...UX_NAVIGATION_DEFS, ...UX_DEMANDES_DEFS);

export const CONTENT_INDEX = new Map(CONTENT_DEFS.map((d) => [d.key, d]));
/** Message par défaut (gabarit) → clé du dictionnaire. */
export const ERROR_KEY_BY_MESSAGE = new Map(ERROR_MESSAGES.map((e) => [e.message, e.key]));
