/**
 * Dictionnaire, lot 4 (« rien en dur », 19/12/2026) : messages et documents composés par l'API hors messages d'erreur
 * (confirmations renvoyées au site, export CSV des inscrits, libellés du comparateur, notes des mouvements de crédits,
 * estimations de cession, désinscription des e-mails). Clés non servies au site : l'API les lit avec textOf().
 * Une phrase enregistrée avec un évènement (motif d'annulation, note d'un mouvement de crédits) prend le texte du
 * moment de l'action.
 */
import { text, type ContentDef } from './content.defs.js';

const a = (key: string, label: string, def: string, opts: { vars?: string[]; path?: string; max?: number; multiline?: boolean } = {}): ContentDef =>
  text(key, 'api', label, def, { max: opts.max ?? Math.max(120, Math.ceil((def.length * 2) / 10) * 10), public: false, ...(opts.vars ? { vars: opts.vars } : {}), ...(opts.path ? { path: opts.path } : {}), ...(opts.multiline || def.length > 80 ? { multiline: true } : {}) });

export const API_DEFS: ContentDef[] = [
  // Confirmations renvoyées au site
  a('api.compte.code_envoye', 'Mot de passe oublié / code : confirmation (même réponse pour toute adresse)', 'Si l’adresse est valide, un code vient d’être envoyé par email.', { path: '/mot-de-passe-oublie' }),
  a('api.compte.mot_de_passe_modifie', 'Mot de passe modifié : confirmation', 'Mot de passe modifié. Vous pouvez vous connecter.', { path: '/mot-de-passe-oublie' }),
  a('api.compte.invitation_envoyee', 'Structures : réponse après une invitation (ne jamais dire si l’adresse a un compte)', 'Invitation envoyée. La personne a 7 jours pour l’accepter.', { path: '/espace/profil' }),
  a('api.compte.verification_pro_envoyee', 'Vérification professionnelle demandée : confirmation', 'Demande envoyée : l’équipe Wisal vérifie votre inscription.', { path: '/espace/profil' }),
  a('api.immo.signalement_recu', 'Signalement d’une annonce : remerciement', 'Merci, l’équipe Wisal va vérifier cette annonce.', { path: '/immo' }),
  a('api.newsletter.verifier', 'Lettre d’information : inscription à confirmer', 'Vérifiez votre boîte email pour confirmer votre inscription.', { path: '/media' }),
  a('api.newsletter.confirmee', 'Lettre d’information : inscription confirmée', 'Inscription confirmée. Merci !', { path: '/media' }),
  a('api.newsletter.desinscrit', 'Lettre d’information : désinscription', 'Vous êtes désinscrit(e).', { path: '/media' }),
  a('api.paiement.refuse_banque', 'Paiement refusé : motif affiché sur la page de résultat', 'Le paiement a été refusé par la banque.', { path: '/paiement/echec' }),
  // Désinscription des e-mails (page ouverte depuis un e-mail)
  a('api.desinscription.lien_invalide_titre', 'Désinscription des e-mails : titre si le lien est invalide', 'Lien invalide'),
  a('api.desinscription.lien_invalide_texte', 'Désinscription des e-mails : texte si le lien est invalide', 'Ce lien de désinscription est incomplet ou invalide.'),
  a('api.desinscription.titre', 'Désinscription des e-mails : titre de la page', 'Se désinscrire'),
  a('api.desinscription.texte', 'Désinscription des e-mails : explication ({email} = adresse)', 'Ne plus recevoir les e-mails non essentiels de Wisal.ma (alertes de recherche, résumés, newsletter, offres) à l’adresse {email} ? Les e-mails liés à votre compte (codes de connexion, commandes, reçus) continueront d’arriver.', { vars: ['email'] }),
  a('api.desinscription.bouton', 'Désinscription des e-mails : bouton', 'Confirmer la désinscription'),
  a('api.desinscription.confirmee_titre', 'Désinscription des e-mails : titre après confirmation', 'Désinscription confirmée'),
  a('api.desinscription.confirmee_texte', 'Désinscription des e-mails : texte après confirmation ({email} = adresse)', 'Vous ne recevrez plus d’e-mails non essentiels de Wisal.ma à l’adresse {email}.', { vars: ['email'] }),
  a('api.desinscription.edite_par', 'Désinscription des e-mails : pied de page ({editeur}, {ville})', 'édité par {editeur}, {ville}', { vars: ['editeur', 'ville'] }),
  a('api.desinscription.un_clic', 'Désinscription des e-mails : réponse au clic de la messagerie (un clic)', 'Désinscription en un clic'),
  // Export CSV des inscrits (organisateur)
  a('api.export.inscrits.prenom', 'Export des inscrits (CSV) : colonne prénom', 'Prénom', { path: '/espace/academy/organisateur' }),
  a('api.export.inscrits.nom', 'Export des inscrits (CSV) : colonne nom', 'Nom', { path: '/espace/academy/organisateur' }),
  a('api.export.inscrits.email', 'Export des inscrits (CSV) : colonne e-mail', 'Email', { path: '/espace/academy/organisateur' }),
  a('api.export.inscrits.telephone', 'Export des inscrits (CSV) : colonne téléphone', 'Téléphone', { path: '/espace/academy/organisateur' }),
  a('api.export.inscrits.statut', 'Export des inscrits (CSV) : colonne statut', 'Statut', { path: '/espace/academy/organisateur' }),
  a('api.export.inscrits.paye', 'Export des inscrits (CSV) : colonne paiement en ligne', 'Payé sur Wisal', { path: '/espace/academy/organisateur' }),
  a('api.export.inscrits.date', 'Export des inscrits (CSV) : colonne date d’inscription', 'Inscrit le', { path: '/espace/academy/organisateur' }),
  a('api.export.inscrits.message', 'Export des inscrits (CSV) : colonne message', 'Message', { path: '/espace/academy/organisateur' }),
  a('api.export.oui', 'Export (CSV) : oui', 'Oui'),
  a('api.export.non', 'Export (CSV) : non', 'Non'),
  // Comparateur d'équipement
  a('api.comparateur.marque', 'Comparateur d’équipement : ligne marque', 'Marque', { path: '/equip/comparer' }),
  a('api.comparateur.etat', 'Comparateur d’équipement : ligne état', 'État', { path: '/equip/comparer' }),
  a('api.comparateur.garantie', 'Comparateur d’équipement : ligne garantie', 'Garantie', { path: '/equip/comparer' }),
  a('api.comparateur.garantie_mois', 'Comparateur d’équipement : durée de garantie', '{mois} mois', { vars: ['mois'], path: '/equip/comparer' }),
  a('api.comparateur.prix', 'Comparateur d’équipement : ligne prix', 'Prix', { path: '/equip/comparer' }),
  // Notes enregistrées
  a('api.credits.note_cv', 'Crédits : note d’un CV débloqué ({profil} = titre du profil)', 'CV débloqué : {profil}', { vars: ['profil'], path: '/espace/credits' }),
  a('api.credits.note_pack', 'Crédits : note d’un pack payé ({pack} = nom du pack)', 'Pack {pack} payé par carte', { vars: ['pack'], path: '/espace/credits' }),
  a('api.credits.note_pack_rembourse', 'Crédits : note de reprise d’un pack remboursé ({pack} = nom du pack)', 'Pack {pack} remboursé : crédits non utilisés repris', { vars: ['pack'], path: '/espace/credits' }),
  a('api.commande.annulee_wisal', 'Commande : motif d’annulation par l’équipe (sans motif saisi)', 'Annulée par Wisal', { path: '/espace/commandes' }),
  a('api.commande.paiement_recu', 'Reçu PDF : mode de paiement (paiement à la livraison encaissé)', 'à la livraison — encaissé'),
  a('api.commande.paiement_livraison', 'Reçu PDF : mode de paiement (à la livraison)', 'à la livraison'),
  a('api.commande.paiement_carte_paye', 'Reçu PDF : mode de paiement (carte payée)', 'carte bancaire (CMI) — payé'),
  a('api.commande.paiement_carte_attente', 'Reçu PDF : mode de paiement (carte en attente)', 'carte bancaire (CMI) — en attente'),
  // Estimation de cession
  a('api.cession.repreneur_anonyme', 'Demande d’accès à un dossier : nom affiché au cédant sans l’accord du repreneur', 'Repreneur (nom non communiqué)', { path: '/espace/cessions/demandes' }),
  a('api.estimation.murs', 'Estimation d’un cabinet : note si les murs sont en propriété', 'Les murs sont estimés séparément (voir la rubrique Immo).', { path: '/transfer/estimation' }),
  a('api.estimation.avertissement', 'Estimation d’un cabinet : avertissement', 'Fourchette indicative calculée à partir de ratios du marché. Elle ne remplace pas l’expertise d’un professionnel (expert-comptable, évaluateur).', { path: '/transfer/estimation' }),
  a('api.une.note_achat', 'À la une : note d’une mise en avant achetée en ligne', 'Achat en ligne : {formule} (paiement {reference})', { vars: ['formule', 'reference'] }),
  a('api.demande.titre_rubrique', 'Mes demandes : titre d’une demande sans type connu ({rubrique})', 'Demande {rubrique}', { vars: ['rubrique'], path: '/espace/demandes' }),
  a('api.limite.tentatives', 'Trop de tentatives (commandes Fournitures)', 'Trop de tentatives. Réessayez plus tard.'),
  a('api.limite.requetes', 'Trop de requêtes (mises en avant)', 'Trop de requêtes.'),
  a('api.limite.renvois', 'Trop de renvois d’e-mail', 'Trop de renvois. Réessayez dans quelques minutes.'),
  // Auteur par défaut des articles
  a('api.media.redaction', 'Actualités : nom de l’auteur quand l’article n’a pas d’auteur', 'Rédaction Wisal', { path: '/media' }),
];
