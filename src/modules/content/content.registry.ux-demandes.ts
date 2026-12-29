/** Dictionnaire : suivi d'une demande, délai de rappel, demande d'aménagement et financement (lot « demandes », 27/12/2026). */
import { text, type ContentDef } from './content.defs.js';

const DEMANDES = '/espace/demandes';
const PROJET = '/design/projet';
const FINANCE = '/finance';
const FINANCE_DEMANDE = '/finance/demande';
const e = (key: string, def: string, vars: string[] = [], max = 160): ContentDef => text(key, 'espace', `Suivi d’une demande : « ${def.slice(0, 80)} »`, def, { max, multiline: max > 160, path: DEMANDES, ...(vars.length ? { vars } : {}) });
const p = (key: string, def: string, max = 160): ContentDef => text(key, 'forms', `Demande d’aménagement ou de devis : « ${def.slice(0, 80)} »`, def, { max, multiline: max > 160, path: PROJET });
const f = (key: string, def: string, path = FINANCE, vars: string[] = [], max = 160): ContentDef => text(key, 'fiches', `Financement : « ${def.slice(0, 80)} »`, def, { max, multiline: max > 160, path, ...(vars.length ? { vars } : {}) });
/** Morceaux de la phrase `{rappel}`, composée par l'API avec le réglage du délai de rappel. */
const r = (key: string, label: string, def: string, vars: string[] = []): ContentDef => text(key, 'api', `Délai de rappel : ${label}`, def, { max: 120, public: false, help: 'Le délai et les horaires viennent de Paramètres → CRM.', ...(vars.length ? { vars } : {}) });

export const UX_DEMANDES_DEFS: ContentDef[] = [
  r('rappel.phrase', 'phrase entière, insérée par {rappel}', 'sous {duree} ({horaires})', ['duree', 'horaires']),
  r('rappel.court', 'délai seul, inséré par {rappel_court}', 'sous {duree}', ['duree']),
  r('rappel.plage', 'jours et heures', '{jours} de {debut} à {fin}', ['jours', 'debut', 'fin']),
  r('rappel.tous_les_jours', 'les sept jours', '7 j/7'),
  r('rappel.du_au', 'jours qui se suivent', 'du {premier} au {dernier}', ['premier', 'dernier']),
  r('rappel.feries', 'jours fériés', 'hors jours fériés'),
  text('rappel.sans_delai', 'fiches', 'Délai de rappel : remplace {rappel} quand le réglage ne peut pas être lu', 'dès que possible', { max: 60 }),

  // ------------------------------------------------------------ Suivi
  e('suivi.rappel_avant', 'Un conseiller vous rappelle avant le {date}.', ['date']),
  e('suivi.rappel_depasse', 'Vous deviez être rappelé avant le {date}. Vous attendez toujours ? Écrivez à l’équipe Wisal.', ['date'], 240),
  e('suivi.ecrire', 'Écrire à l’équipe Wisal'),
  e('suivi.offre_equipe', 'L’équipe Wisal a noté une offre. Son détail n’est pas affiché ici.'),
  e('suivi.voir_projet', 'Voir les propositions'),
  e('suivi.historique', 'Historique'),
  e('suivi.fait_le', 'Le {date}', ['date']),
  e('suivi.a_venir', 'À venir'),
  e('suivi.si_besoin', 'À venir, si un partenaire est utile'),
  e('suivi.en_attente', 'En attente de votre réponse'),
  e('suivi.pour', 'Pour : {noms}', ['noms'], 300),
  e('suivi.a', 'À : {noms}', ['noms'], 300),
  e('suivi.de', 'De : {noms}', ['noms'], 300),
  e('suivi.presentee', 'Projet présenté sans vos coordonnées à : {noms}', ['noms'], 300),
  e('suivi.retenue', 'Vous avez retenu la proposition de {nom}.', ['nom'], 200),
  e('suivi.annulee_client', 'Vous avez annulé cette demande.'),
  e('suivi.annulee_equipe', 'L’équipe Wisal a arrêté cette demande.'),
  e('suivi.accord_pastille', 'Votre accord est attendu'),
  e('suivi.garantie', 'Vos coordonnées, votre message et vos fichiers ne partent jamais sans votre accord, donné à chacun par son nom.', [], 240),
  e('suivi.vide_titre', 'Aucune demande pour l’instant'),
  e('suivi.vide_texte', 'Contactez une annonce, demandez un devis ou un financement : votre demande arrive ici. Voici ce qui se passe ensuite.', [], 240),
  e('suivi.fin', 'Clôturée ou annulée'),
  e('suivi.fin_texte', 'La demande est close quand elle aboutit. Vous ne voulez plus continuer ? Dites-le à votre conseiller.', [], 200),

  // ------------------------------------------------------------ Demande d'aménagement et de travaux
  p('form.projet.ensuite', 'Ce qui va se passer'),
  p('form.projet.ensuite_rappel', 'Un conseiller Wisal lit votre demande et vous rappelle {rappel}.', 200),
  p('form.projet.ensuite_sans_coordonnees', 'Wisal présente votre projet à des professionnels : ils lisent la ville, la surface, les fauteuils, le budget et les prestations voulues, pas vos coordonnées.', 240),
  p('form.projet.ensuite_accord', 'Vous acceptez ceux que vous voulez, un par un. Sans votre accord, vos coordonnées, votre message et vos fichiers ne partent pas.', 240),
  p('form.projet.local_cherche', 'Local pas encore trouvé : laissez vide ce que vous ne savez pas encore.'),
  p('form.projet.local_choisi', 'Votre local est choisi : ces chiffres permettent aux professionnels de vous faire une proposition juste.', 200),
  p('form.projet.pas_encore', 'Je ne sais pas encore'),
  text('espace.projets.fait_a_definir', 'espace', 'Aménagement et travaux : surface ou fauteuils, local pas encore trouvé', 'Pas encore défini', { max: 60, path: '/espace/projets' }),

  // ------------------------------------------------------------ Financement
  f('site.financement.duree_annees', 'Durée (années)'),
  f('site.financement.duree_souhaitee_annees', 'Durée souhaitée (années)'),
  f('site.financement.duree_souhaitee_annees_facultatif', 'Durée souhaitée (années, facultatif)', FINANCE_DEMANDE),
  f('site.financement.soit_mois', 'soit {n} mois', FINANCE, ['n']),
  f('site.financement.exemple_de_depart', 'Exemple de départ : réglez le montant et la durée de votre projet.'),
  f('site.financement.repris_simulation', 'Repris de votre simulation, à vérifier : {champs}.', FINANCE_DEMANDE, ['champs']),
  f('site.financement.repris_montant', 'montant', FINANCE_DEMANDE),
  f('site.financement.repris_duree', 'durée', FINANCE_DEMANDE),
  f('site.financement.repris_apport', 'apport', FINANCE_DEMANDE),
  f('site.financement.montant_manquant', 'Indiquez le montant à financer.', FINANCE_DEMANDE),
  f('site.financement.montant_exemple', 'Ex. : 300 000', FINANCE_DEMANDE),
  f('site.financement.ensuite', 'Rien n’est envoyé à une banque sans votre accord, donné partenaire par partenaire.', FINANCE_DEMANDE),
];
