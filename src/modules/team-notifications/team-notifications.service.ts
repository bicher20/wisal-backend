import { and, count, desc, eq, gte, inArray, isNull, lte, notExists, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { emailDeliveries, staffNotificationReads, staffNotifications } from '../../db/schema.js';
import { EMAIL_MAX_ATTEMPTS, sendMail, type Mail } from '../../shared/email/mailer.js';
import { layout } from '../../shared/email/templates.js';
import { env, isTest } from '../../config/env.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { getSetting, isSettingStored, setSetting } from '../settings/settings.service.js';

export const TEAM_CATEGORIES = ['new_lead', 'overdue_callback', 'chat_message', 'daily_summary', 'map_quota', 'email_quota', 'weekly_report', 'backup_alert', 'moderation_queue'] as const;
export type TeamCategory = (typeof TEAM_CATEGORIES)[number];
export type CategoryConfig = { enabled: boolean; recipients: string[] };
export type TeamConfig = Record<TeamCategory, CategoryConfig>;

export const CATEGORY_LABELS: Record<TeamCategory, string> = {
  new_lead: 'Nouveaux leads',
  overdue_callback: 'Rappels en retard',
  chat_message: 'Messages du chat',
  daily_summary: 'Résumé quotidien',
  map_quota: 'Quota des cartes Google',
  email_quota: 'Plafond d’envoi des e-mails',
  weekly_report: 'Rapport hebdomadaire',
  backup_alert: 'Alertes de sauvegarde',
  moderation_queue: 'Modération et vérifications',
};

/**
 * Configuration effective. Tant que « notifications.team » n'a jamais été enregistré,
 * l'ancien réglage « leads.teamEmails » alimente les 4 catégories (compatibilité).
 */
export async function getTeamConfig(db: DbOrTx): Promise<TeamConfig> {
  if (await isSettingStored(db, 'notifications.team')) {
    const stored = await getSetting(db, 'notifications.team');
    // Catégorie ajoutée après coup : mêmes destinataires que le résumé quotidien tant qu'elle n'est pas réglée
    return {
      ...stored,
      map_quota: stored.map_quota ?? stored.daily_summary,
      email_quota: stored.email_quota ?? stored.daily_summary,
      // Catégories des automatisations (#55) : mêmes destinataires que le résumé quotidien tant qu'elles ne sont pas réglées
      weekly_report: stored.weekly_report ?? stored.daily_summary,
      backup_alert: stored.backup_alert ?? stored.daily_summary,
      moderation_queue: stored.moderation_queue ?? stored.daily_summary,
    };
  }
  const legacy = await getSetting(db, 'leads.teamEmails');
  const recipients = [...new Set(legacy.map((e) => e.trim().toLowerCase()))];
  return Object.fromEntries(TEAM_CATEGORIES.map((c) => [c, { enabled: true, recipients }])) as TeamConfig;
}

/** Avertissements de configuration pour le tableau de bord : catégorie désactivée ou sans destinataire. */
export type ConfigWarning = { category: TeamCategory; label: string; reason: 'disabled' | 'no_recipients'; message: string };
export function configWarnings(config: TeamConfig): ConfigWarning[] {
  return TEAM_CATEGORIES.flatMap((category): ConfigWarning[] => {
    const c = config[category];
    if (!c.enabled) return [{ category, label: CATEGORY_LABELS[category], reason: 'disabled', message: `Emails « ${CATEGORY_LABELS[category]} » désactivés.` }];
    if (c.recipients.length === 0) return [{ category, label: CATEGORY_LABELS[category], reason: 'no_recipients', message: `Aucun destinataire pour « ${CATEGORY_LABELS[category]} » : aucun email n'est envoyé.` }];
    return [];
  });
}

export async function updateCategory(db: Db, category: TeamCategory, input: CategoryConfig, actorId: string, ip?: string) {
  const current = await getTeamConfig(db);
  const next: TeamConfig = { ...current, ...(await setSetting(db, 'notifications.team', { ...current, [category]: input }, actorId)) };
  await audit(db, { actorId, action: 'notifications.team_updated', targetType: 'setting', targetId: `notifications.team.${category}`, meta: { before: current[category], after: next[category] }, ip });
  return next;
}

/** Journalise puis met en file un email de l'équipe (une ligne par destinataire). */
async function sendLogged(db: DbOrTx, category: TeamCategory | null, mail: Omit<Mail, 'deliveryId'> & { tag: string }, isTestMail = false) {
  const [row] = await db
    .insert(emailDeliveries)
    .values({ category, template: mail.tag, recipients: [mail.to], subject: mail.subject, maxAttempts: isTest ? 1 : EMAIL_MAX_ATTEMPTS, isTest: isTestMail, audience: 'team' })
    .returning({ id: emailDeliveries.id });
  try {
    await sendMail({ ...mail, deliveryId: row!.id });
  } catch (err) {
    // Échec déjà inscrit au journal ; un destinataire en erreur ne bloque pas les autres
    logger.error({ err, deliveryId: row!.id }, 'Échec email équipe');
  }
  return row!.id;
}

export type TeamEvent = {
  title: string;
  summary?: string | undefined;
  /** Lien dans l'admin (chemin relatif, ex. /crm/leads/<id>). */
  link?: string | undefined;
  payload?: Record<string, unknown>;
  email: { subject: string; html: string; text: string; tag: string };
  /** Destinataires en plus de la configuration (ex. commercial attribué), seulement si la catégorie envoie des emails. */
  extraRecipients?: string[];
};

/**
 * Notifie l'équipe : l'événement est TOUJOURS inscrit au centre de notifications ;
 * l'email part seulement si la catégorie est activée et a au moins un destinataire configuré.
 */
export async function notifyTeam(db: Db, category: TeamCategory, event: TeamEvent) {
  const config = (await getTeamConfig(db))[category];
  const outcome = !config.enabled ? 'skipped_disabled' : config.recipients.length === 0 ? 'skipped_no_recipients' : 'sent';
  const [n] = await db
    .insert(staffNotifications)
    .values({ category, title: event.title, summary: event.summary ?? null, link: event.link ?? null, payload: event.payload ?? {}, emailOutcome: outcome })
    .returning({ id: staffNotifications.id });
  if (outcome !== 'sent') return { notificationId: n!.id, outcome, emails: 0 };
  const recipients = [...new Set([...config.recipients, ...(event.extraRecipients ?? []).map((e) => e.toLowerCase())])];
  for (const to of recipients) await sendLogged(db, category, { to, ...event.email });
  return { notificationId: n!.id, outcome, emails: recipients.length };
}

/** Email de test d'une catégorie, envoyé à ses destinataires configurés. */
export async function sendTestEmail(db: Db, category: TeamCategory, actorId: string, ip?: string) {
  const config = (await getTeamConfig(db))[category];
  if (config.recipients.length === 0) throw AppError.conflict('NO_RECIPIENTS', 'Ajoutez au moins un destinataire avant d’envoyer un test.');
  const subject = `[Test] Notifications « ${CATEGORY_LABELS[category]} » — Wisal`;
  const body = `Cet email confirme que les notifications « ${CATEGORY_LABELS[category]} » arrivent bien à cette adresse.${config.enabled ? '' : ' Attention : cette catégorie est actuellement désactivée.'}`;
  const ids: string[] = [];
  for (const to of config.recipients) {
    ids.push(await sendLogged(db, category, { to, subject, html: layout(subject, `<p>${body}</p><p><a href="${env.ADMIN_URL}/parametres/notifications" style="color:#0b5fa5">Régler les notifications</a></p>`), text: `${subject}\n\n${body}`, tag: 'team_test' }, true));
  }
  await audit(db, { actorId, action: 'notifications.test_sent', targetType: 'setting', targetId: `notifications.team.${category}`, meta: { recipients: config.recipients.length }, ip });
  const rows = await db.select({ id: emailDeliveries.id, status: emailDeliveries.status, recipients: emailDeliveries.recipients, lastError: emailDeliveries.lastError }).from(emailDeliveries).where(inArray(emailDeliveries.id, ids));
  return { deliveries: rows };
}

// ------------------------------------------------------------------ Centre de notifications

export async function listFeed(db: Db, userId: string, f: { category?: TeamCategory | undefined; unread?: boolean | undefined; limit: number; offset: number }) {
  const read = db.select({ x: sql`1` }).from(staffNotificationReads).where(and(eq(staffNotificationReads.notificationId, staffNotifications.id), eq(staffNotificationReads.userId, userId)));
  const where: SQL[] = [];
  if (f.category) where.push(eq(staffNotifications.category, f.category));
  if (f.unread) where.push(notExists(read));
  const items = await db
    .select({
      id: staffNotifications.id,
      category: staffNotifications.category,
      title: staffNotifications.title,
      summary: staffNotifications.summary,
      link: staffNotifications.link,
      payload: staffNotifications.payload,
      emailOutcome: staffNotifications.emailOutcome,
      createdAt: staffNotifications.createdAt,
      readAt: staffNotificationReads.readAt,
    })
    .from(staffNotifications)
    .leftJoin(staffNotificationReads, and(eq(staffNotificationReads.notificationId, staffNotifications.id), eq(staffNotificationReads.userId, userId)))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(staffNotifications.createdAt))
    .limit(f.limit)
    .offset(f.offset);
  const [{ unread }] = (await db
    .select({ unread: count() })
    .from(staffNotifications)
    .leftJoin(staffNotificationReads, and(eq(staffNotificationReads.notificationId, staffNotifications.id), eq(staffNotificationReads.userId, userId)))
    .where(isNull(staffNotificationReads.userId))) as [{ unread: number }];
  return { items: items.map((i) => ({ ...i, read: i.readAt !== null })), unread };
}

export async function markRead(db: Db, userId: string, ids: string[] | 'all') {
  const targets =
    ids === 'all'
      ? (await db.select({ id: staffNotifications.id }).from(staffNotifications)).map((r) => r.id)
      : (await db.select({ id: staffNotifications.id }).from(staffNotifications).where(inArray(staffNotifications.id, ids))).map((r) => r.id);
  if (targets.length === 0) return;
  await db
    .insert(staffNotificationReads)
    .values(targets.map((notificationId) => ({ notificationId, userId })))
    .onConflictDoNothing();
}

// ------------------------------------------------------------------ Journal des envois

export async function listDeliveries(
  db: Db,
  f: { category?: TeamCategory | undefined; status?: 'queued' | 'sent' | 'failed' | 'deferred' | 'delivered' | 'bounced' | 'complained' | 'delivery_failed' | 'suppressed' | undefined; from?: Date | undefined; to?: Date | undefined; limit: number; offset: number },
) {
  // Journal de l'équipe : e-mails de l'équipe seulement (le journal complet est dans l'écran « E-mails »)
  const where: SQL[] = [eq(emailDeliveries.audience, 'team')];
  if (f.category) where.push(eq(emailDeliveries.category, f.category));
  if (f.status) where.push(eq(emailDeliveries.status, f.status));
  if (f.from) where.push(gte(emailDeliveries.createdAt, f.from));
  if (f.to) where.push(lte(emailDeliveries.createdAt, f.to));
  const cond = where.length ? and(...where) : undefined;
  const items = await db.select().from(emailDeliveries).where(cond).orderBy(desc(emailDeliveries.createdAt)).limit(f.limit).offset(f.offset);
  const [{ total }] = (await db.select({ total: count() }).from(emailDeliveries).where(cond)) as [{ total: number }];
  return { items, total, limit: f.limit, offset: f.offset };
}
