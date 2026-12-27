/**
 * Catalogue des e-mails modifiables (« rien en dur », lot 3 du 19/12/2026).
 *
 * Chaque e-mail envoyé par Wisal est déclaré ici avec son texte par défaut (= texte envoyé jusqu'ici), ses variables
 * documentées (nom, signification, exemple) et, s'il en a un, son bouton (texte modifiable, lien fixé par le code).
 * L'équipe modifie l'objet, le préheader, le corps et le texte du bouton dans Contenus → E-mails automatiques ;
 * la table `email_templates` ne garde que les textes modifiés (supprimer la ligne = retour au texte par défaut).
 * Les automatisations (#55) ont leur propre catalogue (automations.catalog.ts) et sont ajoutées à la liste.
 *
 * Syntaxe des modèles : voir src/shared/email/render.ts.
 */
import { extraTemplateKey, RULES, templateKeyOf } from '../automations/automations.catalog.js';

export type EmailVarDef = {
  name: string;
  /** Ce que contient la variable, affiché dans l'éditeur. */
  label: string;
  /** Valeur d'exemple (aperçu). */
  sample: string;
  /** Doit figurer dans l'objet ou le texte (ex. le code d'un e-mail de code). */
  required?: boolean;
};

export const EMAIL_GROUPS = {
  account: 'Compte et sécurité',
  leads: 'Demandes (leads)',
  career: 'Emploi',
  academy: 'Formation',
  supply: 'Fournitures',
  lab: 'Laboratoires',
  designbuild: 'Aménagement et travaux',
  messages: 'Messages',
  alerts: 'Alertes et lettre d’information',
  team: 'Équipe Wisal',
  automations: 'Automatisations',
} as const;
export type EmailGroup = keyof typeof EMAIL_GROUPS;

export type EmailDef = {
  key: string;
  group: EmailGroup;
  label: string;
  /** Quand l'e-mail part, à qui. */
  when: string;
  audience: 'user' | 'team';
  vars: EmailVarDef[];
  subject: string;
  preheader?: string;
  body: string;
  /** Bouton : texte par défaut (modifiable) et lien (variables, fixé par le code). */
  button?: { label: string; url: string };
  /** Modèle des automatisations : corps nettoyé à chaque envoi, comme avant ce lot. */
  automation?: boolean;
};

// ------------------------------------------------------------------ Variables communes

const v = (name: string, label: string, sample: string, required = false): EmailVarDef => ({ name, label, sample, ...(required ? { required } : {}) });
const FIRST = v('firstName', 'Prénom du destinataire', 'Salma');
const CODE = v('code', 'Code à usage unique (obligatoire)', '482915', true);
const LINK = v('link', 'Lien du bouton (fixé par le code)', 'https://wisal.ma/espace/demandes');
const REF = v('reference', 'Référence de la demande', 'WSL-2612-0042');
const RUBRIC = v('rubric', 'Nom de la rubrique', 'Équipement');
const CALLBACK = v('callback', 'Date limite du rappel promis (réglage Paramètres → CRM) ; vide si aucun rappel n’est promis', 'lundi 28 décembre à 11:00');
const COURSE = v('course', 'Titre de la formation', 'Implantologie : les bases chirurgicales');
const WHERE = v('where', 'Date, ville et lieu de la session (ou « E-learning »)', 'samedi 16 janvier 2027 à 09:00 — Casablanca, Hôtel Atlas');
const PLURAL = v('plural', 'Non vide quand le nombre dépasse 1 (accords : {{#plural}}s{{/plural}})', '1');
const NOTE_PAYMENT = '{{#paidOnline}}Votre paiement par carte a bien été reçu par Wisal.ma : aucun autre règlement ne vous sera demandé pour cette inscription.{{/paidOnline}}{{^paidOnline}}Le règlement éventuel se fait directement auprès de l’organisateur, qui vous contactera.{{/paidOnline}}';

const DEFS: EmailDef[] = [
  // ------------------------------------------------------------------ Compte et sécurité
  {
    key: 'verify_email',
    group: 'account',
    label: 'Code de confirmation d’adresse',
    when: 'À l’inscription, pour confirmer l’adresse e-mail.',
    audience: 'user',
    vars: [FIRST, CODE],
    subject: '{{code}} est votre code de confirmation Wisal',
    preheader: 'Voici votre code pour confirmer votre adresse e-mail. Valable 10 minutes.',
    body: `<h1>Confirmez votre adresse e-mail</h1>
<p>Bonjour {{firstName}},</p>
<p>Voici votre code pour confirmer votre adresse e-mail :</p>
<p>{{code}}</p>
<p>Ce code est valable <strong>10 minutes</strong>. Ne le communiquez à personne : l’équipe Wisal ne vous le demandera jamais.</p>
<p class="note">Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.</p>`,
  },
  {
    key: 'reset_password',
    group: 'account',
    label: 'Code de réinitialisation du mot de passe',
    when: 'Mot de passe oublié : code pour en choisir un nouveau.',
    audience: 'user',
    vars: [FIRST, CODE],
    subject: '{{code}} est votre code de réinitialisation Wisal',
    preheader: 'Voici votre code pour choisir un nouveau mot de passe. Valable 10 minutes.',
    body: `<h1>Choisissez un nouveau mot de passe</h1>
<p>Bonjour {{firstName}},</p>
<p>Voici votre code pour choisir un nouveau mot de passe :</p>
<p>{{code}}</p>
<p>Ce code est valable <strong>10 minutes</strong>. Ne le communiquez à personne : l’équipe Wisal ne vous le demandera jamais.</p>
<p class="note">Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.</p>`,
  },
  {
    key: 'login_otp',
    group: 'account',
    label: 'Code de connexion (nouvel appareil, après le mot de passe)',
    when: 'Connexion depuis un appareil inconnu.',
    audience: 'user',
    vars: [FIRST, CODE],
    subject: '{{code}} est votre code de connexion Wisal',
    preheader: 'Code de connexion pour un nouvel appareil. Valable 10 minutes.',
    body: `<h1>Connexion depuis un nouvel appareil</h1>
<p>Bonjour {{firstName}},</p>
<p>Une connexion à votre compte est demandée depuis un appareil que nous ne connaissons pas. Voici votre code :</p>
<p>{{code}}</p>
<p>Ce code est valable <strong>10 minutes</strong>.</p>
<p class="note">Ce n’est pas vous ? Ne communiquez pas ce code et changez votre mot de passe.</p>`,
  },
  {
    key: 'login_code',
    group: 'account',
    label: 'Code de connexion sans mot de passe (« Recevoir un code par e-mail »)',
    when: 'Connexion par code demandée depuis la page de connexion.',
    audience: 'user',
    vars: [FIRST, CODE],
    subject: '{{code}} est votre code de connexion Wisal',
    preheader: 'Votre code pour vous connecter à Wisal.ma. Valable 10 minutes.',
    body: `<h1>Votre code de connexion</h1>
<p>Bonjour {{firstName}},</p>
<p>Saisissez ce code pour vous connecter à Wisal.ma sans mot de passe :</p>
<p>{{code}}</p>
<p>Il est valable <strong>10 minutes</strong> et ne sert qu’une fois. Ne le communiquez à personne : l’équipe Wisal ne vous le demandera jamais.</p>
<p class="note">Vous n’avez rien demandé ? Ignorez cet e-mail : personne ne peut se connecter sans ce code.</p>`,
  },
  {
    key: 'otp_blocked',
    group: 'account',
    label: 'Codes bloqués pour la journée',
    when: 'À la place d’un code, après 20 codes erronés en 24 heures pour le même usage.',
    audience: 'user',
    vars: [FIRST, v('link', 'Lien de la page Contact (fixé par le code)', 'https://wisal.ma/contact')],
    subject: 'Vos codes Wisal sont bloqués pour quelques heures',
    body: '<p>Bonjour {{firstName}},</p><p>Un code vient d’être demandé pour votre compte. Trop de codes erronés ont été saisis depuis 24 heures : par sécurité, aucun code n’est accepté pour le moment.</p><p>Réessayez demain, ou écrivez à l’équipe Wisal si c’est urgent.</p><p>{{bouton}}</p><p>Si ces demandes ne viennent pas de vous, votre compte reste protégé : vous n’avez rien à faire.</p>',
    button: { label: 'Contacter l’équipe Wisal', url: '{{link}}' },
  },
  {
    key: 'staff_invite',
    group: 'account',
    label: 'Invitation d’un membre de l’équipe',
    when: 'Un administrateur invite une personne dans l’équipe Wisal.',
    audience: 'user',
    vars: [FIRST, CODE, v('link', 'Lien de la page « Mot de passe oublié » du site (fixé par le code)', 'https://wisal.ma/mot-de-passe-oublie'), v('adminUrl', 'Adresse de l’administration, où se connecter ensuite', 'https://admin.wisal.ma')],
    subject: 'Invitation à rejoindre l’équipe Wisal',
    body: `<p>Bonjour {{firstName}},</p><p>Vous êtes invité(e) à rejoindre l’équipe Wisal. Choisissez votre mot de passe avec ce code (valable 10 minutes, un nouveau code peut être demandé depuis la page) :</p><p>{{code}}</p><p>{{bouton}}</p><p>Connectez-vous ensuite à l’administration, <a href="{{adminUrl}}">{{adminUrl}}</a>, avec cette adresse e-mail et votre nouveau mot de passe. La double authentification vous sera demandée à la première connexion.</p>`,
    button: { label: 'Activer mon compte', url: '{{link}}' },
  },

  {
    key: 'account_invite',
    group: 'account',
    label: 'Compte créé par l’équipe pour un client (invitation)',
    when: 'L’équipe crée un compte au nom d’un client ou renvoie son invitation (Comptes).',
    audience: 'user',
    vars: [FIRST, CODE, v('link', 'Lien de la page « Mot de passe oublié » (fixé par le code)', 'https://wisal.ma/mot-de-passe-oublie')],
    subject: 'Votre compte Wisal est prêt',
    body: '<p>Bonjour {{firstName}},</p><p>L’équipe Wisal a créé votre compte à votre demande. Choisissez votre mot de passe avec ce code (valable 10 minutes) :</p><p>{{code}}</p><p><a href="{{link}}">Choisir mon mot de passe</a> (vous pourrez y demander un nouveau code).</p><p>Vous pouvez aussi vous connecter avec un code reçu par e-mail. En utilisant votre compte, vous acceptez les conditions d’utilisation et la politique de confidentialité de Wisal.</p>',
  },

  {
    key: 'organization_invite',
    group: 'account',
    label: 'Invitation dans une structure (cabinet, laboratoire, agence…)',
    when: 'Un responsable, ou l’équipe Wisal, invite une personne dans sa structure. Le même e-mail part que l’adresse ait un compte ou non : ne jamais écrire le contraire.',
    audience: 'user',
    vars: [v('organization', 'Nom de la structure', 'Cabinet Dentaire Amal'), v('days', 'Durée de l’invitation, en jours', '7'), v('link', 'Lien personnel de l’invitation (fixé par le code)', 'https://wisal.ma/invitation')],
    subject: 'Vous êtes invité(e) à rejoindre une structure sur Wisal',
    body: `<p>Bonjour,</p>
<p>Vous êtes invité(e) à rejoindre <strong>{{organization}}</strong> sur Wisal, la plateforme des dentistes au Maroc.</p>
<p>Ouvrez l’invitation, puis connectez-vous ou créez votre compte avec cette même adresse e-mail. Elle est valable {{days}} jours et ne sert qu’une fois.</p>
<p>{{bouton}}</p>
<p>Vous ne connaissez pas cette structure ? Ignorez cet e-mail : rien ne change sans votre accord.</p>`,
    button: { label: 'Voir l’invitation', url: '{{link}}' },
  },

  {
    key: 'account_email_changed',
    group: 'account',
    label: 'Adresse e-mail changée par l’équipe (à l’ancienne adresse)',
    when: 'L’équipe remplace l’adresse d’un compte (Comptes). Envoyé à l’ancienne adresse, pour que le titulaire puisse réagir.',
    audience: 'user',
    vars: [FIRST, v('newEmail', 'Nouvelle adresse, en partie masquée', 'd•••@exemple.ma'), v('link', 'Lien de la page Contact (fixé par le code)', 'https://wisal.ma/contact')],
    subject: 'L’adresse e-mail de votre compte Wisal a changé',
    body: '<p>Bonjour {{firstName}},</p><p>L’équipe Wisal a remplacé l’adresse e-mail de votre compte. La nouvelle adresse est <strong>{{newEmail}}</strong> ; celle-ci ne permet plus de se connecter.</p><p>Si vous n’avez pas demandé ce changement, prévenez-nous tout de suite.</p><p>{{bouton}}</p>',
    button: { label: 'Contacter l’équipe Wisal', url: '{{link}}' },
  },

  // ------------------------------------------------------------------ Demandes (leads)
  {
    key: 'lead_ack',
    group: 'leads',
    label: 'Accusé de réception d’une demande (compte inscrit)',
    when: 'Juste après une demande (devis, financement, local…) d’un praticien connecté.',
    audience: 'user',
    vars: [FIRST, REF, RUBRIC, LINK, CALLBACK],
    subject: 'Votre demande {{reference}} est bien reçue',
    body: `<p>Bonjour {{firstName}},</p>
<p>Votre demande <strong>{{rubric}}</strong> est bien enregistrée sous la référence <strong>{{reference}}</strong>.</p>
<p>{{#callback}}Un conseiller Wisal vous rappelle avant le <strong>{{callback}}</strong>. {{/callback}}Vous suivez chaque étape dans votre espace.</p>
<p>Vos coordonnées ne sont transmises à personne sans votre accord, donné à chacun par son nom.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Suivre ma demande', url: '{{link}}' },
  },
  {
    key: 'guest_lead_ack',
    group: 'leads',
    label: 'Accusé de réception d’une demande (sans compte)',
    when: 'Juste après une demande envoyée sans compte, avec invitation à créer un compte.',
    audience: 'user',
    vars: [v('name', 'Nom saisi dans la demande', 'Salma Idrissi'), REF, RUBRIC, v('link', 'Lien de création de compte (fixé par le code)', 'https://wisal.ma/inscription'), v('consentLink', 'Lien personnel vers les accords de partage (fixé par le code)', 'https://wisal.ma/accords', true), CALLBACK],
    subject: 'Votre demande {{reference}} est bien reçue',
    body: `<p>Bonjour {{name}},</p>
<p>Votre demande <strong>{{rubric}}</strong> est bien enregistrée sous la référence <strong>{{reference}}</strong>.{{#callback}} Un conseiller Wisal vous rappelle avant le <strong>{{callback}}</strong>.{{/callback}}</p>
<p>Vos coordonnées ne sont transmises à personne sans votre accord, donné à chacun par son nom.</p>
<p>Pour suivre votre demande, échanger avec l'équipe et recevoir des alertes, créez votre compte gratuit avec cette même adresse email : votre demande y apparaîtra automatiquement.</p>
<p>{{bouton}}</p>
<p>{{#consentLink}}<a href="{{consentLink}}">Voir ou retirer mes accords de partage</a> avec les partenaires de Wisal.{{/consentLink}}</p>
<p>Vous n'êtes pas à l'origine de cette demande ? Ignorez cet email.</p>`,
    button: { label: 'Créer mon compte', url: '{{link}}' },
  },
  {
    key: 'consent_request',
    group: 'leads',
    label: 'Demande d’accord pour un partenaire nommé',
    when: 'Quand l’équipe veut transmettre une demande à un partenaire ou à un professionnel que le client n’a pas encore accepté.',
    audience: 'user',
    vars: [v('name', 'Prénom, ou nom saisi dans la demande', 'Salma'), v('partners', 'Partenaires concernés', 'Banque Atlas', true), REF, v('link', 'Lien pour répondre (fixé par le code)', 'https://wisal.ma/accords')],
    subject: 'Votre accord est demandé pour la demande {{reference}}',
    body: `<p>Bonjour {{name}},</p>
<p>Pour avancer sur votre demande <strong>{{reference}}</strong>, l’équipe Wisal souhaite la transmettre à : <strong>{{partners}}</strong>.</p>
<p>Sans votre accord, ni vos coordonnées, ni votre message, ni vos pièces ne sont transmis. Vous pourrez retirer cet accord à tout moment.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Répondre', url: '{{link}}' },
  },
  {
    key: 'lead_alert',
    group: 'leads',
    label: 'Équipe : nouveau lead à traiter',
    when: 'À chaque nouvelle demande, aux destinataires de la catégorie « Nouveau lead ».',
    audience: 'team',
    vars: [
      REF,
      RUBRIC,
      v('deadline', 'Date limite du premier contact', '19/12/2026 15:30'),
      v('contactName', 'Nom du demandeur', 'Salma Idrissi'),
      v('contactEmail', 'E-mail du demandeur', 'salma.idrissi@exemple.ma'),
      v('contactPhone', 'Téléphone du demandeur (peut être vide)', '06 61 23 45 67'),
      v('guest', 'Non vide si le demandeur n’a pas de compte', ''),
      v('link', 'Lien du lead dans le CRM (fixé par le code)', 'https://admin.wisal.ma/crm/leads/42'),
    ],
    subject: 'Nouveau lead {{rubric}} — {{reference}}',
    body: `<p>Un nouveau lead <strong>{{rubric}}</strong> vient d'arriver.</p>
<p>{{#contactName}}<strong>{{contactName}}</strong>{{#guest}} (sans compte){{/guest}}<br>{{contactEmail}}{{#contactPhone}}<br>{{contactPhone}}{{/contactPhone}}{{/contactName}}</p>
<p>Premier contact attendu avant le <strong>{{deadline}}</strong>.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Ouvrir dans le CRM', url: '{{link}}' },
  },
  {
    key: 'lead_escalation',
    group: 'leads',
    label: 'Équipe : délai de premier contact dépassé',
    when: 'Lead sans premier contact à l’échéance prévue.',
    audience: 'team',
    vars: [REF, RUBRIC, v('link', 'Lien du lead dans le CRM (fixé par le code)', 'https://admin.wisal.ma/crm/leads/42')],
    subject: 'Délai dépassé — lead {{reference}}',
    body: `<p>Le lead <strong>{{reference}}</strong> ({{rubric}}) n'a pas encore été contacté dans le délai prévu.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Traiter maintenant', url: '{{link}}' },
  },
  {
    key: 'lead_recontact',
    group: 'leads',
    label: 'Équipe : relance d’un lead perdu',
    when: 'Échéance de la relance d’un lead perdu (motif avec « Relancer après N jours ») : le lead revient à l’étape « Contacté ».',
    audience: 'team',
    vars: [REF, RUBRIC, v('reason', 'Motif de perte', 'Budget insuffisant'), v('link', 'Lien du lead dans le CRM (fixé par le code)', 'https://admin.wisal.ma/crm/leads/42')],
    subject: 'Relance prévue — lead {{reference}}',
    body: `<p>Le lead <strong>{{reference}}</strong> ({{rubric}}), perdu pour le motif « {{reason}} », arrive à sa date de relance.</p>
<p>Il est revenu dans le pipeline : recontactez le praticien.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Ouvrir le lead', url: '{{link}}' },
  },
  {
    key: 'lead_update',
    group: 'leads',
    label: 'Équipe : nouvelle étape d’une demande sans responsable',
    when: 'Devis reçu, demande déclinée, proposition retenue ou rappel échu, quand aucun responsable n’est attribué.',
    audience: 'team',
    vars: [REF, RUBRIC, v('title', 'Titre de la notification', 'Devis reçu : WSL-2612-0042'), v('summary', 'Texte de la notification', 'Atelier Concept : 280 000 MAD.'), v('link', 'Lien du lead dans le CRM (fixé par le code)', 'https://admin.wisal.ma/crm/leads/42')],
    subject: '{{title}}',
    body: `<p>{{summary}}</p>
<p>Demande <strong>{{reference}}</strong> ({{rubric}}), sans responsable.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Ouvrir la demande', url: '{{link}}' },
  },
  {
    key: 'daily_digest',
    group: 'leads',
    label: 'Équipe : résumé quotidien des leads',
    when: 'Chaque matin, aux destinataires du « Résumé quotidien ».',
    audience: 'team',
    vars: [
      v('date', 'Jour résumé', '18 décembre 2026'),
      v('total', 'Nombre de nouveaux leads', '3'),
      PLURAL,
      v('open', 'Leads ouverts', '12'),
      v('byRubricHtml', 'Liste des nouveaux leads par rubrique (éléments de liste, vide si aucun)', '<li>Équipement : 2</li><li>Immobilier : 1</li>'),
      v('overdueHtml', 'Liste des leads en retard (éléments de liste, vide si aucun)', '<li><a href="https://admin.wisal.ma/crm/leads/42">WSL-2612-0042</a></li>'),
      v('link', 'Lien du CRM (fixé par le code)', 'https://admin.wisal.ma/crm'),
    ],
    subject: 'Résumé Wisal du {{date}} : {{total}} nouveau{{#plural}}x{{/plural}} lead{{#plural}}s{{/plural}}',
    body: `<p><strong>Nouveaux leads hier :</strong></p><ul>{{byRubricHtml}}{{^byRubricHtml}}<li>Aucun</li>{{/byRubricHtml}}</ul>
<p><strong>Leads ouverts :</strong> {{open}}</p>
<p><strong>En retard (sans premier contact) :</strong></p><ul>{{overdueHtml}}{{^overdueHtml}}<li>Aucun</li>{{/overdueHtml}}</ul>
<p>{{bouton}}</p>`,
    button: { label: 'Ouvrir le CRM', url: '{{link}}' },
  },

  // ------------------------------------------------------------------ Emploi
  {
    key: 'career_application_new',
    group: 'career',
    label: 'Emploi : nouvelle candidature (au recruteur)',
    when: 'À chaque candidature reçue sur une offre.',
    audience: 'user',
    vars: [FIRST, v('jobTitle', 'Titre de l’offre', 'Assistant(e) dentaire — Rabat Agdal'), v('candidateName', 'Nom du candidat', 'Yassine Alaoui'), v('link', 'Lien de l’offre dans l’espace (fixé par le code)', 'https://wisal.ma/espace/career/offres/1')],
    subject: 'Nouvelle candidature : {{jobTitle}}',
    body: '<p>Bonjour {{firstName}},</p><p>{{candidateName}} a postulé à votre offre « {{jobTitle}} ».</p><p>{{bouton}}</p>',
    button: { label: 'Voir la candidature', url: '{{link}}' },
  },
  {
    key: 'career_application_status',
    group: 'career',
    label: 'Emploi : statut de candidature (au candidat)',
    when: 'Quand le recruteur fait avancer une candidature (présélection, entretien, offre, embauche, refus).',
    audience: 'user',
    vars: [
      FIRST,
      v('jobTitle', 'Titre de l’offre', 'Assistant(e) dentaire — Rabat Agdal'),
      v('status', 'Nouveau statut (libellé de « Statuts »)', 'Entretien proposé'),
      v('statusLower', 'Nouveau statut en minuscules', 'entretien proposé'),
      v('link', 'Lien « Mes candidatures » (fixé par le code)', 'https://wisal.ma/espace/career/candidatures'),
    ],
    subject: 'Votre candidature « {{jobTitle}} » : {{statusLower}}',
    body: '<p>Bonjour {{firstName}},</p><p>Le statut de votre candidature « {{jobTitle}} » est passé à : <strong>{{status}}</strong>.</p><p>{{bouton}}</p>',
    button: { label: 'Suivre mes candidatures', url: '{{link}}' },
  },
  {
    key: 'career_application_reminder',
    group: 'career',
    label: 'Emploi : candidatures sans réponse (au recruteur)',
    when: 'Candidatures restées « envoyées » après le délai réglé dans Emploi.',
    audience: 'user',
    vars: [FIRST, v('total', 'Nombre de candidatures en attente', '4'), PLURAL, v('jobsHtml', 'Offres concernées (éléments de liste)', '<li>Assistant(e) dentaire — Rabat Agdal : 3</li><li>Dentiste remplaçant : 1</li>'), v('link', 'Lien « Mes offres » (fixé par le code)', 'https://wisal.ma/espace/career/offres')],
    subject: '{{total}} candidature{{#plural}}s{{/plural}} en attente de réponse',
    body: '<p>Bonjour {{firstName}},</p><p>Des candidats attendent votre réponse :</p><ul>{{jobsHtml}}</ul><p>{{bouton}}</p>',
    button: { label: 'Traiter les candidatures', url: '{{link}}' },
  },

  // ------------------------------------------------------------------ Formation
  {
    key: 'academy_registration',
    group: 'academy',
    label: 'Formation : inscription confirmée (au participant)',
    when: 'Inscription confirmée à une session ou à un e-learning.',
    audience: 'user',
    vars: [FIRST, COURSE, WHERE, v('price', 'Tarif (« Gratuit » ou montant)', '2 500 MAD'), v('paidOnline', 'Non vide si payé par carte sur Wisal.ma', ''), v('link', 'Lien « Mes formations » (fixé par le code)', 'https://wisal.ma/espace/academy')],
    subject: 'Inscription confirmée : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>Votre inscription est <strong>confirmée</strong>.</p>
<p><strong>{{course}}</strong><br>{{where}}<br>Tarif : {{price}}</p>
<p>${NOTE_PAYMENT}</p>
<p>{{bouton}}</p>`,
    button: { label: 'Voir mes formations', url: '{{link}}' },
  },
  {
    key: 'academy_waitlisted',
    group: 'academy',
    label: 'Formation : inscription en liste d’attente (au participant)',
    when: 'Inscription à une session complète.',
    audience: 'user',
    vars: [FIRST, COURSE, WHERE, v('price', 'Tarif (« Gratuit » ou montant)', '2 500 MAD'), v('paidOnline', 'Non vide si payé par carte sur Wisal.ma', ''), v('link', 'Lien « Mes formations » (fixé par le code)', 'https://wisal.ma/espace/academy')],
    subject: 'Liste d’attente : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>La session est complète : vous êtes sur la <strong>liste d’attente</strong>. Si une place se libère, elle vous est attribuée automatiquement et vous recevez un email.</p>
<p><strong>{{course}}</strong><br>{{where}}<br>Tarif : {{price}}</p>
<p>${NOTE_PAYMENT}</p>
<p>{{bouton}}</p>`,
    button: { label: 'Voir mes formations', url: '{{link}}' },
  },
  {
    key: 'academy_organizer_registration',
    group: 'academy',
    label: 'Formation : nouvel inscrit (à l’organisateur)',
    when: 'À chaque inscription (ou mise en liste d’attente) à une formation de l’organisateur.',
    audience: 'user',
    vars: [FIRST, COURSE, WHERE, v('attendee', 'Nom du participant', 'Yassine Alaoui'), v('waitlisted', 'Non vide si liste d’attente', ''), v('paidOnline', 'Non vide si payé par carte sur Wisal.ma', '1'), v('link', 'Lien de la liste des inscrits (fixé par le code)', 'https://wisal.ma/espace/academy/organisateur/1')],
    subject: '{{#waitlisted}}Liste d’attente{{/waitlisted}}{{^waitlisted}}Nouvelle inscription{{/waitlisted}} : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p><strong>{{attendee}}</strong> s’est inscrit(e){{#waitlisted}} en liste d’attente{{/waitlisted}} à <strong>{{course}}</strong> ({{where}}).</p>
<p>{{#paidOnline}}Inscription <strong>payée par carte sur Wisal.ma</strong>.{{/paidOnline}}</p>
<p>Ses coordonnées sont dans votre espace organisateur, avec l’export des inscrits.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Voir les inscrits', url: '{{link}}' },
  },
  {
    key: 'academy_promoted',
    group: 'academy',
    label: 'Formation : place libérée, inscription confirmée',
    when: 'Une place se libère pour une personne en liste d’attente (session gratuite ou payée à l’organisateur).',
    audience: 'user',
    vars: [FIRST, COURSE, WHERE, v('link', 'Lien « Mes formations » (fixé par le code)', 'https://wisal.ma/espace/academy')],
    subject: 'Une place s’est libérée : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>Bonne nouvelle : une place s’est libérée et votre inscription à <strong>{{course}}</strong> est maintenant <strong>confirmée</strong>.</p>
<p><strong>{{course}}</strong><br>{{where}}</p>
<p>Vous ne pouvez plus venir ? Annulez depuis votre espace pour libérer la place.</p>
<p>Le règlement éventuel se fait directement auprès de l’organisateur, qui vous contactera.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Voir mes formations', url: '{{link}}' },
  },
  {
    key: 'academy_promoted_pay',
    group: 'academy',
    label: 'Formation : place libérée, à payer pour confirmer',
    when: 'Une place se libère sur une session payée en ligne : réservée jusqu’à une date limite.',
    audience: 'user',
    vars: [FIRST, COURSE, WHERE, v('payBy', 'Date limite de paiement', 'lundi 21 décembre 2026 à 18:00'), v('link', 'Lien « Mes formations » (fixé par le code)', 'https://wisal.ma/espace/academy')],
    subject: 'Une place s’est libérée : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>Bonne nouvelle : une place s’est libérée et elle vous est <strong>réservée jusqu’au {{payBy}}</strong> : réglez votre inscription par carte depuis votre espace pour la confirmer.</p>
<p><strong>{{course}}</strong><br>{{where}}</p>
<p>Vous ne pouvez plus venir ? Annulez depuis votre espace pour libérer la place.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Payer et confirmer ma place', url: '{{link}}' },
  },
  {
    key: 'academy_session_cancelled',
    group: 'academy',
    label: 'Formation : session annulée (aux inscrits)',
    when: 'L’organisateur annule une session.',
    audience: 'user',
    vars: [FIRST, COURSE, v('date', 'Date de la session', 'samedi 16 janvier 2027 à 09:00'), v('reason', 'Motif saisi par l’organisateur', 'Nombre minimum de participants non atteint'), v('link', 'Lien de la formation (fixé par le code)', 'https://wisal.ma/academy/implantologie')],
    subject: 'Session annulée : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>L’organisateur a annulé la session du {{date}} de <strong>{{course}}</strong>.</p>
<p>Motif : {{reason}}</p>
<p>Si vous aviez réglé l’organisateur, le remboursement se fait directement avec lui. D’autres dates sont peut-être disponibles :</p>
<p>{{bouton}}</p>`,
    button: { label: 'Voir la formation', url: '{{link}}' },
  },
  {
    key: 'academy_registration_cancelled',
    group: 'academy',
    label: 'Formation : inscription annulée (au participant)',
    when: 'L’organisateur annule l’inscription d’un participant, ou son paiement est remboursé.',
    audience: 'user',
    vars: [FIRST, COURSE, WHERE, v('refunded', 'Non vide si le paiement par carte a été remboursé', ''), v('paidOnline', 'Non vide si payé par carte sur Wisal.ma et pas encore remboursé', ''), v('link', 'Lien « Mes formations » (fixé par le code)', 'https://wisal.ma/espace/academy')],
    subject: 'Inscription annulée : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>Votre inscription à <strong>{{course}}</strong> est <strong>annulée</strong>.</p>
<p>{{where}}</p>
<p>{{#refunded}}Votre paiement par carte est remboursé. Le délai d’affichage sur votre compte dépend de votre banque.{{/refunded}}{{^refunded}}{{#paidOnline}}Vous avez payé par carte sur Wisal.ma : l’équipe Wisal examine votre remboursement.{{/paidOnline}}{{^paidOnline}}Si vous aviez réglé l’organisateur, voyez le remboursement directement avec lui.{{/paidOnline}}{{/refunded}}</p>
<p>{{bouton}}</p>`,
    button: { label: 'Voir mes formations', url: '{{link}}' },
  },
  {
    key: 'academy_session_changed',
    group: 'academy',
    label: 'Formation : session modifiée (aux inscrits)',
    when: 'L’organisateur change la date, le lieu ou le lien de connexion d’une session.',
    audience: 'user',
    vars: [FIRST, COURSE, WHERE, v('waitlisted', 'Non vide si la personne est en liste d’attente', ''), v('choice', 'Non vide si la personne a payé par carte et que la date change (garder sa place ou être remboursée)', ''), v('onlineUrl', 'Lien de connexion (sessions en ligne, sinon vide)', ''), v('link', 'Lien « Mes formations » (fixé par le code)', 'https://wisal.ma/espace/academy')],
    subject: 'Session modifiée : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>L’organisateur a modifié la session de <strong>{{course}}</strong> {{#waitlisted}}pour laquelle vous êtes en liste d’attente{{/waitlisted}}{{^waitlisted}}à laquelle vous êtes inscrit(e){{/waitlisted}}. Voici les informations à jour :</p>
<p><strong>{{where}}</strong></p>
<p>{{#onlineUrl}}Lien de connexion : <a href="{{onlineUrl}}">{{onlineUrl}}</a>{{/onlineUrl}}</p>
<p>{{#choice}}Vous avez payé par carte et la date change : vous pouvez garder votre place, sans rien faire, ou demander le remboursement intégral en annulant votre inscription depuis votre espace.{{/choice}}{{^choice}}Cela ne vous convient plus ? Annulez depuis votre espace pour libérer votre place.{{/choice}}</p>
<p>{{bouton}}</p>`,
    button: { label: 'Voir mes formations', url: '{{link}}' },
  },
  {
    key: 'academy_reminder',
    group: 'academy',
    label: 'Formation : rappel avant la session (J-7, J-1)',
    when: 'Une semaine (si activé) et la veille d’une session confirmée.',
    audience: 'user',
    vars: [FIRST, COURSE, WHERE, v('when', 'Échéance (« demain », « dans une semaine »…)', 'demain'), v('onlineUrl', 'Lien de connexion (sessions en ligne, sinon vide)', ''), v('link', 'Lien « Mes formations » (fixé par le code)', 'https://wisal.ma/espace/academy')],
    subject: 'Rappel : {{course}} {{when}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>Votre formation <strong>{{course}}</strong> commence {{when}}.</p>
<p>{{where}}</p><p>{{#onlineUrl}}Lien de connexion : <a href="{{onlineUrl}}">{{onlineUrl}}</a>{{/onlineUrl}}</p>
<p>Vous ne pouvez plus venir ? Annulez depuis votre espace pour libérer votre place.</p>
<p>{{bouton}}</p>`,
    button: { label: 'Mes formations', url: '{{link}}' },
  },
  {
    key: 'academy_course_published',
    group: 'academy',
    label: 'Formation : publiée par l’équipe (à l’organisateur)',
    when: 'L’équipe valide une formation proposée.',
    audience: 'user',
    vars: [FIRST, COURSE, v('reason', 'Commentaire de l’équipe (peut être vide)', ''), v('link', 'Lien de la formation (fixé par le code)', 'https://wisal.ma/academy/implantologie')],
    subject: 'Formation publiée : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>Votre formation est en ligne sur Wisal.</p>
<p>{{#reason}}Motif : {{reason}}{{/reason}}</p>
<p>{{bouton}}</p>`,
    button: { label: 'Voir la formation', url: '{{link}}' },
  },
  {
    key: 'academy_course_rejected',
    group: 'academy',
    label: 'Formation : à corriger (à l’organisateur)',
    when: 'L’équipe renvoie une formation à corriger.',
    audience: 'user',
    vars: [FIRST, COURSE, v('reason', 'Motif saisi par l’équipe', 'Programme détaillé manquant'), v('link', 'Lien de la formation dans l’espace (fixé par le code)', 'https://wisal.ma/espace/academy/organisateur/1')],
    subject: 'Formation à corriger : {{course}}',
    body: `<p>Bonjour {{firstName}},</p>
<p>L’équipe Wisal n’a pas pu publier votre formation en l’état.</p>
<p>{{#reason}}Motif : {{reason}}{{/reason}}</p>
<p>{{bouton}}</p>`,
    button: { label: 'Corriger et renvoyer', url: '{{link}}' },
  },

  // ------------------------------------------------------------------ Laboratoires
  {
    key: 'lab_order_received',
    group: 'lab',
    label: 'Laboratoires : nouveau bon de travail (au laboratoire)',
    when: 'Un praticien envoie un bon de travail au laboratoire.',
    audience: 'user',
    vars: [FIRST, v('reference', 'Référence du bon', 'LAB-2026-K7P2QX'), v('workType', 'Type de travail', 'Couronne céramo-métallique'), v('link', 'Lien du bon (fixé par le code)', 'https://wisal.ma/espace/lab/commandes/1')],
    subject: 'Nouveau bon de travail — {{reference}}',
    body: `<p>Bonjour {{firstName}}, un praticien vous a envoyé un bon de travail sur Wisal.</p>
<p>Bon de travail <strong>{{reference}}</strong> · {{workType}}</p>
<p>{{bouton}}</p>
<p>Pour protéger les patients, aucun nom de patient ne circule par email.</p>`,
    button: { label: 'Ouvrir le bon de travail', url: '{{link}}' },
  },
  {
    key: 'lab_order_status',
    group: 'lab',
    label: 'Laboratoires : étape d’un bon de travail (au praticien)',
    when: 'Le laboratoire fait avancer le bon (reçu, en fabrication, expédié…).',
    audience: 'user',
    vars: [FIRST, v('status', 'Nouvelle étape (libellé de « Statuts »)', 'En fabrication'), v('reference', 'Référence du bon', 'LAB-2026-K7P2QX'), v('workType', 'Type de travail', 'Couronne céramo-métallique'), v('link', 'Lien du bon (fixé par le code)', 'https://wisal.ma/espace/lab/commandes/1')],
    subject: '{{status}} — {{reference}}',
    body: `<p>Bonjour Dr {{firstName}}, votre bon de travail est passé à l’étape « {{status}} ».</p>
<p>Bon de travail <strong>{{reference}}</strong> · {{workType}}</p>
<p>{{bouton}}</p>
<p>Pour protéger les patients, aucun nom de patient ne circule par email.</p>`,
    button: { label: 'Ouvrir le bon de travail', url: '{{link}}' },
  },

  // ------------------------------------------------------------------ Aménagement et travaux
  {
    key: 'project_quote',
    group: 'designbuild',
    label: 'Aménagement et travaux : nouveau devis (demandeur inscrit)',
    when: 'Un professionnel répond par un devis à une demande de projet.',
    audience: 'user',
    vars: [FIRST, REF, v('link', 'Lien du projet (fixé par le code)', 'https://wisal.ma/espace/projets/demandes/1')],
    subject: 'Nouveau devis pour votre demande {{reference}}',
    body: '<p>Bonjour {{firstName}},</p><p>Un professionnel sélectionné par l’équipe Wisal a répondu à votre demande <strong>{{reference}}</strong>.</p><p>{{bouton}}</p>',
    button: { label: 'Voir le devis', url: '{{link}}' },
  },
  {
    key: 'project_quote_guest',
    group: 'designbuild',
    label: 'Aménagement et travaux : nouveau devis (demandeur sans compte)',
    when: 'Même e-mail pour une demande envoyée sans compte : invitation à créer un compte.',
    audience: 'user',
    vars: [FIRST, REF, v('link', 'Lien de création de compte (fixé par le code)', 'https://wisal.ma/inscription')],
    subject: 'Nouveau devis pour votre demande {{reference}}',
    body: '<p>Bonjour {{firstName}},</p><p>Un professionnel sélectionné par l’équipe Wisal a répondu à votre demande <strong>{{reference}}</strong>.</p><p>{{bouton}}</p>',
    button: { label: 'Créer un compte pour suivre votre demande', url: '{{link}}' },
  },
  {
    key: 'project_forwarded',
    group: 'designbuild',
    label: 'Aménagement et travaux : demande transmise (au professionnel)',
    when: 'L’équipe transmet une demande de projet à des professionnels.',
    audience: 'user',
    vars: [FIRST, RUBRIC, v('city', 'Ville du projet', 'Rabat'), v('link', 'Lien des demandes reçues (fixé par le code)', 'https://wisal.ma/espace/pro/demandes')],
    subject: 'Nouvelle demande {{rubric}} à {{city}}',
    body: '<p>Bonjour {{firstName}},</p><p>L’équipe Wisal vous a transmis une demande de projet à {{city}}.</p><p>{{bouton}}</p>',
    button: { label: 'Voir la demande et répondre', url: '{{link}}' },
  },

  // ------------------------------------------------------------------ Fournitures
  ...(
    [
      ['received', 'Commande reçue', 'Commande passée (paiement à la livraison ou par carte accepté).', '<p>Nous avons bien reçu votre commande <strong>{{code}}</strong> d’un montant de <strong>{{total}}</strong>.</p><p>{{#cod}}Paiement à la livraison : notre équipe vous appelle pour confirmer la commande avant l’expédition.{{/cod}}{{^cod}}Votre paiement par carte a été accepté.{{/cod}}</p>'],
      ['confirmed', 'Commande confirmée', 'L’équipe confirme la commande.', '<p>Votre commande <strong>{{code}}</strong> est confirmée et en cours de préparation.</p>'],
      ['shipped', 'Commande expédiée', 'La commande est expédiée.', '<p>Votre commande <strong>{{code}}</strong> est en route vers {{ville}}.</p><p>{{#suivi}}Numéro de suivi : <strong>{{suivi}}</strong>.{{/suivi}}</p>'],
      ['delivered', 'Commande livrée', 'La commande est livrée.', '<p>Votre commande <strong>{{code}}</strong> a été livrée. Merci pour votre confiance ; vous pouvez désormais donner votre avis sur les produits.</p>'],
      ['cancelled', 'Commande annulée', 'La commande est annulée.', '<p>Votre commande <strong>{{code}}</strong> a été annulée.</p><p>{{#motif}}Motif : {{motif}}.{{/motif}}</p>'],
    ] as const
  ).map(
    ([kind, label, when, lines]): EmailDef => ({
      key: `supply_order_${kind}`,
      group: 'supply',
      label: `Fournitures : ${label.toLowerCase()}`,
      when,
      audience: 'user',
      vars: [
        v('prenom', 'Prénom du client', 'Salma'),
        v('code', 'Numéro de commande', 'CMD-2612-0042'),
        v('total', 'Montant total', '12 480 MAD'),
        v('suivi', 'Numéro de suivi (peut être vide)', 'MA-7781-2234'),
        v('ville', 'Ville de livraison', 'Casablanca'),
        v('motif', 'Motif d’annulation (peut être vide)', ''),
        v('cod', 'Non vide si paiement à la livraison', '1'),
        v('lien', 'Lien de suivi de la commande', 'https://wisal.ma/supply/commande/CMD-2612-0042'),
      ],
      subject: `Commande {{code}} ${label.split(' ')[1]}`,
      body: `<p>Bonjour {{prenom}},</p>${lines}<p><a href="{{lien}}">Suivre ma commande</a> (munissez-vous de votre numéro de commande et de votre email).</p>`,
    }),
  ),

  // ------------------------------------------------------------------ Messages
  {
    key: 'chat_reply',
    group: 'messages',
    label: 'Messagerie : réponse de l’équipe (à l’utilisateur)',
    when: 'L’équipe répond à un message de l’utilisateur.',
    audience: 'user',
    vars: [FIRST, v('subject', 'Objet de la conversation', 'Question sur mon annonce'), v('link', 'Lien de la conversation (fixé par le code)', 'https://wisal.ma/espace/messages/1')],
    subject: 'Réponse de l’équipe Wisal — {{subject}}',
    body: '<p>Bonjour {{firstName}},</p><p>L’équipe Wisal a répondu à votre message.</p><p>{{bouton}}</p>',
    button: { label: 'Lire la réponse', url: '{{link}}' },
  },
  {
    key: 'chat_team',
    group: 'messages',
    label: 'Équipe : nouveau message d’un utilisateur',
    when: 'Un utilisateur écrit à l’équipe (catégorie « Messages »).',
    audience: 'team',
    vars: [v('subject', 'Objet de la conversation', 'Question sur mon annonce'), v('link', 'Lien de la conversation dans l’admin (fixé par le code)', 'https://admin.wisal.ma/chat/1')],
    subject: 'Nouveau message — {{subject}}',
    body: '<p>Un utilisateur a écrit à l’équipe Wisal.</p><p>{{bouton}}</p>',
    button: { label: 'Répondre', url: '{{link}}' },
  },

  // ------------------------------------------------------------------ Alertes et lettre d'information
  {
    key: 'search_alert',
    group: 'alerts',
    label: 'Alerte de recherche (nouvelles annonces)',
    when: 'Chaque jour ou chaque semaine selon l’alerte, s’il y a de nouvelles annonces.',
    audience: 'user',
    vars: [
      FIRST,
      v('total', 'Nombre de nouvelles annonces', '3'),
      PLURAL,
      v('alertName', 'Nom de l’alerte', 'Cabinet à reprendre — Casablanca'),
      v('itemsHtml', 'Annonces (éléments de liste avec lien, ville et prix)', '<li><a href="https://wisal.ma/transfer">Cabinet 2 fauteuils, Maârif</a> — Casablanca — 850 000 MAD</li><li><a href="https://wisal.ma/transfer">Local médical 90 m², Bourgogne</a> — Casablanca</li>'),
      v('link', 'Lien « Mes alertes » (fixé par le code)', 'https://wisal.ma/espace/alertes'),
    ],
    subject: '{{total}} nouvelle{{#plural}}s{{/plural}} annonce{{#plural}}s{{/plural}} pour « {{alertName}} »',
    body: '<p>Bonjour {{firstName}},</p><ul>{{itemsHtml}}</ul><p>{{bouton}}</p>',
    button: { label: 'Gérer mes alertes', url: '{{link}}' },
  },
  {
    key: 'newsletter_confirm',
    group: 'alerts',
    label: 'Lettre d’information : confirmation d’inscription',
    when: 'Inscription à la lettre d’information (double confirmation).',
    audience: 'user',
    vars: [v('link', 'Lien de confirmation (fixé par le code)', 'https://wisal.ma/newsletter/confirmation?t=exemple')],
    subject: 'Confirmez votre inscription à la newsletter Wisal',
    body: '<p>Un clic pour recevoir chaque mois les nouvelles annonces, le baromètre des prix et nos guides :</p><p>{{bouton}}</p><p class="note">Si vous n’avez rien demandé, ignorez cet email.</p>',
    button: { label: 'Je confirme mon inscription', url: '{{link}}' },
  },

  // ------------------------------------------------------------------ Équipe
  {
    key: 'team_test',
    group: 'team',
    label: 'Équipe : e-mail de test d’une catégorie de notifications',
    when: 'Bouton « Envoyer un test » de Paramètres → Notifications.',
    audience: 'team',
    vars: [v('category', 'Catégorie testée', 'Nouveau lead'), v('disabled', 'Non vide si la catégorie est désactivée', ''), v('link', 'Lien des réglages (fixé par le code)', 'https://admin.wisal.ma/parametres/notifications')],
    subject: '[Test] Notifications « {{category}} » — Wisal',
    body: '<p>Cet email confirme que les notifications « {{category}} » arrivent bien à cette adresse.{{#disabled}} Attention : cette catégorie est actuellement désactivée.{{/disabled}}</p><p>{{bouton}}</p>',
    button: { label: 'Régler les notifications', url: '{{link}}' },
  },
  {
    key: 'geo_quota',
    group: 'team',
    label: 'Équipe : quota gratuit des cartes Google',
    when: 'Seuil d’alerte du quota gratuit Google atteint (catégorie « Quota des cartes Google »).',
    audience: 'team',
    vars: [
      v('pct', 'Seuil atteint (%)', '80'),
      v('service', 'Service Google', 'Cartes (Maps JavaScript)'),
      v('count', 'Appels du mois', '8 000'),
      v('cap', 'Appels gratuits par mois', '10 000'),
      v('month', 'Mois', '2026-12'),
      v('switched', 'Non vide si le site est passé sur le système hébergé', '1'),
      v('mode', 'Mode actuel (sans bascule automatique)', 'google'),
    ],
    subject: 'Cartes Wisal : {{pct}} % du quota gratuit Google atteint ({{service}})',
    body: '<p>{{service}} : {{count}} appels sur {{cap}} gratuits ce mois-ci ({{month}}). {{#switched}}Le site est passé automatiquement sur la carte et la recherche d’adresses hébergées jusqu’au mois prochain.{{/switched}}{{^switched}}Mode actuel : {{mode}} (aucune bascule automatique).{{/switched}}</p>',
  },
  {
    key: 'email_quota',
    group: 'team',
    label: 'Équipe : plafond d’e-mails bientôt atteint',
    when: 'Seuil d’alerte du plafond d’e-mails du jour ou du mois atteint.',
    audience: 'team',
    vars: [
      v('pct', 'Part du plafond utilisée (%)', '80'),
      v('day', 'Non vide pour le plafond du jour (vide : du mois)', '1'),
      v('period', 'Jour ou mois concerné', '2026-12-19'),
      v('value', 'E-mails envoyés', '80'),
      v('cap', 'Plafond', '100'),
      v('alertPct', 'Seuil d’alerte (%)', '80'),
      v('link', 'Lien de la consommation (fixé par le code)', 'https://admin.wisal.ma/emails'),
    ],
    subject: 'E-mails Wisal : {{pct}} % du plafond {{#day}}du jour{{/day}}{{^day}}du mois{{/day}} ({{period}}) atteint',
    body: '<h1>Plafond d’e-mails bientôt atteint</h1><p>{{value}} e-mails envoyés sur {{cap}} autorisés {{#day}}du jour{{/day}}{{^day}}du mois{{/day}} ({{period}}) (seuil d’alerte : {{alertPct}} %). Les e-mails « engagement » et « marketing » (alertes de recherche, résumés, newsletter) sont reportés ; les codes, commandes et reçus partent toujours. Si cela se répète : passer en offre Pro chez Resend puis activer le « mode Pro » dans l’admin (E-mails).</p><p>{{bouton}}</p>',
    button: { label: 'Voir la consommation', url: '{{link}}' },
  },
  {
    key: 'refund_review',
    group: 'team',
    label: 'Équipe : remboursement à examiner',
    when: 'Un achat payé par carte est annulé ou ne peut plus être fourni : l’équipe décide du remboursement.',
    audience: 'team',
    vars: [
      v('reference', 'Référence du paiement', 'WSL2612230001'),
      v('object', 'Objet payé', 'Formation : Implantologie, les bases chirurgicales'),
      v('amount', 'Montant payé', '2 500 MAD'),
      v('reason', 'Raison (vide si inconnue)', 'Session annulée par l’organisateur'),
      v('link', 'Lien des paiements (fixé par le code)', 'https://admin.wisal.ma/paiements'),
    ],
    subject: 'Remboursement à examiner : {{reference}} ({{amount}})',
    body: '<h1>Remboursement à examiner</h1><p>{{object}}</p><p>Référence : <strong>{{reference}}</strong><br>Montant : <strong>{{amount}}</strong></p><p>{{#reason}}Raison : {{reason}}{{/reason}}</p><p>Aucun remboursement n’est automatique : faites-le dans l’espace marchand CMI, puis marquez le paiement remboursé dans l’admin.</p><p>{{bouton}}</p>',
    button: { label: 'Voir les paiements', url: '{{link}}' },
  },
  {
    key: 'system_alert',
    group: 'team',
    label: 'Équipe : droits d’accès non appliqués',
    when: 'Des changements de droits ont échoué définitivement (rappel chaque jour tant qu’ils ne sont pas traités).',
    audience: 'team',
    vars: [
      v('total', 'Nombre de changements en échec', '2'),
      v('critiques', 'Dont retraits d’accès (vide si aucun)', '1'),
      v('numeros', 'Numéros des messages', '1204, 1207'),
      v('link', 'Lien du centre de notifications (fixé par le code)', 'https://admin.wisal.ma/notifications'),
    ],
    subject: '{{#critiques}}URGENT : {{/critiques}}droits d’accès Wisal non appliqués ({{total}})',
    body: '<h1>Droits d’accès non appliqués</h1><p>Changements de droits en échec définitif : {{total}} (messages {{numeros}}).</p>{{#critiques}}<p>Dont retraits d’accès : {{critiques}}. Des personnes gardent peut-être un accès qui leur a été retiré.</p>{{/critiques}}<p>À transmettre à l’administrateur technique : les messages se rejouent ou s’acquittent avec l’outil « outbox » du serveur. Rappel chaque jour tant qu’ils ne sont pas traités.</p><p>{{bouton}}</p>',
    button: { label: 'Ouvrir les notifications', url: '{{link}}' },
  },
];

/** Modèles des automatisations (textes par défaut dans leur catalogue), e-mails supplémentaires compris. */
const autoVar = (name: string): EmailVarDef => ({ name, label: name.endsWith('Html') ? 'Fragment construit par Wisal (liste, tableau)' : name === 'link' ? 'Lien de l’action (fixé par le code)' : name, sample: '' });
const AUTOMATION_DEFS: EmailDef[] = RULES.flatMap((r) => [
  ...(r.email && !r.templateKey
    ? [{ key: templateKeyOf(r), group: 'automations' as const, label: `Automatisation : ${r.label}`, when: r.trigger, audience: r.audience, vars: r.email.vars.map(autoVar), subject: r.email.subject, body: r.email.body, automation: true }]
    : []),
  ...(r.extraEmails ?? []).map((e) => ({ key: extraTemplateKey(r, e.key), group: 'automations' as const, label: `Automatisation : ${r.label} — ${e.label}`, when: r.trigger, audience: r.audience, vars: e.vars.map(autoVar), subject: e.subject, body: e.body, automation: true })),
]);

export const EMAIL_DEFS: EmailDef[] = [...DEFS, ...AUTOMATION_DEFS];
export const EMAIL_INDEX = new Map(EMAIL_DEFS.map((d) => [d.key, d]));
export const EMAIL_KEYS = EMAIL_DEFS.map((d) => d.key) as [string, ...string[]];
