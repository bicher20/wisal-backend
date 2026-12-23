/**
 * Catalogue des automatisations (#55). Données pures (aucun import de base) : textes par défaut, réglages et
 * libellés, repris par l'écran admin « Automatisations ». L'équipe Wisal modifie tout depuis l'admin
 * (activation, canal, délais, seuils, listes, textes) ; ces valeurs ne servent que tant qu'elles n'ont pas été changées.
 *
 * Budget e-mails (décision du 18/12 14:33) : priorité « business » pour ce qui rapporte (leads, devis, paniers,
 * paiements, candidatures) ; « engagement » d'abord dans la cloche, e-mail seulement en mode Pro ; newsletter en mode Pro.
 */
import { z } from 'zod';

export type Channel = 'email' | 'bell' | 'both' | 'none';
export type RuleGroup = 'business' | 'engagement' | 'quality' | 'ops';
export type RulePriority = 'business' | 'engagement' | 'marketing';
/** frequent : toutes les 15 min · daily : chaque jour 9 h · weekly : lundi 8 h · monthly : 1er du mois · external : tâche d'un autre module. */
export type Cadence = 'frequent' | 'daily' | 'weekly' | 'monthly' | 'external' | 'event';

/** Catégories des préférences de notification des utilisateurs (page « Notifications » de l'espace). */
export const PREF_CATEGORIES = {
  demandes: { label: 'Demandes et devis', description: 'Relances sur vos devis et vos projets en cours.' },
  commandes: { label: 'Panier et paiements', description: 'Panier laissé en attente, paiement à finaliser.' },
  annonces: { label: 'Mes annonces', description: 'Annonce bientôt expirée, brouillon à terminer, mise en avant qui se termine.' },
  recrutement: { label: 'Recrutement', description: 'Candidats correspondant à vos offres d’emploi.' },
  formations: { label: 'Formations', description: 'Rappels avant vos sessions de formation.' },
  conseils: { label: 'Conseils et avis', description: 'Prise en main de Wisal, profil à compléter, demande d’avis.' },
  newsletter: { label: 'Newsletter mensuelle', description: 'Le meilleur de Wisal.ma une fois par mois.' },
} as const;
export type PrefCategory = keyof typeof PREF_CATEGORIES;
export const PREF_KEYS = Object.keys(PREF_CATEGORIES) as PrefCategory[];

/** Champ réglable d'une règle : sert à la fois à la validation (Zod) et au formulaire de l'admin. */
export type ParamField =
  | { key: string; label: string; type: 'number'; min: number; max: number; unit?: string; help?: string; default: number }
  | { key: string; label: string; type: 'boolean'; help?: string; default: boolean }
  | { key: string; label: string; type: 'select'; options: { value: string; label: string }[]; help?: string; default: string }
  | { key: string; label: string; type: 'list'; maxItems: number; help?: string; default: string[] }
  | { key: string; label: string; type: 'text'; maxLength: number; help?: string; default: string };

export type RuleDef = {
  key: string;
  group: RuleGroup;
  label: string;
  /** Pourquoi la règle existe (valeur business), affiché dans l'admin. */
  description: string;
  /** Déclencheur lisible (« Lead sans premier contact 24 h après sa création »). */
  trigger: string;
  audience: 'user' | 'team';
  priority: RulePriority;
  cadence: Cadence;
  defaultEnabled: boolean;
  defaultChannel: Channel;
  channels: Channel[];
  params: ParamField[];
  prefCategory?: PrefCategory;
  /** Compte dans le plafond hebdomadaire par utilisateur (relances non indispensables). */
  capped: boolean;
  /** E-mail par défaut (HTML simple, variables {{nom}}) ; clé du modèle modifiable = auto_<key> (ou templateKey). */
  email?: { subject: string; body: string; vars: string[] };
  /** E-mails supplémentaires de la règle (seconde tentative, dernier rappel) : modèles auto_<key>_<variante>. */
  extraEmails?: { key: string; label: string; subject: string; body: string; vars: string[] }[];
  /** Clé de modèle existante (règle gérée par un autre module, ex. candidature reçue). */
  templateKey?: string;
  /** Tag des e-mails (journal, statistiques). Par défaut auto_<key> (team_auto_<key> pour l'équipe). */
  tag?: string;
  /** Notification dans la cloche (utilisateur) ou le centre de notifications (équipe). */
  bell?: { title: string; body: string };
  /** Catégorie du centre de notifications de l'équipe (destinataires réglés dans Paramètres → Notifications). */
  teamCategory?: 'overdue_callback' | 'weekly_report' | 'backup_alert' | 'moderation_queue';
  /** Règle gérée par un autre module : seuls quelques réglages sont repris ici. */
  managedBy?: string;
  /** Ce que mesure « converti » pour cette règle. */
  conversion?: string;
};

const n = (key: string, label: string, def: number, min: number, max: number, unit?: string, help?: string): ParamField => ({ key, label, type: 'number', default: def, min, max, ...(unit ? { unit } : {}), ...(help ? { help } : {}) });

export const DEFAULT_BANNED_WORDS = ['arnaque', 'urgent cash', 'western union', 'crypto', 'bitcoin', 'sans facture', 'contrefaçon', 'réplique'];

export const RULES: RuleDef[] = [
  // ------------------------------------------------------------------ Valeur business
  {
    key: 'lead_unhandled',
    group: 'business',
    label: 'Lead non traité',
    description: 'Un praticien qui attend un rappel est un lead qui refroidit : le commercial attribué est relancé, ou toute l’équipe si personne n’est attribué.',
    trigger: 'Lead sans premier contact X heures après sa création',
    audience: 'team',
    priority: 'business',
    cadence: 'frequent',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('hours', 'Délai sans premier contact', 24, 1, 168, 'heures')],
    capped: false,
    teamCategory: 'overdue_callback',
    email: {
      subject: 'Lead {{reference}} toujours sans contact',
      body: '<p>Bonjour {{firstName}},</p><p>La demande <strong>{{reference}}</strong> ({{rubric}}) attend un premier contact depuis plus de {{hours}} heures.</p><p><a href="{{link}}">Ouvrir le lead</a></p>',
      vars: ['firstName', 'reference', 'rubric', 'hours', 'link'],
    },
    bell: { title: 'Lead {{reference}} sans contact depuis {{hours}} h', body: '{{rubric}} — à rappeler en priorité.' },
    conversion: 'Premier contact enregistré après la relance',
  },
  {
    key: 'lead_routing',
    group: 'business',
    label: 'Répartition automatique des leads',
    description: 'Chaque lead sans commercial est attribué en tour de rôle selon les règles de CRM → Configuration → Attribution (rubrique et ville).',
    trigger: 'Lead sans commercial depuis X minutes',
    audience: 'team',
    priority: 'business',
    cadence: 'frequent',
    defaultEnabled: true,
    defaultChannel: 'none',
    channels: ['none'],
    params: [n('graceMinutes', 'Attendre avant d’attribuer', 10, 0, 1440, 'minutes', 'Laisse le temps à l’équipe d’attribuer à la main.'), n('maxAgeDays', 'Ignorer les leads plus anciens que', 7, 1, 90, 'jours')],
    capped: false,
    conversion: 'Premier contact enregistré après l’attribution',
  },
  {
    key: 'quote_followup_supply',
    group: 'business',
    label: 'Relance devis Fournitures',
    description: 'Un devis téléchargé sans commande est une vente presque faite : une relance unique rappelle la validité des prix.',
    trigger: 'Devis Fournitures sans commande X jours après sa création (devis encore valable)',
    audience: 'user',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('days', 'Délai après le devis', 3, 1, 30, 'jours')],
    prefCategory: 'demandes',
    capped: true,
    email: {
      subject: 'Votre devis {{number}} est encore valable',
      body: '<p>Bonjour {{firstName}},</p><p>Votre devis <strong>{{number}}</strong> ({{total}}) est valable jusqu’au {{validUntil}}. Les prix sont garantis jusqu’à cette date.</p><p><a href="{{link}}">Commander maintenant</a></p><p>Une question sur un produit ? Répondez simplement à cet e-mail.</p>',
      vars: ['firstName', 'number', 'total', 'validUntil', 'link'],
    },
    bell: { title: 'Votre devis {{number}} est valable jusqu’au {{validUntil}}', body: 'Commandez avant cette date pour garder les prix.' },
    conversion: 'Commande passée après la relance',
  },
  {
    key: 'quote_followup_project',
    group: 'business',
    label: 'Relance devis Aménagement et travaux',
    description: 'Les devis reçus des architectes et entreprises restent sans réponse : le praticien est invité à les comparer et à choisir.',
    trigger: 'Projet « devis reçus » sans décision X jours après le dernier devis',
    audience: 'user',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('days', 'Délai après le dernier devis', 3, 1, 30, 'jours')],
    prefCategory: 'demandes',
    capped: true,
    email: {
      subject: 'Vous avez {{count}} devis à comparer',
      body: '<p>Bonjour {{firstName}},</p><p>Votre projet {{rubric}} a reçu {{count}} devis. Comparez-les et indiquez-nous votre choix : nous prévenons le professionnel retenu.</p><p><a href="{{link}}">Voir mes devis</a></p>',
      vars: ['firstName', 'rubric', 'count', 'link'],
    },
    bell: { title: '{{count}} devis attendent votre décision', body: 'Projet {{rubric}} : comparez et choisissez.' },
    conversion: 'Projet avancé (démarré, terminé ou annulé) après la relance',
  },
  {
    key: 'quote_followup_crm',
    group: 'business',
    label: 'Relance devis du CRM (Équipement, Financement…)',
    description: 'Un lead resté à l’étape « Devis / offre » sans mouvement : le commercial est invité à relancer le client.',
    trigger: 'Lead à une étape de devis depuis X jours sans changement',
    audience: 'team',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('days', 'Délai à l’étape devis', 3, 1, 30, 'jours'), { key: 'stageKeys', label: 'Étapes concernées (clés)', type: 'list', maxItems: 10, default: ['offer'], help: 'Clés des étapes du pipeline (CRM → Configuration).' }],
    capped: false,
    teamCategory: 'overdue_callback',
    email: {
      subject: 'Devis {{reference}} à relancer',
      body: '<p>Bonjour {{firstName}},</p><p>Le lead <strong>{{reference}}</strong> ({{rubric}}) est à l’étape « {{stage}} » depuis {{days}} jours. Un appel de relance maintenant double les chances de signature.</p><p><a href="{{link}}">Ouvrir le lead</a></p>',
      vars: ['firstName', 'reference', 'rubric', 'stage', 'days', 'link'],
    },
    bell: { title: 'Devis {{reference}} à relancer', body: 'Étape « {{stage}} » depuis {{days}} jours.' },
    conversion: 'Changement d’étape après la relance',
  },
  {
    key: 'cart_abandoned',
    group: 'business',
    label: 'Panier Fournitures abandonné',
    description: 'Une seule relance, le lendemain, pour un panier laissé par un client connecté.',
    trigger: 'Panier non commandé X heures après le dernier ajout',
    audience: 'user',
    priority: 'business',
    cadence: 'frequent',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('hours', 'Délai après le dernier ajout', 24, 1, 168, 'heures'), n('maxAgeDays', 'Ignorer les paniers plus anciens que', 7, 1, 30, 'jours')],
    prefCategory: 'commandes',
    capped: true,
    email: {
      subject: 'Votre panier vous attend',
      body: '<p>Bonjour {{firstName}},</p><p>Vous avez laissé {{count}} article(s) dans votre panier ({{total}}). Les stocks ne sont pas réservés : finalisez votre commande pour les garantir.</p><p><a href="{{link}}">Retrouver mon panier</a></p>',
      vars: ['firstName', 'count', 'total', 'link'],
    },
    bell: { title: 'Votre panier vous attend', body: '{{count}} article(s) — {{total}}' },
    conversion: 'Commande passée après la relance',
  },
  {
    key: 'payment_failed',
    group: 'business',
    label: 'Paiement échoué ou abandonné',
    description: 'Un paiement CMI refusé ou interrompu : le client reçoit le lien pour payer à nouveau.',
    trigger: 'Paiement en ligne refusé ou abandonné, sans paiement réussi X minutes plus tard',
    audience: 'user',
    priority: 'business',
    cadence: 'frequent',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('delayMinutes', 'Délai avant la relance', 30, 5, 1440, 'minutes'), n('maxAgeHours', 'Ignorer les paiements plus anciens que', 72, 1, 720, 'heures')],
    prefCategory: 'commandes',
    capped: false,
    email: {
      subject: 'Votre paiement n’a pas abouti',
      body: '<p>Bonjour {{firstName}},</p><p>Le paiement de {{amount}} pour {{object}} n’a pas abouti. Aucun montant n’a été débité.</p><p><a href="{{link}}">Payer maintenant</a></p><p>Si le problème persiste, contactez votre banque ou répondez à cet e-mail.</p>',
      vars: ['firstName', 'amount', 'object', 'link'],
    },
    bell: { title: 'Paiement non abouti : {{object}}', body: '{{amount}} — vous pouvez payer à nouveau.' },
    conversion: 'Paiement réussi après la relance',
  },
  {
    key: 'listing_expiring',
    group: 'business',
    label: 'Annonce bientôt expirée',
    description: 'Une annonce renouvelée reste en ligne et continue de générer des demandes : renouvellement en un clic.',
    trigger: 'Annonce publiée qui expire dans X jours',
    audience: 'user',
    priority: 'business',
    cadence: 'external',
    managedBy: 'Cycle de vie des annonces (chaque nuit)',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('daysBefore', 'Prévenir avant l’expiration', 3, 1, 30, 'jours')],
    prefCategory: 'annonces',
    capped: false,
    email: {
      subject: 'Votre annonce expire le {{expiresOn}}',
      body: '<p>Bonjour {{firstName}},</p><p>Votre annonce « {{title}} » expire le {{expiresOn}}. Renouvelez-la en un clic pour rester visible.</p><p><a href="{{link}}">Renouveler mon annonce</a></p>',
      vars: ['firstName', 'title', 'expiresOn', 'link'],
    },
    bell: { title: 'Votre annonce expire le {{expiresOn}}', body: '« {{title}} » — renouvelez-la en un clic.' },
    conversion: 'Annonce renouvelée après le rappel',
  },
  {
    key: 'promotion_ending',
    group: 'business',
    label: 'Mise en avant « À la une » bientôt terminée',
    description: 'Les annonceurs qui ont payé une mise en avant sont prévenus avant la fin pour la prolonger.',
    trigger: 'Mise en avant sponsorisée qui se termine dans X jours',
    audience: 'user',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('daysBefore', 'Prévenir avant la fin', 3, 1, 14, 'jours')],
    prefCategory: 'annonces',
    capped: false,
    email: {
      subject: 'Votre mise en avant se termine le {{endsOn}}',
      body: '<p>Bonjour {{firstName}},</p><p>La mise en avant « À la une » de votre annonce « {{title}} » se termine le {{endsOn}}. Prolongez-la pour garder la première place.</p><p><a href="{{link}}">Prolonger la mise en avant</a></p>',
      vars: ['firstName', 'title', 'endsOn', 'link'],
    },
    bell: { title: 'Mise en avant : fin le {{endsOn}}', body: '« {{title}} » — prolongez-la en un clic.' },
    conversion: 'Nouvelle mise en avant achetée après le rappel',
  },
  {
    key: 'application_received',
    group: 'business',
    label: 'Candidature reçue (au recruteur)',
    description: 'Le recruteur est prévenu à chaque candidature ; une relance part si elle reste sans réponse (réglage Emploi).',
    trigger: 'À chaque candidature envoyée',
    audience: 'user',
    priority: 'business',
    cadence: 'event',
    managedBy: 'Emploi',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['both'],
    params: [],
    capped: false,
    templateKey: 'career_application_new',
    tag: 'career_application_new',
  },
  {
    key: 'candidate_digest',
    group: 'business',
    label: 'Candidats correspondants (résumé quotidien)',
    description: 'Les recruteurs reçoivent en un seul message les nouveaux profils de la CVthèque qui partagent les compétences de leurs offres.',
    trigger: 'Nouveaux profils visibles dans la CVthèque avec au moins X tags communs avec une offre publiée (dernières 24 h)',
    audience: 'user',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('minCommonTags', 'Tags communs minimum', 1, 1, 10), n('maxItems', 'Profils listés au plus', 10, 1, 30)],
    prefCategory: 'recrutement',
    capped: false,
    email: {
      subject: '{{count}} nouveau(x) candidat(s) pour vos offres',
      body: '<p>Bonjour {{firstName}},</p><p>Ces profils correspondent à vos offres publiées :</p>{{listeHtml}}<p><a href="{{link}}">Voir la CVthèque</a></p>',
      vars: ['firstName', 'count', 'listeHtml', 'link'],
    },
    bell: { title: '{{count}} nouveau(x) candidat(s) pour vos offres', body: 'Profils correspondant aux compétences de vos offres.' },
    conversion: 'CV débloqué par le recruteur après le résumé',
  },
  {
    key: 'academy_reminder',
    group: 'business',
    label: 'Rappel de formation',
    description: 'Les inscrits sont rappelés avant leur session : moins d’absences aux formations payées.',
    trigger: 'Session confirmée qui commence dans X jours (premier rappel) et la veille',
    audience: 'user',
    priority: 'business',
    cadence: 'external',
    managedBy: 'Formations (chaque jour)',
    defaultEnabled: true,
    defaultChannel: 'email',
    channels: ['email'],
    params: [{ key: 'firstEnabled', label: 'Premier rappel', type: 'boolean', default: true }, n('firstDays', 'Premier rappel avant la session', 7, 2, 30, 'jours'), n('lastDays', 'Dernier rappel avant la session', 1, 1, 3, 'jours')],
    prefCategory: 'formations',
    capped: false,
    tag: 'academy_reminder_d1',
  },
  // ------------------------------------------------------------------ Engagement (cloche d'abord)
  {
    key: 'draft_abandoned',
    group: 'engagement',
    label: 'Brouillon d’annonce abandonné',
    description: 'Une annonce commencée et non envoyée : un rappel pour la terminer.',
    trigger: 'Brouillon non modifié depuis X heures',
    audience: 'user',
    priority: 'engagement',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('hours', 'Délai sans modification', 24, 1, 720, 'heures'), n('maxAgeDays', 'Ignorer les brouillons plus anciens que', 30, 1, 180, 'jours')],
    prefCategory: 'annonces',
    capped: true,
    email: {
      subject: 'Terminez votre annonce « {{title}} »',
      body: '<p>Bonjour {{firstName}},</p><p>Votre annonce « {{title}} » est presque prête. Il ne reste qu’à la vérifier et l’envoyer : notre équipe la relit sous 24 h ouvrées.</p><p><a href="{{link}}">Terminer mon annonce</a></p>',
      vars: ['firstName', 'title', 'link'],
    },
    bell: { title: 'Votre annonce « {{title}} » est presque prête', body: 'Terminez-la pour la publier.' },
    conversion: 'Annonce envoyée après le rappel',
  },
  {
    key: 'profile_incomplete',
    group: 'engagement',
    label: 'Profil candidat incomplet',
    description: 'Un profil complet (CV, compétences, résumé) est visible des recruteurs : rappel pour le compléter.',
    trigger: 'Profil candidat sans CV, compétences ou résumé X jours après l’inscription',
    audience: 'user',
    priority: 'engagement',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('days', 'Délai après l’inscription', 2, 1, 30, 'jours')],
    prefCategory: 'conseils',
    capped: true,
    email: {
      subject: 'Votre profil est complet à {{percent}} %',
      body: '<p>Bonjour {{firstName}},</p><p>Il manque : {{missing}}. Les recruteurs contactent d’abord les profils complets.</p><p><a href="{{link}}">Compléter mon profil</a></p>',
      vars: ['firstName', 'percent', 'missing', 'link'],
    },
    bell: { title: 'Complétez votre profil ({{percent}} %)', body: 'Il manque : {{missing}}.' },
    conversion: 'Profil complété après le rappel',
  },
  {
    key: 'welcome_d3',
    group: 'engagement',
    label: 'Accueil J+3',
    description: 'Premier pas guidé selon le profil (praticien, candidat, fournisseur…).',
    trigger: 'X jours après la création du compte',
    audience: 'user',
    priority: 'engagement',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('days', 'Jours après l’inscription', 3, 1, 30, 'jours')],
    prefCategory: 'conseils',
    capped: true,
    email: {
      subject: '{{firstName}}, votre première étape sur Wisal.ma',
      body: '<p>Bonjour {{firstName}},</p><p>Pour un profil {{profil}}, la première étape la plus utile : {{conseil}}.</p><p><a href="{{link}}">C’est parti</a></p>',
      vars: ['firstName', 'profil', 'conseil', 'link'],
    },
    bell: { title: 'Votre première étape sur Wisal.ma', body: '{{conseil}}' },
    conversion: 'Action réalisée (annonce, demande, candidature, commande) après le message',
  },
  {
    key: 'welcome_d7',
    group: 'engagement',
    label: 'Accueil J+7',
    description: 'Une semaine après l’inscription : les rubriques utiles au profil.',
    trigger: 'X jours après la création du compte',
    audience: 'user',
    priority: 'engagement',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'bell',
    channels: ['email', 'bell', 'both'],
    params: [n('days', 'Jours après l’inscription', 7, 2, 60, 'jours')],
    prefCategory: 'conseils',
    capped: true,
    email: {
      subject: 'Ce que Wisal.ma peut faire pour vous',
      body: '<p>Bonjour {{firstName}},</p><p>Une semaine sur Wisal.ma ! Pour aller plus loin : {{conseil}}.</p><p><a href="{{link}}">Découvrir</a></p>',
      vars: ['firstName', 'conseil', 'link'],
    },
    bell: { title: 'Allez plus loin sur Wisal.ma', body: '{{conseil}}' },
    conversion: 'Action réalisée après le message',
  },
  {
    key: 'review_request',
    group: 'engagement',
    label: 'Demande d’avis après commande',
    description: 'Les avis rassurent les acheteurs suivants : demande unique après la livraison.',
    trigger: 'Commande Fournitures livrée depuis X jours, sans avis du client',
    audience: 'user',
    priority: 'engagement',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('days', 'Jours après la livraison', 5, 1, 60, 'jours')],
    prefCategory: 'conseils',
    capped: true,
    email: {
      subject: 'Votre avis sur la commande {{code}}',
      body: '<p>Bonjour {{firstName}},</p><p>Votre commande {{code}} vous a-t-elle donné satisfaction ? Votre avis aide les autres praticiens à choisir.</p><p><a href="{{link}}">Donner mon avis</a></p>',
      vars: ['firstName', 'code', 'link'],
    },
    bell: { title: 'Votre avis sur la commande {{code}}', body: 'Une minute pour aider les autres praticiens.' },
    conversion: 'Avis publié après la demande',
  },
  {
    key: 'reactivation',
    group: 'engagement',
    label: 'Réactivation des comptes inactifs',
    description: 'Un compte qui ne revient plus est un lead perdu : rappel personnalisé (nouveautés dans sa rubrique et sa ville, offres ou candidats correspondant à ses tags) avec reconnexion par code en un clic, puis une seconde tentative. Précède le cycle d’anonymisation (loi 09-08).',
    trigger: 'Aucune connexion depuis X mois ; seconde tentative après Y mois',
    audience: 'user',
    priority: 'engagement',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [
      n('firstMonths', 'Première tentative après', 6, 1, 60, 'mois sans connexion'),
      n('secondMonths', 'Seconde tentative après', 12, 2, 60, 'mois sans connexion'),
      n('maxPerRun', 'Comptes contactés par jour au plus', 200, 1, 5000, '', 'Étale les envois (quota Resend, cadence d’envoi).'),
      { key: 'fallback', label: 'Texte si aucune nouveauté personnalisée', type: 'text', maxLength: 200, default: 'De nouvelles annonces, formations et offres d’emploi sont publiées chaque semaine.' },
    ],
    prefCategory: 'conseils',
    capped: true,
    email: {
      subject: '{{firstName}}, du nouveau sur Wisal.ma depuis votre dernière visite',
      body: '<p>Bonjour {{firstName}},</p><p>Depuis votre dernière visite, voici ce qui pourrait vous intéresser :</p>{{nouveautesHtml}}<p>Reconnectez-vous en un clic, sans mot de passe : un code arrive dans votre boîte mail.</p><p><a href="{{link}}">Me reconnecter</a></p>',
      vars: ['firstName', 'nouveautesHtml', 'resume', 'link'],
    },
    extraEmails: [
      {
        key: 'relance',
        label: 'Seconde tentative',
        subject: '{{firstName}}, votre compte Wisal.ma vous attend',
        body: '<p>Bonjour {{firstName}},</p><p>Cela fait un moment ! Voici ce qui vous attend sur Wisal.ma :</p>{{nouveautesHtml}}<p>Votre compte est toujours là : reconnectez-vous en un clic, sans mot de passe.</p><p><a href="{{link}}">Me reconnecter</a></p>',
        vars: ['firstName', 'nouveautesHtml', 'resume', 'link'],
      },
    ],
    bell: { title: 'Du nouveau depuis votre dernière visite', body: '{{resume}}' },
    conversion: 'Réactivé : connexion après le message (fenêtre de mesure)',
  },
  {
    key: 'newsletter_monthly',
    group: 'engagement',
    label: 'Newsletter mensuelle',
    description: 'Brouillon préparé automatiquement (articles, annonces, formations du mois), relu et validé par l’équipe ; envoi en mode Pro seulement.',
    trigger: 'Le X du mois : brouillon ; envoi après validation de l’équipe',
    audience: 'user',
    priority: 'marketing',
    cadence: 'monthly',
    defaultEnabled: true,
    defaultChannel: 'email',
    channels: ['email'],
    params: [n('dayOfMonth', 'Jour de préparation du brouillon', 1, 1, 28), n('maxItems', 'Éléments par section', 5, 1, 10)],
    prefCategory: 'newsletter',
    capped: false,
    email: {
      subject: 'Wisal.ma — l’essentiel de {{mois}}',
      body: '<p>Bonjour,</p><p>Voici l’essentiel du mois sur Wisal.ma.</p>{{sommaireHtml}}<p><a href="{{link}}">Tout voir sur Wisal.ma</a></p>',
      vars: ['mois', 'sommaireHtml', 'link'],
    },
    tag: 'newsletter_issue',
  },
  // ------------------------------------------------------------------ Qualité et modération
  {
    key: 'listing_prescreen',
    group: 'quality',
    label: 'Pré-tri des annonces',
    description: 'Chaque annonce soumise est analysée (doublon, coordonnées dans le texte, mots interdits) : la file de modération montre d’abord les plus suspectes.',
    trigger: 'Annonce en attente de modération (nouvelle ou modifiée)',
    audience: 'team',
    priority: 'business',
    cadence: 'frequent',
    defaultEnabled: true,
    defaultChannel: 'bell',
    channels: ['none', 'bell', 'both'],
    params: [
      { key: 'bannedWords', label: 'Mots et expressions interdits', type: 'list', maxItems: 200, default: DEFAULT_BANNED_WORDS },
      n('alertScore', 'Prévenir l’équipe à partir du score', 60, 10, 200, 'points'),
      n('duplicateDays', 'Chercher les doublons sur', 90, 1, 365, 'jours'),
    ],
    capped: false,
    teamCategory: 'moderation_queue',
    email: {
      subject: 'Annonce à vérifier en priorité : {{title}}',
      body: '<p>L’annonce « {{title}} » ({{rubric}}) a obtenu un score de {{score}} au pré-tri : {{motifs}}.</p><p><a href="{{link}}">Ouvrir la modération</a></p>',
      vars: ['title', 'rubric', 'score', 'motifs', 'link'],
    },
    bell: { title: 'Annonce suspecte : {{title}}', body: 'Score {{score}} — {{motifs}}' },
  },
  {
    key: 'verification_reminder',
    group: 'quality',
    label: 'Vérifications en attente',
    description: 'Laboratoires, structures, professionnels et praticiens attendent leur badge « Vérifié » : rappel à l’équipe.',
    trigger: 'Demandes de vérification en attente depuis plus de X heures (une fois par jour)',
    audience: 'team',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'bell',
    channels: ['email', 'bell', 'both'],
    params: [n('hours', 'En attente depuis plus de', 48, 1, 720, 'heures')],
    capped: false,
    teamCategory: 'moderation_queue',
    email: {
      subject: '{{count}} vérification(s) en attente',
      body: '<p>{{count}} demande(s) de vérification attendent depuis plus de {{hours}} heures : {{detail}}.</p><p><a href="{{link}}">Traiter les vérifications</a></p>',
      vars: ['count', 'hours', 'detail', 'link'],
    },
    bell: { title: '{{count}} vérification(s) en attente', body: '{{detail}}' },
  },
  {
    key: 'inactive_accounts',
    group: 'quality',
    label: 'Comptes inactifs (loi 09-08)',
    description: 'Minimisation des données (loi 09-08), après la campagne de réactivation : avertissement après 24 mois sans connexion, dernier rappel à J-7, puis anonymisation 30 jours après l’avertissement. Une connexion fait sortir le compte du cycle. Activé le 21/12/2026 (durées validées par le client, inscrites dans la politique de confidentialité).',
    trigger: 'Aucune connexion depuis X mois : avertissement ; dernier rappel J-7 ; anonymisation Y jours après le premier avertissement',
    audience: 'user',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'email',
    channels: ['email', 'both'],
    params: [
      n('inactiveMonths', 'Inactivité avant le premier avertissement', 24, 6, 120, 'mois'),
      n('graceDays', 'Délai entre le premier avertissement et l’anonymisation', 30, 7, 180, 'jours'),
      n('finalNoticeDays', 'Dernier rappel avant l’anonymisation', 7, 1, 30, 'jours'),
      n('maxPerRun', 'Comptes traités par jour au plus', 50, 1, 1000),
    ],
    capped: false,
    email: {
      subject: 'Votre compte Wisal.ma sera anonymisé le {{date}}',
      body: '<p>Bonjour {{firstName}},</p><p>Vous ne vous êtes pas connecté(e) à Wisal.ma depuis plus de {{months}} mois. Conformément à la loi 09-08, vos données personnelles seront anonymisées le {{date}}.</p><p>Pour garder votre compte, il suffit de vous connecter avant cette date : un code reçu par e-mail suffit, sans mot de passe.</p><p><a href="{{link}}">Garder mon compte</a></p>',
      vars: ['firstName', 'months', 'date', 'link'],
    },
    extraEmails: [
      {
        key: 'rappel',
        label: 'Dernier rappel (J-7)',
        subject: 'Dernier rappel : votre compte Wisal.ma sera anonymisé le {{date}}',
        body: '<p>Bonjour {{firstName}},</p><p>Sans connexion de votre part, vos données personnelles seront anonymisées le {{date}} (loi 09-08). Vos annonces et votre historique ne seront plus accessibles.</p><p><a href="{{link}}">Garder mon compte</a></p>',
        vars: ['firstName', 'months', 'date', 'link'],
      },
    ],
    bell: { title: 'Votre compte sera anonymisé le {{date}}', body: 'Connectez-vous pour le garder.' },
    conversion: 'Reconnexion avant l’anonymisation (sortie du cycle)',
  },
  // ------------------------------------------------------------------ Exploitation
  {
    key: 'weekly_report',
    group: 'ops',
    label: 'Rapport hebdomadaire de l’équipe',
    description: 'Chaque lundi : inscriptions, leads, ventes, conversions et e-mails consommés sur 7 jours, comparés à la semaine précédente.',
    trigger: 'Chaque lundi à 8 h',
    audience: 'team',
    priority: 'business',
    cadence: 'weekly',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [],
    capped: false,
    teamCategory: 'weekly_report',
    email: {
      subject: 'Wisal.ma — semaine du {{periode}}',
      body: '<p>Les chiffres de la semaine du {{periode}} :</p>{{tableauHtml}}<p><a href="{{link}}">Ouvrir le tableau de bord</a></p>',
      vars: ['periode', 'tableauHtml', 'link'],
    },
    bell: { title: 'Rapport de la semaine du {{periode}}', body: '{{resume}}' },
  },
  {
    key: 'backup_check',
    group: 'ops',
    label: 'Contrôle des sauvegardes',
    description: 'Alerte immédiate si la sauvegarde quotidienne n’a pas réussi (fichier témoin du service « sauvegarde »).',
    trigger: 'Chaque jour : dernière sauvegarde réussie plus ancienne que X heures',
    audience: 'team',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('maxAgeHours', 'Âge maximum de la dernière sauvegarde', 26, 6, 168, 'heures')],
    capped: false,
    teamCategory: 'backup_alert',
    email: {
      subject: 'ALERTE : sauvegarde Wisal en échec',
      body: '<p>{{detail}}</p><p>Vérifiez le service « sauvegarde » dans Dokploy (journaux, espace disque, stockage externe), puis lancez une sauvegarde manuelle : <code>wisal-sauvegarde</code>.</p>',
      vars: ['detail'],
    },
    bell: { title: 'Sauvegarde en échec', body: '{{detail}}' },
  },
  {
    key: 'cms_schedule_late',
    group: 'ops',
    label: 'Publication programmée en retard',
    description: 'Une page programmée n’est pas sortie à l’heure prévue (par exemple : son adresse a été prise entre-temps). L’équipe est prévenue une fois.',
    trigger: 'Page encore programmée X minutes après sa date de publication',
    audience: 'team',
    priority: 'business',
    cadence: 'frequent',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('minutes', 'Retard avant l’alerte', 15, 5, 1440, 'minutes')],
    capped: false,
    teamCategory: 'moderation_queue',
    email: {
      subject: 'Page non publiée : {{titre}}',
      body: '<p>La page « {{titre}} » était programmée pour le {{date}} et n’est toujours pas en ligne.</p><p>Ouvrez-la dans l’admin et publiez-la : le message affiché indique ce qui bloque (le plus souvent, une adresse déjà utilisée).</p>',
      vars: ['titre', 'date'],
    },
    bell: { title: 'Page non publiée : {{titre}}', body: 'Prévue le {{date}}, elle n’est toujours pas en ligne.' },
  },
  {
    key: 'disk_space',
    group: 'ops',
    label: 'Espace disque du serveur',
    description: 'Alerte avant que le disque des fichiers soit plein : les envois de documents sont refusés sous 1 Go libre.',
    trigger: 'Chaque jour : espace libre sous X %',
    audience: 'team',
    priority: 'business',
    cadence: 'daily',
    defaultEnabled: true,
    defaultChannel: 'both',
    channels: ['email', 'bell', 'both'],
    params: [n('minFreePct', 'Espace libre minimum', 10, 1, 50, '%')],
    capped: false,
    teamCategory: 'backup_alert',
    email: {
      subject: 'ALERTE : disque Wisal presque plein ({{pct}} % libre)',
      body: '<p>Il reste {{libre}} libres ({{pct}} %) sur le disque des fichiers.</p><p>Libérez de l’espace ou agrandissez le disque : sous 1 Go libre, les envois de documents sont refusés.</p>',
      vars: ['pct', 'libre'],
    },
    bell: { title: 'Disque presque plein : {{pct}} % libre', body: 'Il reste {{libre}} libres sur le disque des fichiers.' },
  },
  {
    key: 'orphan_files',
    group: 'ops',
    label: 'Ménage du stockage (fichiers orphelins)',
    description: 'Fichiers et documents qui ne servent plus (annonce supprimée, brouillon abandonné, CV remplacé), médias inutilisés et fichiers temporaires, plus la durée de conservation des candidatures (Paramètres → Stockage). Par défaut : quarantaine (fichiers déplacés, récupérables, puis supprimés après le délai) ; mode « rapport seulement » possible.',
    trigger: 'Chaque lundi',
    audience: 'team',
    priority: 'business',
    cadence: 'weekly',
    defaultEnabled: true,
    defaultChannel: 'bell',
    channels: ['none', 'email', 'bell', 'both'],
    params: [
      { key: 'mode', label: 'Action', type: 'select', default: 'quarantine', options: [{ value: 'report', label: 'Rapport seulement' }, { value: 'quarantine', label: 'Quarantaine puis suppression' }] },
      n('graceDays', 'Ne pas toucher aux fichiers de moins de', 7, 1, 90, 'jours'),
      n('purgeDays', 'Supprimer de la quarantaine après', 30, 7, 365, 'jours'),
    ],
    capped: false,
    teamCategory: 'moderation_queue',
    email: {
      subject: 'Fichiers orphelins : {{count}} ({{size}})',
      body: '<p>{{count}} fichier(s) non référencé(s) ({{size}}). Action : {{action}}.</p>',
      vars: ['count', 'size', 'action'],
    },
    bell: { title: 'Fichiers orphelins : {{count}} ({{size}})', body: 'Action : {{action}}.' },
  },
];

export const RULES_BY_KEY: Record<string, RuleDef> = Object.fromEntries(RULES.map((r) => [r.key, r]));

/** Clé du modèle d'e-mail modifiable d'une règle (Contenus → E-mails automatiques et écran Automatisations). */
export const templateKeyOf = (r: RuleDef) => r.templateKey ?? `auto_${r.key}`;
export const tagOf = (r: RuleDef) => r.tag ?? (r.audience === 'team' ? `team_auto_${r.key}` : `auto_${r.key}`);

/** Modèles ajoutés à la liste des e-mails modifiables (variables disponibles). */
export const extraTemplateKey = (r: RuleDef, variant: string) => `auto_${r.key}_${variant}`;
export const AUTOMATION_TEMPLATE_KEYS: Record<string, readonly string[]> = Object.fromEntries([
  ...RULES.filter((r) => r.email && !r.templateKey).map((r) => [templateKeyOf(r), r.email!.vars] as const),
  ...RULES.flatMap((r) => (r.extraEmails ?? []).map((e) => [extraTemplateKey(r, e.key), e.vars] as const)),
]);
/** Libellés des modèles des automatisations (écran Contenus → E-mails automatiques). */
export const AUTOMATION_TEMPLATE_NAMES: Record<string, string> = Object.fromEntries([
  ...RULES.filter((r) => r.email && !r.templateKey).map((r) => [templateKeyOf(r), `Automatisation : ${r.label}`] as const),
  ...RULES.flatMap((r) => (r.extraEmails ?? []).map((e) => [extraTemplateKey(r, e.key), `Automatisation : ${r.label} — ${e.label}`] as const)),
]);

/** Schéma Zod des réglages d'une règle, construit depuis ses champs. */
export function paramsSchema(r: RuleDef) {
  const shape: Record<string, z.ZodType> = {};
  for (const f of r.params) {
    if (f.type === 'number') shape[f.key] = z.number().int().min(f.min).max(f.max);
    else if (f.type === 'boolean') shape[f.key] = z.boolean();
    else if (f.type === 'select') shape[f.key] = z.enum(f.options.map((o) => o.value) as [string, ...string[]]);
    else if (f.type === 'text') shape[f.key] = z.string().trim().min(1).max(f.maxLength);
    else shape[f.key] = z.array(z.string().trim().min(1).max(120)).max(f.maxItems);
  }
  return z.strictObject(shape);
}

export const defaultParams = (r: RuleDef): Record<string, unknown> => Object.fromEntries(r.params.map((f) => [f.key, f.default]));

/** Garde-fous globaux (réglables dans l'admin). */
export const GUARDS_DEFAULT = { weeklyCapPerUser: 3, conversionWindowDays: 14 };
export const guardsSchema = z.strictObject({ weeklyCapPerUser: z.number().int().min(1).max(50), conversionWindowDays: z.number().int().min(1).max(90) });

/** Conseils d'accueil par profil (réglables) : texte et lien de la première étape. */
export const WELCOME_TIPS_DEFAULT: Record<string, { profil: string; d3: string; d7: string; link: string }> = {
  practitioner: { profil: 'praticien', d3: 'publiez votre besoin (local, équipement, financement) et recevez des propositions vérifiées', d7: 'découvrez les formations, les fournitures et les offres d’emploi pour votre cabinet', link: '/espace' },
  owner: { profil: 'propriétaire', d3: 'publiez votre local : notre équipe le relit sous 24 h ouvrées', d7: 'suivez les demandes reçues sur vos annonces depuis votre espace', link: '/espace/annonces' },
  candidate: { profil: 'candidat', d3: 'complétez votre profil et ajoutez votre CV : les recruteurs voient d’abord les profils complets', d7: 'créez une alerte pour recevoir les nouvelles offres', link: '/espace/career/profil' },
  student: { profil: 'étudiant', d3: 'complétez votre profil Campus pour être visible des cabinets qui recrutent', d7: 'consultez les stages et les événements Campus', link: '/espace/career/profil' },
  supplier: { profil: 'fournisseur', d3: 'complétez la fiche de votre structure pour obtenir le badge « Vérifié »', d7: 'publiez vos équipements et suivez vos demandes', link: '/espace' },
  agency: { profil: 'agence immobilière', d3: 'publiez vos locaux adaptés aux cabinets dentaires', d7: 'mettez vos meilleures annonces « À la une »', link: '/espace/annonces' },
  buyer: { profil: 'repreneur', d3: 'créez une alerte pour être prévenu des cabinets à reprendre', d7: 'simulez le financement de votre reprise', link: '/espace/alertes' },
  lab: { profil: 'laboratoire', d3: 'complétez votre fiche laboratoire pour obtenir le badge « Vérifié »', d7: 'suivez vos bons de travail depuis votre espace', link: '/espace/lab/fiche' },
  training_org: { profil: 'organisme de formation', d3: 'publiez votre première formation', d7: 'ajoutez des sessions et suivez vos inscrits', link: '/espace/academy/organisateur' },
  designbuild_pro: { profil: 'architecte ou entreprise de travaux', d3: 'complétez votre profil professionnel et ajoutez vos réalisations', d7: 'répondez aux demandes de conception et de travaux reçues', link: '/espace/pro' },
  advertiser: { profil: 'annonceur', d3: 'publiez votre première annonce', d7: 'mettez votre annonce « À la une » pour plus de visibilité', link: '/espace/annonces' },
  default: { profil: 'professionnel', d3: 'complétez votre profil pour être reconnu par la communauté', d7: 'explorez les rubriques de Wisal.ma', link: '/espace' },
};
export const welcomeTipsSchema = z.record(z.string().regex(/^[a-z_]{2,30}$/), z.strictObject({ profil: z.string().trim().min(2).max(60), d3: z.string().trim().min(5).max(300), d7: z.string().trim().min(5).max(300), link: z.string().regex(/^\/[a-z0-9/_-]*$/) }));

/** Valeurs d'exemple des variables (aperçus de l'admin). */
export const AUTOMATION_SAMPLE: Record<string, string> = {
  firstName: 'Salma',
  reference: 'WSL-2612-0042',
  rubric: 'Équipement',
  hours: '24',
  days: '3',
  stage: 'Devis / offre',
  number: 'DEV-2612-0042',
  total: '12 480 MAD',
  validUntil: '31 décembre 2026',
  count: '3',
  amount: '1 250 MAD',
  object: 'votre commande',
  title: 'Fauteuil dentaire Sirona C8+ (2021)',
  expiresOn: '22 décembre 2026',
  endsOn: '22 décembre 2026',
  listeHtml: '<ul><li>Assistant(e) dentaire — Rabat, 3 an(s) d’expérience (pour « Assistant(e) dentaire — Agdal »)</li><li>Hygiéniste — Salé, 5 an(s) d’expérience (pour « Assistant(e) dentaire — Agdal »)</li></ul>',
  percent: '50',
  missing: 'votre CV, vos compétences',
  profil: 'praticien',
  conseil: WELCOME_TIPS_DEFAULT.practitioner!.d3,
  code: 'CMD-2612-0042',
  mois: 'novembre 2026',
  sommaireHtml: '<h2>À lire</h2><ul><li>Bien choisir son fauteuil dentaire</li></ul><h2>Nouvelles annonces</h2><ul><li>Immobilier : 12 nouvelles annonces</li></ul>',
  score: '80',
  motifs: 'Numéro de téléphone dans le texte ; Mot interdit : « crypto »',
  detail: '2 structure(s), 1 praticien(s)',
  months: '24',
  date: '18 janvier 2027',
  periode: '7 décembre 2026',
  tableauHtml: '<table cellpadding="6"><tr><td>Inscriptions</td><td><strong>42</strong></td><td>+12 %</td></tr><tr><td>Leads reçus</td><td><strong>31</strong></td><td>+5 %</td></tr></table>',
  resume: '42 inscriptions, 31 leads, 6 commandes, 280 e-mails',
  size: '84 Mo',
  action: 'aucune (rapport seulement)',
  nouveautesHtml: '<ul><li>12 nouvelles annonces Immobilier à Rabat</li><li>3 offres d’emploi correspondent à vos compétences</li><li>5 sessions de formation dans les deux prochains mois</li></ul>',
};

/** Exemples propres à une règle quand une variable porte un autre sens ailleurs (ex. « resume »). */
export const AUTOMATION_SAMPLE_BY_RULE: Record<string, Record<string, string>> = {
  reactivation: { resume: '12 nouvelles annonces Immobilier à Rabat · 3 offres d’emploi correspondent à vos compétences' },
};
