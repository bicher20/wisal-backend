import { text, type ContentDef } from './content.defs.js';

/**
 * Textes de l'identité de l'éditeur et du contact (décision du 21/12/2026, agent JURIDIQUE-CONTACT) : ligne légale des
 * PDF et du pied des e-mails (API), contact, bouton WhatsApp et mentions de paiement (site). Les valeurs (raison
 * sociale, RC, téléphone…) viennent des réglages « Société et contact » ; ici seulement les phrases autour.
 */
export const JURIDIQUE_DEFS: ContentDef[] = [
  // ------------------------------------------------------------ API : ligne légale (reçus, devis, pied des e-mails)
  text('societe.ligne_legale', 'documents', 'Ligne légale de l’éditeur (reçus, devis, pied des e-mails) : raison sociale, forme, capital, RC', '{nom}, {forme} au capital de {capital} MAD · RC {ville_rc} n° {rc}', { max: 200, vars: ['nom', 'forme', 'capital', 'ville_rc', 'rc'], public: false }),
  text('societe.ice', 'documents', 'Ligne légale : ICE (affiché seulement s’il est renseigné dans Paramètres › Société et contact)', 'ICE {ice}', { max: 60, vars: ['ice'], public: false }),
  text('societe.if', 'documents', 'Ligne légale : identifiant fiscal (affiché seulement s’il est renseigné)', 'IF {if}', { max: 60, vars: ['if'], public: false }),
  text('societe.siege', 'documents', 'Ligne légale : siège social', 'Siège : {siege}', { max: 300, vars: ['siege'], public: false }),

  // ------------------------------------------------------------ Site : pied de page (contact)
  text('footer.contact_titre', 'footer', 'Pied de page : titre du bloc contact (téléphone, WhatsApp, e-mail réglés dans Paramètres › Société et contact)', 'Nous contacter', { max: 40 }),
  text('footer.whatsapp', 'footer', 'Pied de page : lien WhatsApp', 'WhatsApp', { max: 40 }),
  text('footer.horaires', 'footer', 'Pied de page : horaires de l’équipe ({horaires} = Paramètres › Société et contact)', 'Équipe disponible {horaires}', { max: 120, vars: ['horaires'] }),

  // ------------------------------------------------------------ Site : bouton WhatsApp et paiement sur demande
  text('site.whatsapp.bouton', 'fiches', 'Bouton WhatsApp flottant : nom lu par les lecteurs d’écran et info-bulle', 'Écrire à l’équipe Wisal sur WhatsApp', { max: 80 }),
  text('site.paiement.virement_titre', 'fiches', 'Paiement : début de la mention « virement sur demande » (crédits, panier, formations, échec de paiement)', 'Paiement par virement :', { max: 60 }),
  text('site.paiement.virement_sur_demande', 'fiches', 'Paiement : coordonnées bancaires sur demande ({societe} = raison sociale)', 'les coordonnées bancaires vous sont communiquées uniquement sur demande, par e-mail ou par téléphone. Wisal ne vous demandera jamais de payer sur un compte au nom d’une autre société que {societe}.', { max: 400, multiline: true, vars: ['societe'] }),
  text('site.paiement.payer_whatsapp', 'fiches', 'Paiement : bouton WhatsApp (pages de paiement et de commande)', 'Payer ou poser une question via WhatsApp', { max: 80 }),
  text('site.paiement.horaires_equipe', 'fiches', 'Paiement : horaires de l’équipe ({horaires})', 'Équipe disponible {horaires}.', { max: 120, vars: ['horaires'] }),
  text('site.fournitures.objet_paiement', 'fiches', 'Message WhatsApp du panier : ce qui est réglé ({total})', 'ma commande de fournitures ({total} TTC)', { max: 120, vars: ['total'], path: '/supply/panier' }),
  text('site.formation.objet_paiement', 'fiches', 'Message WhatsApp d’une formation payante : ce qui est réglé ({titre})', 'la formation « {titre} »', { max: 120, vars: ['titre'] }),
  text('espace.credits.objet_paiement', 'espace', 'Message WhatsApp des crédits : pack choisi ({label}, {credits}, {prix})', 'le pack {label} ({credits} crédits{prix})', { max: 120, vars: ['label', 'credits', 'prix'], path: '/espace/credits' }),
  // Bouton Panier (Fournitures) : précision lue par les lecteurs d'écran après « Panier » (axe : nom = texte visible + précision)
  text('site.fournitures.panier_lecteur_n', 'fiches', 'Bouton Panier : nombre d’articles lu par les lecteurs d’écran (plusieurs)', '({n} articles)', { max: 40, vars: ['n'], path: '/supply' }),
  text('site.fournitures.panier_lecteur_1', 'fiches', 'Bouton Panier : nombre d’articles lu par les lecteurs d’écran (un)', '({n} article)', { max: 40, vars: ['n'], path: '/supply' }),
  text('site.fournitures.panier_lecteur_vide', 'fiches', 'Bouton Panier : panier vide (lecteurs d’écran)', '(vide)', { max: 40, path: '/supply' }),
  text('espace.credits.objet_paiement_general', 'espace', 'Message WhatsApp des crédits : aucun pack choisi', 'un pack de crédits', { max: 80, path: '/espace/credits' }),
];
