/**
 * Dictionnaire, lot 4 (« rien en dur », 19/12/2026) : textes des historiques visibles par l'utilisateur (suivi d'un projet
 * Aménagement / Travaux dans « Mes projets », historique d'une commande Fournitures). Avant ce lot, la phrase était
 * écrite en base au moment de l'évènement ; désormais la base garde la clé et les variables (`message_key`,
 * `message_vars`) et l'API compose le texte à la lecture : une modification dans l'admin vaut aussi pour l'historique
 * passé. Une note saisie par l'équipe (motif, précision) reste une donnée et s'affiche telle quelle.
 */
import { text, type ContentDef } from './content.defs.js';

const PROJET = '/espace/projets';
const COMMANDE = '/espace/commandes';
const h = (key: string, label: string, def: string, path: string, vars?: string[]): ContentDef =>
  text(key, 'history', label, def, { max: 200, path, public: false, ...(vars ? { vars } : {}) });

export const HISTORY_DEFS: ContentDef[] = [
  h('historique.projet.recue', 'Projet : demande reçue', 'Demande reçue par l’équipe Wisal.', PROJET),
  h('historique.projet.transmise_un', 'Projet : demande transmise à un professionnel', 'Votre projet a été présenté à un professionnel. Il ne voit vos coordonnées qu’avec votre accord.', PROJET),
  h('historique.projet.transmise_plusieurs', 'Projet : demande transmise à plusieurs professionnels', 'Votre projet a été présenté à {nombre} professionnels. Ils ne voient vos coordonnées qu’avec votre accord.', PROJET, ['nombre']),
  h('historique.projet.devis_recu', 'Projet : devis reçu', 'Un professionnel vous a envoyé un devis.', PROJET),
  h('historique.projet.en_cours', 'Projet : en cours de réalisation', 'Votre projet est en cours de réalisation.', PROJET),
  h('historique.projet.termine', 'Projet : terminé', 'Projet terminé.', PROJET),
  h('historique.projet.cloturee', 'Projet : clôturé par l’équipe', 'Demande clôturée par l’équipe Wisal.', PROJET),
  h('historique.projet.annulee', 'Projet : annulé par le praticien', 'Demande annulée par vos soins.', PROJET),
  h('historique.commande.creee_carte', 'Commande : créée, paiement par carte attendu', 'Commande créée, en attente du paiement par carte', COMMANDE),
  h('historique.commande.creee_livraison', 'Commande : créée, paiement à la livraison', 'Commande créée, paiement à la livraison', COMMANDE),
  h('historique.commande.annulee_client', 'Commande : annulée par le client (sans motif)', 'Annulée par le client', COMMANDE),
  h('historique.commande.carte_acceptee', 'Commande : paiement par carte accepté', 'Paiement par carte accepté', COMMANDE),
  h('historique.commande.paiement_expire', 'Commande : paiement non finalisé à temps', 'Paiement non finalisé dans le délai', COMMANDE),
  h('historique.commande.paiement_invalide', 'Commande : paiement invalide', 'Paiement invalide', COMMANDE),
  h('historique.commande.paiement_refuse', 'Commande : paiement refusé par la banque', 'Paiement refusé par la banque', COMMANDE),
  h('historique.commande.remise_en_stock', 'Commande : retour reçu, articles remis en stock par l’équipe', 'Retour reçu et contrôlé', COMMANDE),
  h('historique.commande.rembourse', 'Commande : remboursement effectué', 'Remboursement effectué', COMMANDE),
];

/** Évènement d'historique : texte du dictionnaire (clé + variables), sinon note saisie. */
export type HistoryMessage = { key: string; vars?: Record<string, string | number> };
