/** Dictionnaire : notifications de suivi des demandes et des devis (27/12/2026). */
import { text, type ContentDef } from './content.defs.js';

const n = (name: string, label: string, title: string, body: string, vars: string[] = []): ContentDef[] => [
  text(`notif.${name}.titre`, 'notifications', `${label} — titre`, title, { max: 200, ...(title.includes('{reference}') ? { vars: ['reference'] } : {}) }),
  text(`notif.${name}.texte`, 'notifications', `${label} — texte`, body, { max: 500, multiline: true, ...(vars.length ? { vars } : {}) }),
];
const h = (key: string, label: string, def: string, vars: string[] = []): ContentDef => text(key, 'history', label, def, { max: 200, public: false, ...(vars.length ? { vars } : {}) });

export const CRM_SUIVI_DEFS: ContentDef[] = [
  ...n('projet_devis_equipe', 'Aménagement et travaux : devis reçu (au responsable, sinon à l’équipe)', 'Devis reçu : {reference}', '{professionnel} : {montant}.', ['professionnel', 'montant']),
  ...n('projet_refus_equipe', 'Aménagement et travaux : demande déclinée par un professionnel (au responsable, sinon à l’équipe)', 'Demande déclinée : {reference}', '{professionnel} ne donne pas suite. Motif : {motif}', ['professionnel', 'motif']),
  ...n('projet_choix_equipe', 'Aménagement et travaux : proposition retenue par le praticien (au responsable, sinon à l’équipe)', 'Proposition retenue : {reference}', 'Le praticien retient {professionnel} ({montant}).', ['professionnel', 'montant']),
  ...n('projet_choisi_pro', 'Aménagement et travaux : proposition retenue (au professionnel)', 'Votre proposition est retenue : {reference}', 'Le praticien a retenu votre proposition. Ses coordonnées ne sont visibles qu’avec son accord.'),
  ...n('projet_choix_change_pro', 'Aménagement et travaux : le praticien retient une autre proposition (au professionnel retenu avant)', 'Choix modifié : {reference}', 'Le praticien a changé d’avis et retient une autre proposition.'),
  ...n('projet_reopened', 'Aménagement et travaux : demande rouverte par l’équipe (au praticien)', 'Votre demande est rouverte', 'L’équipe Wisal a rouvert votre demande. Vos coordonnées restent fermées aux professionnels, sauf à celui que vous avez retenu et accepté : acceptez de nouveau les autres si vous le souhaitez.'),
  ...n('projet_rouvert_pro', 'Aménagement et travaux : demande rouverte par l’équipe (aux professionnels sollicités)', 'Demande rouverte : {reference}', 'L’équipe Wisal a rouvert cette demande. Les coordonnées du praticien ne sont visibles qu’avec son accord.'),
  ...n('lead_rappel', 'Demandes : rappel daté arrivé à échéance (au responsable, sinon à l’équipe ; texte remplacé par la note du rappel)', 'Rappel : {reference}', 'Vous avez prévu de reprendre cette demande.'),
  h('historique.projet.choix', 'Projet : proposition retenue par le praticien', 'Proposition retenue : {professionnel}.', ['professionnel']),
  h('historique.projet.rouverte', 'Projet : demande rouverte par l’équipe', 'Demande rouverte par l’équipe Wisal.'),
  h('historique.crm.devis', 'CRM : devis reçu', 'Devis reçu : {professionnel}, {montant}, délai {delai}.', ['professionnel', 'montant', 'delai']),
  h('historique.crm.refus', 'CRM : demande déclinée', '{professionnel} ne donne pas suite. Motif : {motif}', ['professionnel', 'motif']),
  h('historique.crm.choix', 'CRM : proposition retenue', 'Proposition retenue par le praticien : {professionnel}, {montant}.', ['professionnel', 'montant']),
  h('historique.crm.choix_equipe', 'CRM : proposition retenue par un client sans compte, enregistrée par l’équipe (suivie de la note)', 'Choix du praticien enregistré par l’équipe : {professionnel}, {montant}.', ['professionnel', 'montant']),
  h('historique.crm.rouverte', 'CRM : demande du praticien rouverte par l’équipe', 'Demande du praticien rouverte.'),
  h('historique.crm.relance_close', 'CRM : relance, la demande du praticien reste close', 'Fiche relancée pour l’équipe. La demande du praticien est toujours close.'),
  h('historique.crm.accord_expire', 'CRM : accord d’avant la clôture, à redemander', 'Demande rouverte : accord à redemander pour {professionnel}.', ['professionnel']),
  h('historique.crm.annulee', 'CRM : demande annulée par le praticien', 'Le praticien a annulé sa demande.'),
  h('historique.crm.rappel', 'CRM : rappel posé', 'Rappel prévu le {date}.', ['date']),
  h('historique.crm.rappel_retire', 'CRM : rappel retiré', 'Rappel retiré.'),
  h('historique.crm.priorite_haute', 'CRM : priorité haute', 'Priorité haute.'),
  h('historique.crm.priorite_normale', 'CRM : priorité normale', 'Priorité normale.'),
  h('historique.crm.semaines', 'CRM : délai d’un devis', '{nombre} semaine(s)', ['nombre']),
  h('historique.crm.non_indique', 'CRM : montant ou délai absent d’un devis', 'non indiqué'),
  text('api.demande.duree_annees', 'api', 'Mes demandes : durée d’un financement en années', '{duree} ({mois} mois)', { max: 60, public: false, vars: ['duree', 'mois'], path: '/espace/demandes' }),
  text('api.demande.duree_mois', 'api', 'Mes demandes : durée d’un financement', '{nombre} mois', { max: 60, public: false, vars: ['nombre'], path: '/espace/demandes' }),
];
