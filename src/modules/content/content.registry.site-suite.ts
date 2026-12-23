/**
 * Dictionnaire : textes ajoutés au site le 23/12/2026 (lot F1 : dossier de cession, panier, pannes, champs vidés, profil candidat).
 * Écrits à la main, séparés de content.registry.site.ts qui est généré ; même texte par défaut que le site.
 */
import { text, type ContentDef } from './content.defs.js';

export const SITE_SUITE_DEFS: ContentDef[] = [
  text('site.cession.ajouter_des_documents', 'fiches', 'Cession : « Ajouter des documents »', 'Ajouter des documents', { max: 120, path: '/transfer/dossier' }),
  text('site.cession.choisir_des_documents', 'fiches', 'Cession : « Choisir des documents à ajouter au dossier »', 'Choisir des documents à ajouter au dossier', { max: 120, path: '/transfer/dossier' }),
  text('site.cession.documents_formats', 'fiches', 'Cession : « PDF, image (JPG, PNG, WebP), Word (.docx) ou Excel (.xlsx), {max}… »', 'PDF, image (JPG, PNG, WebP), Word (.docx) ou Excel (.xlsx), {max} Mo maximum par fichier. Ils sont ouverts aux repreneurs que vous avez approuvés.', { max: 300, multiline: true, vars: ['max'], path: '/transfer/dossier' }),
  text('site.cession.document_format_refuse', 'fiches', 'Cession : « Format non accepté : PDF, image (JPG, PNG, WebP), Word (.docx) ou… »', 'Format non accepté : PDF, image (JPG, PNG, WebP), Word (.docx) ou Excel (.xlsx).', { max: 120, path: '/transfer/dossier' }),
  text('site.cession.document_trop_lourd', 'fiches', 'Cession : « Fichier trop lourd ({max} Mo maximum). »', 'Fichier trop lourd ({max} Mo maximum).', { max: 120, vars: ['max'], path: '/transfer/dossier' }),
  text('site.cession.envoi_en_cours', 'fiches', 'Cession : « Envoi… »', 'Envoi…', { max: 120, path: '/transfer/dossier' }),
  text('site.cession.ignorer', 'fiches', 'Cession : « Ignorer »', 'Ignorer', { max: 120, path: '/transfer/dossier' }),
  text('site.cession.aucun_document_cedant', 'fiches', 'Cession : « Aucun document pour l’instant. Ajoutez par exemple vos bilans, vo… »', 'Aucun document pour l’instant. Ajoutez par exemple vos bilans, votre bail et la liste du matériel.', { max: 120, path: '/transfer/dossier' }),
  text('site.cession.supprimer_nom', 'fiches', 'Cession : « Supprimer {nom} »', 'Supprimer {nom}', { max: 120, vars: ['nom'], path: '/transfer/dossier' }),
  text('site.cession.supprimer_ce_document', 'fiches', 'Cession : « Supprimer ce document ? »', 'Supprimer ce document ?', { max: 120, path: '/transfer/dossier' }),
  text('site.cession.supprimer_document_texte', 'fiches', 'Cession : « « {nom} » sera retiré du dossier et ne pourra plus être ouvert pa… »', '« {nom} » sera retiré du dossier et ne pourra plus être ouvert par les repreneurs. Cette action est définitive.', { max: 230, multiline: true, vars: ['nom'], path: '/transfer/dossier' }),
  text('site.cession.document_supprime', 'fiches', 'Cession : « Document supprimé. »', 'Document supprimé.', { max: 120, path: '/transfer/dossier' }),
  text('site.immo.l_equipe_wisal_a_recu_votre_demande', 'fiches', 'Fiche Immobilier : « L’équipe Wisal a reçu votre demande : un conseiller vous rappelle… »', 'L’équipe Wisal a reçu votre demande : un conseiller vous rappelle sous 2 heures ouvrées.', { max: 120, path: '/immo' }),
  text('site.fournitures.panier_visiteur_en_attente', 'fiches', 'Fournitures : « Les articles choisis avant votre connexion ne sont pas encore dan… »', 'Les articles choisis avant votre connexion ne sont pas encore dans ce panier. Ils sont gardés : nouvel essai automatique dans un instant.', { max: 280, multiline: true, path: '/supply' }),
  text('site.fournitures.annulation_remboursement', 'fiches', 'Fournitures : « Votre paiement vous sera remboursé : l’équipe Wisal s’en occupe. »', 'Votre paiement vous sera remboursé : l’équipe Wisal s’en occupe.', { max: 120, path: '/supply' }),
  text('site.commun.champs_non_effaces', 'fiches', 'Commun au site : « Ces champs n’ont pas pu être vidés, leur ancienne valeur reste en… »', 'Ces champs n’ont pas pu être vidés, leur ancienne valeur reste enregistrée : {champs}. Écrivez à l’équipe Wisal pour les retirer.', { max: 260, multiline: true, vars: ['champs'] }),
  text('site.commun.photo_annonce_en_verification', 'fiches', 'Commun au site : « Photo ajoutée : l’équipe Wisal vérifie l’annonce avant de la reme… »', 'Photo ajoutée : l’équipe Wisal vérifie l’annonce avant de la remettre en ligne.', { max: 120 }),
  text('vide.indisponible.titre', 'empty', 'Liste indisponible (panne momentanée) : « Ces informations sont momentanément indisponibles »', 'Ces informations sont momentanément indisponibles', { max: 120 }),
  text('vide.indisponible.texte', 'empty', 'Liste indisponible (panne momentanée) : « Un incident momentané nous empêche de les afficher. Réessayez dan… »', 'Un incident momentané nous empêche de les afficher. Réessayez dans quelques instants.', { max: 120 }),
  text('form.candidature.pdf_ou_word_docx_max_mo', 'forms', 'Candidature à une offre d’emploi : « PDF ou Word (.docx), {max} Mo maximum »', 'PDF ou Word (.docx), {max} Mo maximum', { max: 120, vars: ['max'], path: '/career' }),
  text('form.immo.position_sur_la_carte', 'forms', 'Dépôt d’annonce Immobilier : « Position sur la carte »', 'Position sur la carte', { max: 120, path: '/immo/publier' }),
  text('espace.formation.voir_les_sessions_a_annuler', 'espace', 'Formation (organisateur) : « Voir les sessions à annuler »', 'Voir les sessions à annuler', { max: 120, path: '/espace/academy' }),
  text('espace.demandes.fermer', 'espace', 'Demandes d’accès au dossier : « Fermer l’accès »', 'Fermer l’accès', { max: 120, path: '/espace/cessions/demandes' }),
  text('espace.demandes.fermer_question', 'espace', 'Demandes d’accès au dossier : « Fermer l’accès au dossier ? »', 'Fermer l’accès au dossier ?', { max: 120, path: '/espace/cessions/demandes' }),
  text('espace.demandes.fermer_texte', 'espace', 'Demandes d’accès au dossier : « {nom} ne pourra plus ouvrir vos documents. Cette personne est pré… »', '{nom} ne pourra plus ouvrir vos documents. Cette personne est prévenue et ne pourra pas refaire de demande pour cette annonce.', { max: 260, multiline: true, vars: ['nom'], path: '/espace/cessions/demandes' }),
  text('espace.demandes.fermer_ok', 'espace', 'Demandes d’accès au dossier : « Accès fermé : le repreneur est prévenu. »', 'Accès fermé : le repreneur est prévenu.', { max: 120, path: '/espace/cessions/demandes' }),
  text('espace.emploi.visibilite_candidatures_seulement', 'espace', 'Emploi (candidat et recruteur) : « Seuls les recruteurs à qui vous postulez, ou qui ont déjà débloqu… »', 'Seuls les recruteurs à qui vous postulez, ou qui ont déjà débloqué votre profil, voient votre profil et votre CV.', { max: 150, path: '/espace/career' }),
  // Lot F2 (23/12/2026)
  text('site.cession.dossier_suspendu', 'fiches', 'Cession (repreneur) : « Dossier suspendu »', 'Dossier suspendu', { max: 120 }),
  text('site.cession.dossier_suspendu_texte', 'fiches', 'Cession (repreneur) : « Cette cession n’est pas en ligne pour le moment. Votre accès rep… »', 'Cette cession n’est pas en ligne pour le moment. Votre accès reprendra tout seul à sa remise en ligne.', { max: 120 }),
  text('site.cession.acces_ferme', 'fiches', 'Cession (repreneur) : « Accès au dossier fermé »', 'Accès au dossier fermé', { max: 120 }),
  text('site.cession.acces_ferme_texte', 'fiches', 'Cession (repreneur) : « Votre demande n’a pas été retenue, ou votre accès a été fermé. É… »', 'Votre demande n’a pas été retenue, ou votre accès a été fermé. Écrivez à l’équipe Wisal pour toute question.', { max: 120 }),
  text('site.formation.partage_coordonnees', 'fiches', 'Formation (inscription) : « En vous inscrivant, vos nom, e-mail et téléphone sont transmis à… »', 'En vous inscrivant, vos nom, e-mail et téléphone sont transmis à {organisme}, pour gérer votre participation à cette formation. {organisme} voit seulement votre nom tant que votre inscription n’est pas confirmée.', { max: 400, multiline: true, vars: ['organisme'] }),
  text('site.formation.partage_coordonnees_publicite', 'fiches', 'Formation (inscription) : « {organisme} ne peut pas s’en servir pour de la publicité sans vo… »', '{organisme} ne peut pas s’en servir pour de la publicité sans votre accord séparé.', { max: 120, vars: ['organisme'] }),
  text('site.commun.video_illisible', 'fiches', 'Commun au site : « Cette vidéo ne peut pas être lue pour le moment. »', 'Cette vidéo ne peut pas être lue pour le moment.', { max: 120 }),
  text('site.fournitures.remboursement_en_cours', 'fiches', 'Fournitures (commande annulée) : « Remboursement en cours »', 'Remboursement en cours', { max: 120 }),
  text('espace.formation.coordonnees_apres_confirmation', 'espace', 'Formation (organisateur) : « Coordonnées visibles une fois l’inscription confirmée. »', 'Coordonnées visibles une fois l’inscription confirmée.', { max: 120 }),
  text('espace.emploi.coordonnees_retirees', 'espace', 'Emploi (recruteur) : « Coordonnées retirées : elles ne sont plus visibles après le retr… »', 'Coordonnées retirées : elles ne sont plus visibles après le retrait d’une candidature.', { max: 120 }),
  text('espace.demandes.rouvrir', 'espace', 'Demandes d’accès au dossier : « Rouvrir l’accès »', 'Rouvrir l’accès', { max: 120 }),
  text('espace.demandes.rouvrir_ok', 'espace', 'Demandes d’accès au dossier : « Accès rouvert : le repreneur est prévenu. »', 'Accès rouvert : le repreneur est prévenu.', { max: 120 }),
  text('espace.demandes.acces_ferme', 'espace', 'Demandes d’accès au dossier : « Accès fermé »', 'Accès fermé', { max: 120 }),
];
