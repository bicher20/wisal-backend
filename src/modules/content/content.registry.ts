import { APPLICATION_STATUSES, BENEFITS, EXPERIENCE_LEVELS, SALARY_PERIODS, SCHEDULES } from '../career/career.schema.js';
import { ORDER_STATUSES as LAB_ORDER_STATUSES } from '../lab/lab.constants.js';
import { REVENUE_RANGES } from '../transfer/transfer.schema.js';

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

export type ListItemDefault = { value: string; label: string; description?: string };
type Base = { key: string; group: GroupKey; label: string; help?: string; /** page où le texte est visible (lien « Voir sur le site ») */ path?: string };
export type TextDef = Base & { kind: 'text'; default: string; max: number; multiline?: boolean; vars?: string[] };
export type ListDef = Base & { kind: 'list'; mode: 'labels' | 'hideable' | 'free'; withDescription?: boolean; default: ListItemDefault[]; maxItems?: number };
export type ContentDef = TextDef | ListDef;

export const GROUPS = {
  navigation: 'Menus et navigation',
  footer: 'Pied de page',
  rubrics: 'Rubriques',
  statuses: 'Statuts',
  options: 'Listes d’options',
  account: 'Inscription et compte',
  payment: 'Paiement',
  pages: 'Textes des pages de rubrique',
} as const;
export type GroupKey = keyof typeof GROUPS;

const fromRecord = (r: Record<string, string>): ListItemDefault[] => Object.entries(r).map(([value, label]) => ({ value, label }));
const withHints = (r: Record<string, [string, string?]>): ListItemDefault[] =>
  Object.entries(r).map(([value, [label, description]]) => (description ? { value, label, description } : { value, label }));

const text = (key: string, group: GroupKey, label: string, def: string, opts: Partial<Pick<TextDef, 'max' | 'multiline' | 'vars' | 'help' | 'path'>> = {}): TextDef => ({
  kind: 'text',
  key,
  group,
  label,
  default: def,
  max: opts.max ?? 300,
  ...opts,
});
const list = (key: string, group: GroupKey, label: string, mode: ListDef['mode'], def: ListItemDefault[], opts: Partial<Pick<ListDef, 'withDescription' | 'help' | 'path' | 'maxItems'>> = {}): ListDef => ({
  kind: 'list',
  key,
  group,
  label,
  mode,
  default: def,
  ...opts,
});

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
  list('statut.demande', 'statuses', 'Mes demandes : statut d’une demande', 'labels', fromRecord({ received: 'Reçue', in_progress: 'En cours', answered: 'Offre envoyée', transferred: 'Transmise au partenaire', closed: 'Clôturée' }), { path: '/espace/demandes' }),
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
    fromRecord({ received: 'Reçue par Wisal', forwarded: 'Transmise aux professionnels', quoted: 'Devis reçu', in_progress: 'En cours', completed: 'Terminé', cancelled: 'Annulé' }),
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
  text('candidats.etiquette', 'pages', 'Espace candidats : étiquette au-dessus du titre', 'Espace candidats', { max: 60, path: '/candidats' }),
  text('candidats.titre', 'pages', 'Espace candidats : titre principal', 'Votre prochain poste dans le dentaire commence ici.', { max: 120, path: '/candidats' }),
  text('candidats.texte', 'pages', 'Espace candidats : texte d’introduction', 'Un espace dédié pour chercher un emploi ou un stage, envoyer votre CV et suivre vos candidatures, avec un profil visible seulement par les recruteurs que vous choisissez.', { max: 400, multiline: true, path: '/candidats' }),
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
  text('candidats.etapes_titre', 'pages', 'Espace candidats : titre des étapes', 'Comment ça marche', { max: 80, path: '/candidats' }),
  text('candidats.etape', 'pages', 'Espace candidats : numéro d’étape', 'Étape {n}', { max: 30, vars: ['n'], path: '/candidats' }),
  list(
    'candidats.etapes',
    'pages',
    'Espace candidats : les 4 étapes (l’icône suit la position)',
    'labels',
    withHints({
      profil: ['Créez votre profil', 'Métier, expérience, villes souhaitées et CV. Deux minutes suffisent.'],
      offres: ['Trouvez les offres', 'CDI, CDD, remplacements, vacations, stages : filtrez par ville et par métier.'],
      postuler: ['Postulez en un clic', 'Votre profil et votre CV partent directement au recruteur.'],
      suivi: ['Suivez vos candidatures', 'Reçue, vue, entretien… vous voyez où en est chaque candidature.'],
    }),
    { withDescription: true, path: '/candidats' },
  ),
  text('candidats.confidentialite', 'pages', 'Espace candidats : phrase sur la confidentialité du profil', 'Par défaut, seuls les recruteurs auxquels vous postulez voient votre profil. Vous pouvez choisir d’apparaître de façon anonyme dans la CVthèque des cabinets.', { max: 400, multiline: true, path: '/candidats' }),
  text('candidats.recruteur', 'pages', 'Espace candidats : question aux recruteurs', 'Vous recrutez ?', { max: 60, path: '/candidats' }),
  text('candidats.recruteur_lien', 'pages', 'Espace candidats : lien pour les recruteurs', 'Publiez une offre et consultez la CVthèque', { max: 100, path: '/candidats' }),
  ...(['design', 'build'] as const).flatMap((r) => {
    const name = r === 'design' ? 'Aménagement' : 'Travaux';
    const path = `/${r}`;
    const d =
      r === 'design'
        ? {
            title: 'Concevez votre cabinet dentaire avec des architectes qui connaissent le métier',
            text: 'Décrivez votre projet en deux minutes. L’équipe Wisal le lit, choisit les architectes ou designers vérifiés les plus adaptés et vous transmet leurs propositions.',
            request: 'Décrire mon projet',
            pros: 'architectes et designers de cabinets',
            steps: withHints({
              demande: ['Décrivez votre projet', 'Surface, fauteuils, budget, ville et délai. Sans compte si vous le souhaitez.'],
              selection: ['Wisal sélectionne', 'Un conseiller vérifie la demande et la transmet aux professionnels adaptés, avec votre accord pour vos coordonnées.'],
              propositions: ['Comparez les propositions', 'Devis et délais arrivent dans votre espace, au même endroit.'],
            }),
          }
        : {
            title: 'Vos travaux de cabinet dentaire, par des entreprises habituées aux contraintes du dentaire',
            text: 'Plomberie dentaire, électricité, radioprotection, climatisation, menuiserie : une seule demande, et l’équipe Wisal la transmet aux entreprises vérifiées de votre ville.',
            request: 'Demander des devis',
            pros: 'entreprises de travaux',
            steps: withHints({
              demande: ['Demandez vos devis', 'Corps de métier, surface, délai. Avec un compte, joignez plans et photos.'],
              selection: ['Wisal transmet', 'Un conseiller choisit les entreprises adaptées. Vos coordonnées ne partent qu’avec votre accord.'],
              propositions: ['Recevez des devis PDF', 'Chaque entreprise répond dans votre espace ; vous comparez et décidez.'],
            }),
          };
    return [
      text(`${r}.titre`, 'pages', `${name} : titre principal`, d.title, { max: 160, path }),
      text(`${r}.texte`, 'pages', `${name} : texte d’introduction`, d.text, { max: 400, multiline: true, path }),
      text(`${r}.bouton`, 'pages', `${name} : bouton de demande`, d.request, { max: 40, path }),
      text(`${r}.pros`, 'pages', `${name} : nom des professionnels (titre de l’annuaire « Les … »)`, d.pros, { max: 80, path }),
      list(`${r}.etapes`, 'pages', `${name} : les 3 étapes`, 'labels', d.steps, { withDescription: true, path }),
      text(`${r}.pro_titre`, 'pages', `${name} : question aux professionnels (bas de page)`, r === 'design' ? 'Vous êtes architecte ou designer ?' : 'Vous êtes une entreprise de travaux ?', { max: 80, path }),
    ];
  }),
  text('designbuild.voir_pros', 'pages', 'Aménagement et Travaux : bouton vers l’annuaire', 'Voir les professionnels', { max: 40, path: '/design' }),
  list(
    'designbuild.garanties',
    'pages',
    'Aménagement et Travaux : les 3 garanties à droite du titre',
    'labels',
    fromRecord({ verifies: 'Professionnels vérifiés par l’équipe Wisal', conseiller: 'Un conseiller suit votre demande', gratuit: 'Gratuit et sans engagement pour les dentistes' }),
    { path: '/design' },
  ),
  text('designbuild.etapes_titre', 'pages', 'Aménagement et Travaux : titre des étapes', 'Comment ça marche', { max: 80, path: '/design' }),
  text('designbuild.annuaire_titre', 'pages', 'Aménagement et Travaux : titre de l’annuaire', 'Les {pros}', { max: 80, vars: ['pros'], path: '/design' }),
  text('designbuild.pro_texte', 'pages', 'Aménagement et Travaux : texte pour les professionnels', 'Créez votre profil gratuitement, montrez vos réalisations de cabinets dentaires et recevez des demandes qualifiées, transmises par l’équipe Wisal.', { max: 300, multiline: true, path: '/design' }),
  text('designbuild.pro_bouton', 'pages', 'Aménagement et Travaux : bouton pour les professionnels', 'Créer mon profil professionnel', { max: 40, path: '/design' }),
];

export const CONTENT_INDEX = new Map(CONTENT_DEFS.map((d) => [d.key, d]));
