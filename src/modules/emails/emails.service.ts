import { and, count, desc, eq, gte, ilike, isNotNull, lt, lte, sql, type SQL } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { emailDeliveries, emailSuppressions, emailUsage } from '../../db/schema.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { masquerLiens } from '../../shared/email/liens.js';
import { normalizePriority, type EmailPriority } from '../../shared/email/policy.js';
import { audit } from '../audit/audit.service.js';
import { adresseDeRenvoi } from './emails.adresse.js';
import { getSetting } from '../settings/settings.service.js';

/**
 * Offre gratuite Resend (décision #48) : compteurs jour/mois, plafonds réglables, priorités, alertes,
 * liste de suppression, journal et renvoi. Périodes en UTC (Resend compte en UTC).
 */

export const dayPeriod = (now = new Date()) => now.toISOString().slice(0, 10);
export const monthPeriod = (now = new Date()) => now.toISOString().slice(0, 7);

/** Début de la période suivante (jour ou mois, UTC) + 5 minutes de marge. */
export function nextPeriodStart(kind: 'day' | 'month', now = new Date()): Date {
  const d = kind === 'day' ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return new Date(d.getTime() + 5 * 60_000);
}

export async function usageCounts(db: DbOrTx, now = new Date()) {
  const rows = await db
    .select({ kind: emailUsage.kind, count: emailUsage.count })
    .from(emailUsage)
    .where(sql`(${emailUsage.kind} = 'day' and ${emailUsage.period} = ${dayPeriod(now)}) or (${emailUsage.kind} = 'month' and ${emailUsage.period} = ${monthPeriod(now)})`);
  return { day: rows.find((r) => r.kind === 'day')?.count ?? 0, month: rows.find((r) => r.kind === 'month')?.count ?? 0 };
}

export type QuotaDecision = { defer: false } | { defer: true; until: Date; reason: string };

const LABEL: Record<EmailPriority, string> = { critical: 'critique', business: 'business', engagement: 'engagement', marketing: 'marketing' };

/**
 * Part des plafonds gardée pour les codes de connexion (décision du 27/12/2026) : tout le reste s'arrête avant, l'inscription en dernier.
 * Sans elle, des envois ordinaires, ou des inscriptions inventées, épuisaient le quota et plus personne ne pouvait se connecter.
 */
const PCT_BUSINESS = 90;
const PCT_INSCRIPTION = 95;

/**
 * Règles (voir src/shared/email/policy.ts) :
 * - critical : toujours envoyé, sauf un code d'inscription au-delà de 95 % (perdu s'il était reporté : l'appelant le dit en échec) ;
 * - business : reporté à 90 % du plafond du jour (→ lendemain) ou du mois (→ mois suivant) ;
 * - engagement / marketing : reportés au-delà de engagementDeferPct / marketingDeferPct %, 90 au plus.
 * Mode Pro (offre Pro de Resend, sans limite par jour) : seul le plafond du mois compte.
 */
type Quota = { dailyCap: number; monthlyCap: number; proMode: boolean; engagementDeferPct: number; marketingDeferPct: number };
function pctFor(cfg: Quota, priority: EmailPriority, tag?: string): number | null {
  if (tag === 'verify_email') return PCT_INSCRIPTION;
  if (priority === 'critical') return null;
  return Math.min(PCT_BUSINESS, priority === 'engagement' ? cfg.engagementDeferPct : priority === 'marketing' ? cfg.marketingDeferPct : 100);
}

export async function quotaDecision(db: DbOrTx, priority: EmailPriority, now = new Date(), tag?: string): Promise<QuotaDecision> {
  const cfg = await getSetting(db, 'emails.quota');
  const pct = pctFor(cfg, priority, tag);
  if (pct === null) return { defer: false };
  const { day, month } = await usageCounts(db, now);
  const share = `(${pct} % pour la priorité ${LABEL[priority]}) `;
  if (month >= (cfg.monthlyCap * pct) / 100) return { defer: true, until: nextPeriodStart('month', now), reason: `Plafond mensuel ${share}atteint : ${month}/${cfg.monthlyCap}` };
  if (!cfg.proMode && day >= (cfg.dailyCap * pct) / 100) return { defer: true, until: nextPeriodStart('day', now), reason: `Plafond du jour ${share}atteint : ${day}/${cfg.dailyCap}` };
  return { defer: false };
}

async function bump(db: DbOrTx, kind: 'day' | 'month', period: string, n: number) {
  await db
    .insert(emailUsage)
    .values({ kind, period, count: Math.max(0, n) })
    .onConflictDoUpdate({ target: [emailUsage.kind, emailUsage.period], set: { count: sql`greatest(0, ${emailUsage.count} + ${n})`, updatedAt: sql`now()` } });
}

/**
 * Compte l'e-mail AVANT de l'envoyer, sous le verrou des compteurs : cinq envois simultanés ne lisent plus tous « 99 sur 100 ».
 * `rendre` : l'envoi a échoué, l'unité est rendue à la même période.
 */
export async function reserveSend(db: Db, priority: EmailPriority, tag?: string, now = new Date()): Promise<{ decision: QuotaDecision; rendre: () => Promise<void> }> {
  const periods = [['day', dayPeriod(now)], ['month', monthPeriod(now)]] as const;
  const count = async (n: number) => db.transaction(async (tx) => {
    // La mise à jour verrouille la ligne du jour jusqu'à la validation : la décision lit donc les comptes à jour
    for (const [kind, period] of periods) await bump(tx, kind, period, 0);
    const decision = n > 0 ? await quotaDecision(tx, priority, now, tag) : ({ defer: false } as const);
    if (!decision.defer) for (const [kind, period] of periods) await bump(tx, kind, period, n);
    return decision;
  });
  return { decision: await count(1), rendre: async () => void (await count(-1)) };
}

/**
 * Seuils d'alerte vérifiés sans nouvel envoi (admin-18) : après une modification du plafond (abaissé sous la
 * consommation du jour ou du mois), à chaque envoi et à chaque report pour quota. L'alerte reste unique par période.
 */
export async function checkQuotaThresholds(db: Db, now = new Date()) {
  const cfg = await getSetting(db, 'emails.quota');
  const { day, month } = await usageCounts(db, now);
  for (const [kind, value, cap] of [['day', day, cfg.dailyCap], ['month', month, cfg.monthlyCap]] as const) {
    if (kind === 'day' && cfg.proMode) continue;
    if (value > 0 && value >= (cap * cfg.alertPct) / 100) await maybeAlert(db, kind, kind === 'day' ? dayPeriod(now) : monthPeriod(now), value, cap, cfg.alertPct);
  }
}

/** Resend a répondu « quota atteint » : le compteur local est remonté au plafond (envois hors application, ex. tests). */
export async function syncQuotaExhausted(db: Db, kind: 'day' | 'month', now = new Date()) {
  const cfg = await getSetting(db, 'emails.quota');
  const cap = kind === 'day' ? cfg.dailyCap : cfg.monthlyCap;
  const period = kind === 'day' ? dayPeriod(now) : monthPeriod(now);
  await db
    .insert(emailUsage)
    .values({ kind, period, count: cap })
    .onConflictDoUpdate({ target: [emailUsage.kind, emailUsage.period], set: { count: sql`greatest(${emailUsage.count}, ${cap})`, updatedAt: sql`now()` } });
  await maybeAlert(db, kind, period, cap, cap, cfg.alertPct);
}

async function maybeAlert(db: Db, kind: 'day' | 'month', period: string, value: number, cap: number, alertPct: number) {
  const marked = await db
    .update(emailUsage)
    .set({ alertedAt: sql`now()` })
    .where(and(eq(emailUsage.kind, kind), eq(emailUsage.period, period), sql`${emailUsage.alertedAt} is null`))
    .returning({ kind: emailUsage.kind });
  if (!marked.length) return;
  const vars = { pct: Math.round((value / cap) * 100), day: kind === 'day' ? '1' : '', period, value, cap, alertPct, link: `${env.ADMIN_URL}/emails` };
  logger.warn({ emails: { kind, period, value, cap } }, 'quota e-mails : seuil atteint');
  await audit(db, { actorId: null, action: 'emails.quota_threshold', targetType: 'emails', targetId: `${kind}:${period}`, meta: { value, cap, alertPct } });
  try {
    const { notifyTeam } = await import('../team-notifications/team-notifications.service.js');
    const { renderMail } = await import('./emails.templates.js');
    const { teamText } = await import('../notifications/notifications.service.js');
    const mail = await renderMail(db, 'email_quota', vars);
    await notifyTeam(db, 'email_quota', {
      ...(await teamText(db, kind === 'day' ? 'equipe.quota_emails_jour' : 'equipe.quota_emails_mois', vars)),
      link: '/emails',
      payload: { kind, period, value, cap },
      email: { ...mail, tag: 'email_quota' },
    });
  } catch (err) {
    logger.error({ err }, 'alerte quota e-mails : notification impossible');
  }
}

export async function usageReport(db: DbOrTx, now = new Date()) {
  const cfg = await getSetting(db, 'emails.quota');
  const { day, month } = await usageCounts(db, now);
  const [{ deferred }] = (await db.select({ deferred: count() }).from(emailDeliveries).where(eq(emailDeliveries.status, 'deferred'))) as [{ deferred: number }];
  const last30 = await db
    .select({ period: emailUsage.period, count: emailUsage.count })
    .from(emailUsage)
    .where(and(eq(emailUsage.kind, 'day'), gte(emailUsage.period, dayPeriod(new Date(now.getTime() - 29 * 86400_000)))))
    .orderBy(emailUsage.period);
  const pct = (v: number, cap: number) => Math.round((v / cap) * 1000) / 10;
  return {
    config: cfg,
    day: { period: dayPeriod(now), count: day, cap: cfg.dailyCap, pct: pct(day, cfg.dailyCap), engagementDeferred: !cfg.proMode && day >= (cfg.dailyCap * cfg.engagementDeferPct) / 100, marketingDeferred: !cfg.proMode && day >= (cfg.dailyCap * cfg.marketingDeferPct) / 100 },
    month: { period: monthPeriod(now), count: month, cap: cfg.monthlyCap, pct: pct(month, cfg.monthlyCap) },
    deferred,
    history: last30,
  };
}

// ------------------------------------------------------------------ Liste de suppression

const BLOCKS: Record<string, EmailPriority[]> = {
  bounce: ['critical', 'business', 'engagement', 'marketing'],
  complaint: ['business', 'engagement', 'marketing'],
  manual: ['business', 'engagement', 'marketing'],
  unsubscribe: ['engagement', 'marketing'],
};

/** Raison du blocage si l'adresse ne doit pas recevoir un e-mail de cette priorité, sinon null. */
export async function suppressionFor(db: DbOrTx, email: string, priority: EmailPriority): Promise<string | null> {
  const [row] = await db.select({ reason: emailSuppressions.reason }).from(emailSuppressions).where(eq(emailSuppressions.email, email.trim().toLowerCase()));
  return row && BLOCKS[row.reason]?.includes(priority) ? row.reason : null;
}

/** Ajoute une adresse ; une raison plus forte remplace une plus faible (désinscription → plainte → rejet définitif). */
export async function suppress(db: DbOrTx, email: string, reason: 'bounce' | 'complaint' | 'unsubscribe' | 'manual', detail?: string) {
  const rank = { unsubscribe: 0, manual: 1, complaint: 2, bounce: 3 } as const;
  const addr = email.trim().toLowerCase();
  const [cur] = await db.select().from(emailSuppressions).where(eq(emailSuppressions.email, addr));
  if (cur && rank[cur.reason as keyof typeof rank] >= rank[reason]) return cur;
  const [row] = await db
    .insert(emailSuppressions)
    .values({ email: addr, reason, detail: detail?.slice(0, 500) ?? null })
    .onConflictDoUpdate({ target: emailSuppressions.email, set: { reason, detail: detail?.slice(0, 500) ?? null, createdAt: sql`now()` } })
    .returning();
  return row!;
}

export async function listSuppressions(db: Db, f: { q?: string | undefined; limit: number; offset: number }) {
  const cond = f.q ? ilike(emailSuppressions.email, `%${likeEscape(f.q)}%`) : undefined;
  const items = await db.select().from(emailSuppressions).where(cond).orderBy(desc(emailSuppressions.createdAt)).limit(f.limit).offset(f.offset);
  const [{ total }] = (await db.select({ total: count() }).from(emailSuppressions).where(cond)) as [{ total: number }];
  return { items, total };
}

export async function removeSuppression(db: Db, email: string, actorId: string, ip?: string) {
  const removed = await db.delete(emailSuppressions).where(eq(emailSuppressions.email, email.trim().toLowerCase())).returning();
  if (!removed.length) throw AppError.notFound('Adresse absente de la liste de suppression.');
  await audit(db, { actorId, action: 'emails.suppression_removed', targetType: 'email_suppression', targetId: removed[0]!.email, meta: { reason: removed[0]!.reason }, ip });
}

export async function addSuppression(db: Db, email: string, actorId: string, ip?: string) {
  const row = await suppress(db, email, 'manual', 'Ajout manuel par l’équipe');
  await audit(db, { actorId, action: 'emails.suppression_added', targetType: 'email_suppression', targetId: row.email, ip });
  return row;
}

// ------------------------------------------------------------------ Journal et renvoi

export const DELIVERY_STATUSES = ['queued', 'sent', 'failed', 'deferred', 'delivered', 'bounced', 'complained', 'delivery_failed', 'suppressed'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export async function listAllDeliveries(
  db: Db,
  f: { status?: DeliveryStatus | undefined; priority?: EmailPriority | undefined; audience?: 'user' | 'team' | undefined; template?: string | undefined; q?: string | undefined; from?: Date | undefined; to?: Date | undefined; limit: number; offset: number },
) {
  const where: SQL[] = [];
  if (f.status) where.push(eq(emailDeliveries.status, f.status));
  if (f.priority) where.push(eq(emailDeliveries.priority, f.priority));
  if (f.audience) where.push(eq(emailDeliveries.audience, f.audience));
  if (f.template) where.push(eq(emailDeliveries.template, f.template));
  if (f.q) where.push(sql`exists (select 1 from unnest(${emailDeliveries.recipients}) r where r ilike ${`%${likeEscape(f.q)}%`})`);
  if (f.from) where.push(gte(emailDeliveries.createdAt, f.from));
  if (f.to) where.push(lte(emailDeliveries.createdAt, f.to));
  const cond = where.length ? and(...where) : undefined;
  const items = await db
    .select({
      id: emailDeliveries.id,
      template: emailDeliveries.template,
      category: emailDeliveries.category,
      recipients: emailDeliveries.recipients,
      subject: emailDeliveries.subject,
      status: emailDeliveries.status,
      priority: emailDeliveries.priority,
      audience: emailDeliveries.audience,
      attempts: emailDeliveries.attempts,
      providerId: emailDeliveries.providerId,
      lastError: emailDeliveries.lastError,
      lastEvent: emailDeliveries.lastEvent,
      lastEventAt: emailDeliveries.lastEventAt,
      deferredUntil: emailDeliveries.deferredUntil,
      isTest: emailDeliveries.isTest,
      sentAt: emailDeliveries.sentAt,
      createdAt: emailDeliveries.createdAt,
      resentFromId: emailDeliveries.resentFromId,
      resendable: isNotNull(emailDeliveries.payload),
    })
    .from(emailDeliveries)
    .where(cond)
    .orderBy(desc(emailDeliveries.createdAt))
    .limit(f.limit)
    .offset(f.offset);
  const [{ total }] = (await db.select({ total: count() }).from(emailDeliveries).where(cond)) as [{ total: number }];
  return { items, total, limit: f.limit, offset: f.offset };
}

/** Contenu d'un envoi pour l'aperçu dans l'admin (si conservé). */
export async function deliveryContent(db: Db, id: string) {
  const [row] = await db.select({ payload: emailDeliveries.payload, subject: emailDeliveries.subject }).from(emailDeliveries).where(eq(emailDeliveries.id, id));
  if (!row) throw AppError.notFound('Envoi introuvable.');
  if (!row.payload) throw AppError.conflict('NO_CONTENT', 'Contenu non conservé (code à usage unique, ou envoi de plus de 30 jours).');
  // Ligne d'avant le masquage : jamais de jeton à l'écran
  return masquerLiens(row.payload);
}

/** Renvoi depuis l'admin : nouvel envoi (nouvelle ligne du journal), même contenu, même priorité. */
export async function resendDelivery(db: Db, id: string, actorId: string, ip?: string) {
  const [row] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id));
  if (!row) throw AppError.notFound('Envoi introuvable.');
  if (!row.payload) throw AppError.conflict('NOT_RESENDABLE', 'Renvoi impossible : les codes à usage unique ne sont pas conservés (l’utilisateur doit en demander un nouveau), et le contenu est effacé après 30 jours.');
  const { to, userId } = await adresseDeRenvoi(db, row);
  const { sendMail } = await import('../../shared/email/mailer.js');
  const { retablirLiens } = await import('./emails.liens.js');
  const masked = masquerLiens(row.payload);
  const content = await retablirLiens(db, masked, to);
  const [created] = await db
    .insert(emailDeliveries)
    .values({ template: row.template, category: row.category, recipients: [to], subject: row.subject, maxAttempts: row.maxAttempts, priority: row.priority, audience: row.audience, payload: masked, resentFromId: row.id, userId })
    .returning({ id: emailDeliveries.id });
  await audit(db, { actorId, action: 'emails.resent', targetType: 'email_delivery', targetId: row.id, meta: { newId: created!.id, ...(to === row.recipients[0] ? {} : { currentAddress: true }) }, ip });
  try {
    await sendMail({
      to,
      subject: content.subject,
      html: content.html,
      text: content.text,
      tag: row.template,
      priority: normalizePriority(row.priority) ?? 'business',
      audience: row.audience as 'user' | 'team',
      ...(row.payload.headers ? { headers: row.payload.headers } : {}),
      prepared: true,
      deliveryId: created!.id,
      userId,
    });
  } catch (err) {
    logger.error({ err, deliveryId: created!.id }, 'Renvoi : échec');
  }
  const [after] = await db.select({ id: emailDeliveries.id, status: emailDeliveries.status, lastError: emailDeliveries.lastError }).from(emailDeliveries).where(eq(emailDeliveries.id, created!.id));
  return after!;
}

/** Contenu des envois effacé après 30 jours (données personnelles) ; appelé chaque nuit par le worker. */
export async function purgeOldPayloads(db: Db, now = new Date()) {
  const res = await db
    .update(emailDeliveries)
    .set({ payload: null })
    .where(and(isNotNull(emailDeliveries.payload), lt(emailDeliveries.createdAt, new Date(now.getTime() - 30 * 86400_000))))
    .returning({ id: emailDeliveries.id });
  return res.length;
}

/**
 * Durée de conservation du journal des e-mails (tech-07) : lignes plus anciennes que le réglage
 * `emails.retentionMonths` (12 mois par défaut) supprimées ; appelé chaque nuit par le worker.
 */
export async function purgeExpiredDeliveries(db: Db, now = new Date()) {
  const months = await getSetting(db, 'emails.retentionMonths');
  const limit = new Date(now);
  limit.setMonth(limit.getMonth() - months);
  const res = await db.delete(emailDeliveries).where(lt(emailDeliveries.createdAt, limit)).returning({ id: emailDeliveries.id });
  return res.length;
}

/** Maintenance nocturne du journal : contenu effacé après 30 jours, lignes supprimées après la durée de conservation. */
export async function emailsMaintenance(db: Db, now = new Date()) {
  return { payloadsCleared: await purgeOldPayloads(db, now), deliveriesDeleted: await purgeExpiredDeliveries(db, now) };
}

// ------------------------------------------------------------------ Webhooks Resend

const EVENT_STATUS: Record<string, DeliveryStatus | undefined> = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'delivery_failed',
  'email.suppressed': 'suppressed',
};

export type ResendEvent = { type: string; created_at?: string; data?: { email_id?: string; to?: string[]; bounce?: { type?: string; subType?: string; message?: string }; failed?: { reason?: string }; suppressed?: { type?: string; message?: string } } };

/**
 * Événement Resend vérifié : statut du journal (délivré, rejeté, plainte, échec) et liste de suppression
 * (rejet définitif → bounce ; plainte → complaint). Un rejet temporaire ne supprime pas l'adresse.
 */
export async function handleResendEvent(db: Db, ev: ResendEvent) {
  const providerId = ev.data?.email_id;
  const at = ev.created_at ? new Date(ev.created_at) : new Date();
  const status = EVENT_STATUS[ev.type];
  if (providerId && ev.type.startsWith('email.')) {
    const detail = ev.data?.bounce?.message ?? ev.data?.failed?.reason ?? ev.data?.suppressed?.message;
    // Un « délivré » tardif n'écrase pas un rejet ou une plainte
    const guard = status === 'delivered' ? sql`${emailDeliveries.status} in ('queued', 'sent', 'deferred')` : sql`true`;
    await db
      .update(emailDeliveries)
      .set({ lastEvent: ev.type, lastEventAt: at, ...(status ? { status } : {}), ...(detail && status && status !== 'delivered' ? { lastError: detail.slice(0, 1000) } : {}) })
      .where(and(eq(emailDeliveries.providerId, providerId), guard));
  }
  const recipients = ev.data?.to ?? [];
  if (ev.type === 'email.bounced' && (ev.data?.bounce?.type ?? '').toLowerCase() === 'permanent') {
    for (const r of recipients) await suppress(db, r, 'bounce', ev.data?.bounce?.message ?? ev.data?.bounce?.subType);
  }
  if (ev.type === 'email.complained') for (const r of recipients) await suppress(db, r, 'complaint', 'Signalé comme indésirable');
}

