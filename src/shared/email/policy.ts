/**
 * Classement des e-mails (décision #48, offre gratuite Resend) :
 * - critique : toujours envoyé (codes, mot de passe, invitation de l'équipe, commandes, paiements et reçus) ;
 * - normal : notifications (reporté seulement quand le plafond du jour ou du mois est atteint) ;
 * - faible : résumés, alertes de recherche, newsletter — reporté au lendemain au-delà de 80 % du plafond du jour.
 * Les e-mails « faibles » destinés aux utilisateurs sont non transactionnels : lien et en-têtes de désinscription.
 */
export type EmailPriority = 'critical' | 'normal' | 'low';
export type EmailAudience = 'user' | 'team';

/** Codes à usage unique : jamais stockés pour un renvoi, jamais reportés (un code périmé ne sert à rien). */
const CODE_TAGS = new Set(['verify_email', 'reset_password', 'login_otp', 'login_code', 'staff_invite']);
const CRITICAL_PREFIXES = ['supply_order_', 'lab_order_', 'payment_', 'receipt_', 'invoice_'];
const CRITICAL_TAGS = new Set([...CODE_TAGS, 'academy_registration', 'academy_promoted', 'test_envoi']);
const LOW_TAGS = new Set(['daily_digest', 'search_alert', 'career_application_reminder', 'newsletter']);
const LOW_PREFIXES = ['newsletter_issue', 'digest_'];
const TEAM_TAGS = new Set(['lead_alert', 'lead_sla', 'chat_team', 'daily_digest', 'team_test', 'geo-quota', 'email_quota']);

export const isCodeTag = (tag: string | undefined) => !!tag && CODE_TAGS.has(tag);

export function priorityFor(tag: string | undefined): EmailPriority {
  if (!tag) return 'normal';
  if (CRITICAL_TAGS.has(tag) || CRITICAL_PREFIXES.some((p) => tag.startsWith(p))) return 'critical';
  if (LOW_TAGS.has(tag) || LOW_PREFIXES.some((p) => tag.startsWith(p))) return 'low';
  return 'normal';
}

export function audienceFor(tag: string | undefined): EmailAudience {
  return tag && TEAM_TAGS.has(tag) ? 'team' : 'user';
}

/** Non transactionnel (désinscription en un clic) : priorité faible et destinataire hors équipe. */
export const isBulk = (priority: EmailPriority, audience: EmailAudience) => priority === 'low' && audience === 'user';

/** Objet affiché dans le journal : chiffres des codes masqués (le journal ne doit jamais révéler un code). */
export function journalSubject(subject: string, tag: string | undefined): string {
  return isCodeTag(tag) ? subject.replace(/\d{4,8}/g, '••••••') : subject;
}
