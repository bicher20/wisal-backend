/**
 * Classement des e-mails (décision #48, offre gratuite Resend) — API interne pour tout module qui envoie :
 *   sendMail({ to, subject, html, text, tag, priority: 'critical' | 'business' | 'engagement' | 'marketing' })
 * Sans `priority`, elle est déduite du `tag` (tableaux ci-dessous).
 *
 * - critical   : toujours envoyé (codes, mot de passe, invitation de l'équipe, commandes, paiements et reçus) ;
 * - business   : valeur directe pour l'activité (leads, devis, candidatures, réponses, notifications de l'équipe) :
 *                reporté seulement quand le plafond du jour ou du mois est atteint ;
 * - engagement : relances et contenus utiles (alertes de recherche, résumés, rappels) : reporté au lendemain
 *                au-delà de `engagementDeferPct` % du plafond du jour (80 % par défaut) ;
 * - marketing  : newsletter, campagnes : reporté au-delà de `marketingDeferPct` % (50 % par défaut).
 * engagement et marketing vers un utilisateur sont non transactionnels : lien et en-têtes de désinscription en un clic.
 * En « mode Pro » (réglage emails.quota.proMode), seul le plafond mensuel s'applique.
 */
import { masquerObjet } from './liens.js';

export const EMAIL_PRIORITIES = ['critical', 'business', 'engagement', 'marketing'] as const;
export type EmailPriority = (typeof EMAIL_PRIORITIES)[number];
export type EmailAudience = 'user' | 'team';

/** Anciennes valeurs (premier jet du 18/12) acceptées : normal → business, low → engagement. */
export function normalizePriority(p: string | undefined | null): EmailPriority | undefined {
  if (!p) return undefined;
  if (p === 'normal') return 'business';
  if (p === 'low') return 'engagement';
  return (EMAIL_PRIORITIES as readonly string[]).includes(p) ? (p as EmailPriority) : undefined;
}

/** Codes à usage unique : jamais stockés pour un renvoi, jamais reportés (un code périmé ne sert à rien). */
export const CODE_TAGS = new Set(['verify_email', 'reset_password', 'login_otp', 'login_code', 'staff_invite', 'account_invite']);
/**
 * Liens qui agissent au nom du destinataire, valables bien plus longtemps qu'un code : leur contenu n'est jamais gardé non plus (U3), mais
 * ils partent même en retard. Une invitation perdue se renvoie depuis la liste de la structure.
 */
const LIENS_PERSONNELS = new Set(['organization_invite', 'newsletter_confirm']);
const CRITICAL_PREFIXES = ['supply_order_', 'lab_order_', 'payment_', 'receipt_', 'invoice_'];
const CRITICAL_TAGS = new Set([...CODE_TAGS, 'organization_invite', 'academy_registration', 'academy_promoted', 'test_envoi']);
const ENGAGEMENT_TAGS = new Set(['daily_digest', 'search_alert', 'career_application_reminder']);
// Les rappels Academy (J-7, J-1) restent « business » : ils font venir les inscrits à des sessions payées
const ENGAGEMENT_PREFIXES = ['digest_', 'reminder_'];
const MARKETING_TAGS = new Set(['newsletter']);
const MARKETING_PREFIXES = ['newsletter_issue', 'campaign_', 'marketing_'];
const TEAM_TAGS = new Set(['lead_alert', 'lead_sla', 'lead_recontact', 'lead_update', 'chat_team', 'daily_digest', 'team_test', 'geo-quota', 'email_quota', 'system_alert', 'refund_review']);

/** Validité d'un code (minutes) : un code reçu après ne marche plus, il n'est donc jamais envoyé. */
export const CODE_VALIDITE_MIN = 10;

/** Validité d'une invitation dans une structure (jours) : son lien ne marche plus ensuite. */
export const INVITATION_JOURS = 7;
/** Durée (minutes) au-delà de laquelle un e-mail resté en attente ne part plus : son code ou son lien ne vaut plus rien (W4). */
export const validiteMin = (tag: string | undefined): number | null => (isCodeTag(tag) ? CODE_VALIDITE_MIN : tag === 'organization_invite' ? INVITATION_JOURS * 1440 : null);

export const isCodeTag = (tag: string | undefined) => !!tag && CODE_TAGS.has(tag);
/** Contenu recopié dans le journal, donc lisible et renvoyable depuis l'admin. */
export const contenuGarde = (tag: string | undefined) => !isCodeTag(tag) && !LIENS_PERSONNELS.has(tag ?? '');

export function priorityFor(tag: string | undefined): EmailPriority {
  if (!tag) return 'business';
  if (CRITICAL_TAGS.has(tag) || CRITICAL_PREFIXES.some((p) => tag.startsWith(p))) return 'critical';
  if (MARKETING_TAGS.has(tag) || MARKETING_PREFIXES.some((p) => tag.startsWith(p))) return 'marketing';
  if (ENGAGEMENT_TAGS.has(tag) || ENGAGEMENT_PREFIXES.some((p) => tag.startsWith(p))) return 'engagement';
  return 'business';
}

export function audienceFor(tag: string | undefined): EmailAudience {
  return tag && TEAM_TAGS.has(tag) ? 'team' : 'user';
}

/** Non transactionnel (désinscription en un clic) : engagement ou marketing, destinataire hors équipe. */
export const isBulk = (priority: EmailPriority, audience: EmailAudience) => (priority === 'engagement' || priority === 'marketing') && audience === 'user';

/** Objet affiché dans le journal : chiffres des codes masqués (le journal ne doit jamais révéler un code). */
export function journalSubject(subject: string, tag: string | undefined): string {
  return isCodeTag(tag) ? subject.replace(/\d{4,8}/g, '••••••') : masquerObjet(subject);
}
