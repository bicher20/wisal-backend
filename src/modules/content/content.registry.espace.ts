/**
 * Dictionnaire : textes de l'espace annonceur (« Mes annonces », « Mes annonces de cession », « Mes reventes
 * d'équipement ») — ajoutés le 19/12/2026 avec la suppression définitive. Valeurs par défaut = textes du site
 * (repli côté site : wisal-front/src/lib/account/my-ads-texts.ts, mêmes clés et mêmes textes).
 */
import type { ContentDef, ListItemDefault } from './content.defs.js';

const ANNONCES = '/espace/annonces';
const CESSIONS = '/espace/cessions';
const REVENTES = '/espace/reventes';
const DEMANDES = '/espace/cessions/demandes';

const t = (key: string, label: string, def: string, path: string, opts: { max?: number; multiline?: boolean; vars?: string[] } = {}): ContentDef => ({
  kind: 'text',
  key,
  group: 'espace',
  label,
  default: def,
  max: opts.max ?? 160,
  path,
  ...(opts.multiline ? { multiline: true } : {}),
  ...(opts.vars ? { vars: opts.vars } : {}),
});

const LIENS: ListItemDefault[] = [
  { value: 'applications', label: 'des candidatures' },
  { value: 'access_requests', label: 'des demandes d’accès au dossier' },
  { value: 'orders', label: 'des commandes' },
  { value: 'payments', label: 'des paiements' },
  { value: 'registrations', label: 'des inscriptions' },
];

export const ESPACE_ANNONCES_DEFS: ContentDef[] = [
  // ------------------------------------------------------------ Actions communes (toutes les listes d'annonces)
  t('espace.annonces.modifier', 'Bouton « Modifier » d’une annonce', 'Modifier', ANNONCES, { max: 30 }),
  t('espace.annonces.corriger', 'Bouton d’une annonce refusée', 'Corriger', ANNONCES, { max: 30 }),
  t('espace.annonces.terminer', 'Bouton d’un brouillon', 'Terminer', ANNONCES, { max: 30 }),
  t('espace.annonces.voir', 'Bouton « Voir » (annonce en ligne)', 'Voir', ANNONCES, { max: 30 }),
  t('espace.annonces.apercu', 'Bouton « Aperçu » (annonce pas encore en ligne)', 'Aperçu', ANNONCES, { max: 30 }),
  t('espace.annonces.prolonger', 'Bouton « Prolonger »', 'Prolonger', ANNONCES, { max: 30 }),
  t('espace.annonces.prolonger_ok', 'Message après prolongation', 'Annonce prolongée de 60 jours.', ANNONCES),
  t('espace.annonces.retirer', 'Bouton « Retirer » (l’annonce quitte le site, republiable)', 'Retirer', ANNONCES, { max: 30 }),
  t('espace.annonces.retirer_question', 'Confirmation du retrait', 'Retirer du site ? Vous pourrez la republier.', ANNONCES),
  t('espace.annonces.retirer_ok', 'Message après retrait', 'Annonce retirée : elle n’est plus visible sur le site.', ANNONCES),
  t('espace.annonces.republier', 'Bouton « Republier » (annonce retirée)', 'Republier', ANNONCES, { max: 30 }),
  t('espace.annonces.republier_ok', 'Message après republication', 'Annonce renvoyée en vérification : l’équipe Wisal la remet en ligne sous 24 heures ouvrées.', ANNONCES),
  t('espace.annonces.supprimer', 'Bouton « Supprimer »', 'Supprimer', ANNONCES, { max: 30 }),
  t('espace.annonces.supprimer_question', 'Confirmation de la suppression définitive', 'Supprimer définitivement ? Les photos et documents seront effacés. C’est irréversible.', ANNONCES, { max: 200 }),
  t('espace.annonces.supprimer_confirmer', 'Bouton de confirmation de la suppression', 'Supprimer définitivement', ANNONCES, { max: 40 }),
  t('espace.annonces.supprimer_ok', 'Message après suppression', 'Annonce supprimée définitivement.', ANNONCES),
  t(
    'espace.annonces.supprimer_impossible',
    'Explication quand la suppression est impossible ({liens} = ce qui est lié à l’annonce)',
    'Suppression impossible : cette annonce a reçu {liens}. Pour garder l’historique des personnes concernées, vous pouvez seulement la retirer du site.',
    ANNONCES,
    { max: 300, multiline: true, vars: ['liens'] },
  ),
  t('espace.annonces.deja_retiree', 'Complément quand l’annonce liée est déjà retirée', 'Elle est déjà retirée : elle n’apparaît plus sur le site.', ANNONCES),
  t('espace.annonces.annuler', 'Bouton « Annuler » des confirmations', 'Annuler', ANNONCES, { max: 30 }),
  t('espace.annonces.motif', 'Motif de refus de la modération ({motif})', 'Motif : {motif}', ANNONCES, { vars: ['motif'] }),
  t('espace.annonces.vues', 'Nombre de vues ({n})', '{n} vue(s)', ANNONCES, { max: 40, vars: ['n'] }),
  t('espace.annonces.contacts', 'Nombre de contacts reçus ({n})', '{n} contact(s)', ANNONCES, { max: 40, vars: ['n'] }),
  t('espace.annonces.photos', 'Nombre de photos ({n})', '{n} photo(s)', REVENTES, { max: 40, vars: ['n'] }),
  t('espace.annonces.jusqu_au', 'Date de fin de publication ({date})', 'jusqu’au {date}', ANNONCES, { max: 40, vars: ['date'] }),
  t('espace.annonces.erreur_chargement', 'Erreur de chargement d’une liste', 'Impossible de charger vos annonces. Réessayez dans un instant.', ANNONCES),
  t('espace.annonces.erreur_action', 'Erreur d’une action', 'Action impossible. Réessayez dans un instant.', ANNONCES),
  {
    kind: 'list',
    key: 'espace.annonces.liens',
    group: 'espace',
    label: 'Ce qui empêche la suppression (inséré dans l’explication)',
    mode: 'labels',
    default: LIENS,
    path: ANNONCES,
  },

  // ------------------------------------------------------------ Mes annonces de cession
  t('espace.cessions.menu', 'Menu de l’espace : entrée « Mes cessions »', 'Mes cessions', CESSIONS, { max: 30 }),
  t('espace.cessions.titre', 'Titre de la page', 'Mes annonces de cession', CESSIONS, { max: 60 }),
  t('espace.cessions.sous_titre', 'Sous-titre de la page', 'Annonces anonymes, vérifiées par l’équipe Wisal avant mise en ligne.', CESSIONS),
  t('espace.cessions.vide_titre', 'Liste vide : titre', 'Aucune annonce de cession', CESSIONS, { max: 60 }),
  t(
    'espace.cessions.vide_texte',
    'Liste vide : texte',
    'Vous pensez céder votre cabinet ? Décrivez votre projet : un conseiller Wisal prépare avec vous une annonce anonyme, sans frais.',
    CESSIONS,
    { max: 300, multiline: true },
  ),
  t('espace.cessions.bouton', 'Bouton « Céder mon cabinet »', 'Céder mon cabinet', CESSIONS, { max: 40 }),
  t('espace.cessions.vide_texte_repreneur', 'Liste vide (repreneur) : texte', 'Votre recherche de cabinet apparaîtra ici. En attendant, consultez les cabinets à céder.', CESSIONS, { max: 300, multiline: true }),
  t('espace.cessions.bouton_repreneur', 'Liste vide (repreneur) : bouton', 'Voir les cabinets à céder', CESSIONS, { max: 40 }),
  t('espace.cessions.prix_masque', 'Prix non affiché sur l’annonce', 'Prix communiqué sur demande', CESSIONS),
  t('espace.cessions.modifier_titre', 'Formulaire : titre', 'Modifier l’annonce de cession', CESSIONS, { max: 60 }),
  t('espace.cessions.modifier_aide', 'Formulaire : aide sous le titre', 'Une annonce en ligne modifiée repasse en vérification. Ni votre nom ni votre adresse ne sont publiés.', CESSIONS, { max: 300 }),
  t('espace.cessions.champ_titre', 'Champ : titre de l’annonce', 'Titre de l’annonce', CESSIONS, { max: 60 }),
  t('espace.cessions.champ_description', 'Champ : description', 'Description', CESSIONS, { max: 60 }),
  t('espace.cessions.champ_ville', 'Champ : ville', 'Ville', CESSIONS, { max: 60 }),
  t('espace.cessions.champ_quartier', 'Champ : quartier', 'Quartier (facultatif)', CESSIONS, { max: 60 }),
  t('espace.cessions.champ_prix', 'Champ : prix demandé', 'Prix demandé (MAD)', CESSIONS, { max: 60 }),
  t('espace.cessions.champ_prix_visible', 'Case : afficher le prix', 'Afficher le prix sur l’annonce', CESSIONS, { max: 80 }),
  t('espace.cessions.champ_budget', 'Champ : budget du repreneur', 'Budget maximum (MAD)', CESSIONS, { max: 60 }),
  t('espace.cessions.champ_ca', 'Champ : chiffre d’affaires', 'Chiffre d’affaires annuel', CESSIONS, { max: 60 }),
  t('espace.cessions.champ_fauteuils', 'Champ : nombre de fauteuils', 'Fauteuils', CESSIONS, { max: 60 }),
  t('espace.cessions.champ_annees', 'Champ : années d’activité', 'Années d’activité', CESSIONS, { max: 60 }),
  t('espace.cessions.non_precise', 'Choix vide des listes', 'Non précisé', CESSIONS, { max: 40 }),
  t('espace.cessions.photos', 'Bloc photos : titre', 'Photos (sans plaque ni visage : l’annonce reste anonyme)', CESSIONS, { max: 120 }),

  // ------------------------------------------------------------ Demandes d'accès au dossier (cédant)
  t('espace.demandes.titre', 'Titre de la page', 'Demandes d’accès au dossier', DEMANDES, { max: 60 }),
  t(
    'espace.demandes.sous_titre',
    'Sous-titre de la page',
    'Repreneurs vérifiés par l’équipe Wisal, engagés par un accord de confidentialité. Ouvrez votre dossier ou déclinez.',
    DEMANDES,
    { max: 300 },
  ),
  t('espace.demandes.lien', 'Lien depuis « Mes annonces de cession »', 'Demandes d’accès au dossier', CESSIONS, { max: 60 }),
  t('espace.demandes.a_traiter', 'Pastille du nombre de demandes à traiter ({n})', '{n} à traiter', CESSIONS, { max: 30, vars: ['n'] }),
  t('espace.demandes.vide_titre', 'Liste vide : titre', 'Aucune demande pour l’instant', DEMANDES, { max: 60 }),
  t(
    'espace.demandes.vide_texte',
    'Liste vide : texte',
    'Les repreneurs intéressés par vos annonces apparaissent ici, après vérification de leur profil par l’équipe Wisal.',
    DEMANDES,
    { max: 300, multiline: true },
  ),
  t('espace.demandes.filtre', 'Filtre actif sur une annonce', 'Demandes pour : {titre}', DEMANDES, { vars: ['titre'] }),
  t('espace.demandes.toutes', 'Lien pour retirer le filtre', 'Voir toutes les demandes', DEMANDES, { max: 40 }),
  t('espace.demandes.recue', 'Date de la demande ({date})', 'Reçue le {date}', DEMANDES, { max: 60, vars: ['date'] }),
  t('espace.demandes.nda', 'Accord de confidentialité accepté ({date})', 'Confidentialité acceptée le {date}', DEMANDES, { max: 80, vars: ['date'] }),
  t('espace.demandes.accepter', 'Bouton « Ouvrir le dossier »', 'Ouvrir le dossier', DEMANDES, { max: 40 }),
  t('espace.demandes.refuser', 'Bouton « Refuser »', 'Refuser', DEMANDES, { max: 30 }),
  t('espace.demandes.accepter_ok', 'Message après acceptation', 'Dossier ouvert : le repreneur est prévenu.', DEMANDES),
  t('espace.demandes.refuser_ok', 'Message après refus', 'Demande refusée : le repreneur est prévenu.', DEMANDES),
  t('espace.demandes.dossier', 'Lien vers les documents du dossier', 'Gérer les documents du dossier', DEMANDES, { max: 60 }),
  {
    kind: 'list',
    key: 'espace.demandes.statuts',
    group: 'espace',
    label: 'Statut d’une demande vue par le cédant',
    mode: 'labels',
    default: [
      { value: 'prequalified', label: 'À traiter' },
      { value: 'approved', label: 'Dossier ouvert' },
      { value: 'declined', label: 'Refusée' },
    ],
    path: DEMANDES,
  },

  // ------------------------------------------------------------ Mes reventes d'équipement
  t('espace.reventes.menu', 'Menu de l’espace : entrée « Mes reventes »', 'Mes reventes', REVENTES, { max: 30 }),
  t('espace.reventes.titre', 'Titre de la page', 'Mes reventes d’équipement', REVENTES, { max: 60 }),
  t('espace.reventes.sous_titre', 'Sous-titre de la page', 'Matériel d’occasion vérifié par l’équipe Wisal avant publication.', REVENTES),
  t('espace.reventes.vide_titre', 'Liste vide : titre', 'Aucun matériel en vente', REVENTES, { max: 60 }),
  t(
    'espace.reventes.vide_texte',
    'Liste vide : texte',
    'Revendez votre matériel à d’autres praticiens : l’équipe Wisal vérifie l’annonce et les photos avant la mise en ligne, gratuitement.',
    REVENTES,
    { max: 300, multiline: true },
  ),
  t('espace.reventes.bouton', 'Bouton « Vendre du matériel »', 'Vendre du matériel', REVENTES, { max: 40 }),
  t('espace.reventes.verifie', 'Badge d’une revente vérifiée', 'Vérifié par Wisal', REVENTES, { max: 40 }),
  t('espace.reventes.nouvelle_titre', 'Formulaire : titre (nouvelle revente)', 'Vendre du matériel', REVENTES, { max: 60 }),
  t('espace.reventes.modifier_titre', 'Formulaire : titre (modification)', 'Modifier la revente', REVENTES, { max: 60 }),
  t('espace.reventes.aide', 'Formulaire : aide sous le titre', 'Décrivez le matériel puis ajoutez 2 photos au moins. Une revente en ligne modifiée repasse en vérification.', REVENTES, { max: 300 }),
  t('espace.reventes.champ_categorie', 'Champ : catégorie', 'Catégorie', REVENTES, { max: 60 }),
  t('espace.reventes.champ_nom', 'Champ : nom du matériel', 'Nom du matériel', REVENTES, { max: 60 }),
  t('espace.reventes.champ_marque', 'Champ : marque', 'Marque (facultatif)', REVENTES, { max: 60 }),
  t('espace.reventes.champ_modele', 'Champ : modèle', 'Modèle (facultatif)', REVENTES, { max: 60 }),
  t('espace.reventes.champ_etat', 'Champ : état', 'État', REVENTES, { max: 60 }),
  t('espace.reventes.champ_prix', 'Champ : prix', 'Prix de vente (MAD)', REVENTES, { max: 60 }),
  t('espace.reventes.champ_annee', 'Champ : année d’achat', 'Année d’achat (facultatif)', REVENTES, { max: 60 }),
  t('espace.reventes.champ_description', 'Champ : description', 'Description (état, entretien, raison de la vente)', REVENTES, { max: 80 }),
  t('espace.reventes.photos', 'Bloc photos : titre', 'Photos : vue d’ensemble et plaque signalétique (2 minimum)', REVENTES, { max: 120 }),
  t('espace.reventes.continuer', 'Bouton : créer le brouillon et passer aux photos', 'Continuer vers les photos', REVENTES, { max: 40 }),
  {
    kind: 'list',
    key: 'espace.reventes.etats',
    group: 'espace',
    label: 'États proposés pour une revente',
    mode: 'labels',
    default: [
      { value: 'used', label: 'Occasion' },
      { value: 'refurbished', label: 'Reconditionné' },
    ],
    path: REVENTES,
  },

  // ------------------------------------------------------------ Formulaires (cession et revente)
  t('espace.form.enregistrer', 'Bouton « Enregistrer »', 'Enregistrer', CESSIONS, { max: 30 }),
  t('espace.form.enregistrer_ok', 'Message après enregistrement', 'Modifications enregistrées.', CESSIONS),
  t('espace.form.envoyer', 'Bouton « Envoyer en vérification »', 'Envoyer en vérification', CESSIONS, { max: 40 }),
  t('espace.form.envoyer_ok', 'Message après envoi en vérification', 'Envoyé : l’équipe Wisal vérifie sous 24 heures ouvrées.', CESSIONS),
  t('espace.form.retour', 'Lien de retour vers la liste', 'Retour à la liste', CESSIONS, { max: 40 }),
  t('espace.form.introuvable', 'Annonce introuvable', 'Annonce introuvable ou déjà supprimée.', CESSIONS),
];
