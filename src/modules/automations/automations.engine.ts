/**
 * Moteur des automatisations (#55) : réglages effectifs, canaux, garde-fous, envoi, journal et conversions.
 *
 * Idempotence : une ligne `automation_sends` (règle, sujet) est créée AVANT tout envoi (contrainte d'unicité).
 * Si le worker redémarre au milieu d'une tâche, le sujet déjà inscrit n'est jamais relancé une seconde fois
 * (au plus une relance par sujet, quitte à en perdre une en cas de panne au mauvais moment).
 */
import { and, count, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { env, isTest } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { automationRules, automationSends, automationSettings, emailDeliveries, notificationPreferences, staffNotifications } from '../../db/schema.js';
import { renderTemplate, fillText, type TemplateParts } from '../../shared/email/render.js';
import { effectiveTemplate as effectiveEmailTemplate, renderParts } from '../emails/emails.templates.js';
import { EMAIL_MAX_ATTEMPTS, sendMail } from '../../shared/email/mailer.js';
import { logger } from '../../shared/utils/logger.js';
import { cleanHtml } from '../cms/cms.schema.js';
import { notify } from '../notifications/notifications.service.js';
import { getSetting } from '../settings/settings.service.js';
import { getTeamConfig } from '../team-notifications/team-notifications.service.js';
import { defaultParams, GUARDS_DEFAULT, guardsSchema, paramsSchema, PREF_KEYS, extraTemplateKey, RULES_BY_KEY, tagOf, templateKeyOf, WELCOME_TIPS_DEFAULT, welcomeTipsSchema, type Channel, type PrefCategory, type RuleDef } from './automations.catalog.js';
import { isExampleEmail } from '../../shared/example-data.js';

export type RuleConfig = { key: string; enabled: boolean; channel: Channel; params: Record<string, unknown>; bellTitle: string; bellBody: string; customized: boolean };

/** Réglages effectifs d'une règle : ceux de l'équipe, sinon ceux du catalogue (réglage invalide = valeur par défaut). */
export async function ruleConfig(db: DbOrTx, key: string): Promise<RuleConfig> {
  const def = RULES_BY_KEY[key];
  if (!def) throw new Error(`Automatisation inconnue : ${key}`);
  const [row] = await db.select().from(automationRules).where(eq(automationRules.key, key));
  const defaults = defaultParams(def);
  const parsed = row ? paramsSchema(def).partial().safeParse(row.params) : undefined;
  return {
    key,
    enabled: row?.enabled ?? def.defaultEnabled,
    channel: row && def.channels.includes(row.channel as Channel) ? (row.channel as Channel) : def.defaultChannel,
    params: { ...defaults, ...(parsed?.success ? parsed.data : {}) },
    bellTitle: row?.bellTitle ?? def.bell?.title ?? '',
    bellBody: row?.bellBody ?? def.bell?.body ?? '',
    customized: Boolean(row),
  };
}

export async function getAutomationSetting<T>(db: DbOrTx, key: 'guards' | 'welcomeTips'): Promise<T> {
  const [row] = await db.select().from(automationSettings).where(eq(automationSettings.key, key));
  if (key === 'guards') {
    const p = guardsSchema.safeParse(row?.value);
    return (p.success ? p.data : GUARDS_DEFAULT) as T;
  }
  const p = welcomeTipsSchema.safeParse(row?.value);
  return (p.success ? { ...WELCOME_TIPS_DEFAULT, ...p.data } : WELCOME_TIPS_DEFAULT) as T;
}

// ------------------------------------------------------------------ Textes

const fill = (s: string, vars: Record<string, string>) => fillText(s, vars);

/** Modèle effectif (texte modifié dans l'admin, sinon texte par défaut du catalogue des e-mails) ; `variant` = e-mail supplémentaire. */
export async function effectiveTemplate(db: DbOrTx, def: RuleDef, variant?: string): Promise<(TemplateParts & { customized: boolean; key: string }) | null> {
  const extra = variant ? def.extraEmails?.find((e) => e.key === variant) : undefined;
  if (variant && !extra) return null;
  if (!extra && !def.email && !def.templateKey) return null;
  const key = extra ? extraTemplateKey(def, extra.key) : templateKeyOf(def);
  return { ...(await effectiveEmailTemplate(db, key)), key };
}

/** E-mail rendu dans l'enveloppe commune (moteur commun des modèles : variables échappées, passages, bouton). */
export function renderEmail(tpl: TemplateParts & { key?: string; customized?: boolean }, vars: Record<string, string>) {
  // Modèle d'un autre module (ex. candidature reçue) : rendu de ce modèle ; sinon règles des automatisations (HTML nettoyé)
  if (tpl.key && !tpl.key.startsWith('auto_')) return renderParts(tpl.key, tpl, vars, tpl.customized ?? false);
  return renderTemplate(tpl, vars, { homeUrl: env.WEB_URL, clean: cleanHtml });
}

export const renderBell = (cfg: Pick<RuleConfig, 'bellTitle' | 'bellBody'>, vars: Record<string, string>) => ({
  title: fill(cfg.bellTitle, vars).slice(0, 200),
  body: fill(cfg.bellBody, vars).slice(0, 500),
});

// ------------------------------------------------------------------ Préférences

export type Prefs = Record<PrefCategory, { email: boolean; inApp: boolean }>;
export async function userPrefs(db: DbOrTx, userId: string): Promise<Prefs> {
  const rows = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  const prefs = Object.fromEntries(PREF_KEYS.map((k) => [k, { email: true, inApp: true }])) as Prefs;
  for (const r of rows) if (r.category in prefs) prefs[r.category as PrefCategory] = { email: r.email, inApp: r.inApp };
  return prefs;
}

// ------------------------------------------------------------------ Envoi

export type Target = {
  /** Sujet de la relance (unique par règle) : « lead:<id> », « panier:<id>:<date> »… */
  subjectKey: string;
  /** Destinataire utilisateur (cloche + préférences) ; absent pour l'équipe. */
  userId?: string | null;
  email?: string | null;
  vars: Record<string, string>;
  /** Chemin relatif : site (utilisateur) ou admin (équipe). */
  path: string;
  /** Lien de la cloche s'il diffère de celui de l'e-mail (ex. espace connecté au lieu de la page de connexion). */
  bellPath?: string;
  /** E-mail supplémentaire de la règle (seconde tentative, dernier rappel). */
  emailVariant?: string;
  /** Équipe : adresses précises (ex. commercial attribué) à la place des destinataires de la catégorie. */
  teamRecipients?: string[];
  meta?: Record<string, unknown>;
};

export type DispatchOutcome = 'sent' | 'action' | 'skipped_pref' | 'skipped_cap' | 'skipped_channel' | 'duplicate';

export type RunContext = { cfg: RuleConfig; proMode: boolean; guards: typeof GUARDS_DEFAULT; now: Date };

export async function runContext(db: DbOrTx, key: string, now = new Date()): Promise<RunContext> {
  const [cfg, quota, guards] = await Promise.all([ruleConfig(db, key), getSetting(db, 'emails.quota'), getAutomationSetting<typeof GUARDS_DEFAULT>(db, 'guards')]);
  return { cfg, proMode: quota.proMode, guards, now };
}

/** Canaux effectifs : engagement et marketing ne partent par e-mail qu'en mode Pro (budget Resend gratuit). */
export function channelsFor(def: RuleDef, channel: Channel, proMode: boolean) {
  let email = channel === 'email' || channel === 'both';
  const bell = channel === 'bell' || channel === 'both';
  if ((def.priority === 'engagement' || def.priority === 'marketing') && !proMode) email = false;
  return { email, bell };
}

/** Inscrit le sujet (unicité) ; null si déjà traité. */
async function claim(db: DbOrTx, def: RuleDef, t: Target, status: Exclude<DispatchOutcome, 'duplicate'>, capped: boolean) {
  const [row] = await db
    .insert(automationSends)
    .values({ ruleKey: def.key, subjectKey: t.subjectKey, userId: t.userId ?? null, status, capped, meta: t.meta ?? {} })
    .onConflictDoNothing()
    .returning({ id: automationSends.id });
  return row?.id ?? null;
}

export async function alreadyHandled(db: DbOrTx, ruleKey: string, subjectKeys: string[]): Promise<Set<string>> {
  if (subjectKeys.length === 0) return new Set();
  const rows = await db.select({ s: automationSends.subjectKey }).from(automationSends).where(and(eq(automationSends.ruleKey, ruleKey), inArray(automationSends.subjectKey, subjectKeys)));
  return new Set(rows.map((r) => r.s));
}

/** Règle sans message (attribution, pré-tri) : journal seulement. */
export async function recordAction(db: DbOrTx, def: RuleDef, t: Pick<Target, 'subjectKey' | 'userId' | 'meta'>): Promise<boolean> {
  return (await claim(db, def, { ...t, vars: {}, path: '' }, 'action', false)) !== null;
}

async function queueEmail(db: DbOrTx, def: RuleDef, to: string, userId: string | null, mail: { subject: string; html: string; text: string }): Promise<string | null> {
  // Comptes d'exemple : aucun envoi, donc aucune ligne « En file » éternelle dans le journal (admin-11)
  if (isExampleEmail(to)) return null;
  const tag = tagOf(def);
  const audience = def.audience;
  const [row] = await db
    .insert(emailDeliveries)
    .values({ template: tag, recipients: [to], subject: mail.subject, maxAttempts: isTest ? 1 : EMAIL_MAX_ATTEMPTS, audience, priority: def.priority, userId })
    .returning({ id: emailDeliveries.id });
  try {
    await sendMail({ to, ...mail, tag, priority: def.priority, audience, deliveryId: row!.id, userId });
  } catch (err) {
    logger.error({ err, rule: def.key }, 'Automatisation : e-mail non envoyé');
  }
  return row!.id;
}

/**
 * Envoie une relance à un utilisateur ou à l'équipe, avec tous les garde-fous :
 * règle (canal), mode Pro, préférences, plafond hebdomadaire, unicité par sujet.
 */
export async function dispatch(db: Db, key: string, t: Target, ctx: RunContext): Promise<DispatchOutcome> {
  const def = RULES_BY_KEY[key]!;
  let { email, bell } = channelsFor(def, ctx.cfg.channel, ctx.proMode);
  if (def.audience === 'user') {
    if (!t.userId) bell = false;
    if (!t.email) email = false;
  }
  if (!email && !bell) return (await claim(db, def, t, 'skipped_channel', false)) ? 'skipped_channel' : 'duplicate';

  if (def.audience === 'user' && t.userId && def.prefCategory) {
    const p = (await userPrefs(db, t.userId))[def.prefCategory];
    email &&= p.email;
    bell &&= p.inApp;
    if (!email && !bell) return (await claim(db, def, t, 'skipped_pref', false)) ? 'skipped_pref' : 'duplicate';
  }

  if (def.capped && t.userId) {
    const since = new Date(ctx.now.getTime() - 7 * 24 * 3600_000);
    const [{ n }] = (await db
      .select({ n: count() })
      .from(automationSends)
      .where(and(eq(automationSends.userId, t.userId), eq(automationSends.capped, true), eq(automationSends.status, 'sent'), gte(automationSends.createdAt, since)))) as [{ n: number }];
    if (n >= ctx.guards.weeklyCapPerUser) return (await claim(db, def, t, 'skipped_cap', false)) ? 'skipped_cap' : 'duplicate';
  }

  const id = await claim(db, def, t, 'sent', def.capped);
  if (!id) return 'duplicate';

  let deliveryId: string | null = null;
  let emailed = false;
  let belled = false;
  const tpl = email ? await effectiveTemplate(db, def, t.emailVariant) : null;
  if (def.audience === 'user') {
    const link = `${env.WEB_URL}${t.path}`;
    if (bell && t.userId) {
      await notify(db, { userId: t.userId, type: `auto.${def.key}`, ...renderBell(ctx.cfg, { ...t.vars, link: `${env.WEB_URL}${t.bellPath ?? t.path}` }), link: t.bellPath ?? t.path });
      belled = true;
    }
    if (tpl && t.email) {
      deliveryId = await queueEmail(db, def, t.email, t.userId ?? null, renderEmail(tpl, { ...t.vars, link }));
      emailed = deliveryId !== null;
    }
  } else {
    const link = `${env.ADMIN_URL}${t.path}`;
    const team = def.teamCategory ? (await getTeamConfig(db))[def.teamCategory] : { enabled: false, recipients: [] };
    const recipients = t.teamRecipients?.length ? t.teamRecipients : team.enabled ? team.recipients : [];
    const b = renderBell(ctx.cfg, { ...t.vars, link });
    if (bell || (email && recipients.length === 0)) {
      // Le centre de notifications de l'équipe garde toujours la trace, même sans e-mail
      await db.insert(staffNotifications).values({
        category: def.teamCategory ?? 'moderation_queue',
        title: b.title || def.label,
        summary: b.body || null,
        link: t.path || null,
        payload: { automation: def.key, ...(t.meta ?? {}) },
        emailOutcome: email && recipients.length ? 'sent' : email ? 'skipped_no_recipients' : 'skipped_disabled',
      });
      belled = true;
    }
    if (tpl && email) {
      for (const to of recipients) {
        const [first] = to.split('@');
        const id = await queueEmail(db, def, to, null, renderEmail(tpl, { firstName: first ?? '', ...t.vars, link }));
        if (id) {
          deliveryId = id;
          emailed = true;
        }
      }
    }
  }
  await db.update(automationSends).set({ emailed, belled, emailDeliveryId: deliveryId }).where(eq(automationSends.id, id));
  return 'sent';
}

// ------------------------------------------------------------------ Conversions

export type ConversionCheck = (db: Db, s: { subjectKey: string; meta: Record<string, unknown>; createdAt: Date; userId: string | null }) => Promise<boolean>;

/** Marque « converti » les relances suivies de l'action attendue (fenêtre réglable). */
export async function sweepConversions(db: Db, key: string, check: ConversionCheck, windowDays: number, now = new Date()) {
  const since = new Date(now.getTime() - windowDays * 24 * 3600_000);
  const rows = await db
    .select({ id: automationSends.id, subjectKey: automationSends.subjectKey, meta: automationSends.meta, createdAt: automationSends.createdAt, userId: automationSends.userId })
    .from(automationSends)
    .where(and(eq(automationSends.ruleKey, key), inArray(automationSends.status, ['sent', 'action']), isNull(automationSends.convertedAt), gte(automationSends.createdAt, since)))
    .limit(1000);
  let converted = 0;
  for (const r of rows) {
    if (await check(db, r)) {
      await db.update(automationSends).set({ convertedAt: now }).where(eq(automationSends.id, r.id));
      converted++;
    }
  }
  return converted;
}

// ------------------------------------------------------------------ Statistiques

export async function ruleStats(db: DbOrTx, days = 30, now = new Date()) {
  const since = new Date(now.getTime() - days * 24 * 3600_000);
  const rows = await db
    .select({
      rule: automationSends.ruleKey,
      total: sql<number>`count(*)::int`,
      sent: sql<number>`count(*) filter (where ${automationSends.status} = 'sent')::int`,
      actions: sql<number>`count(*) filter (where ${automationSends.status} = 'action')::int`,
      emailed: sql<number>`count(*) filter (where ${automationSends.emailed})::int`,
      belled: sql<number>`count(*) filter (where ${automationSends.belled})::int`,
      skippedPref: sql<number>`count(*) filter (where ${automationSends.status} = 'skipped_pref')::int`,
      skippedCap: sql<number>`count(*) filter (where ${automationSends.status} = 'skipped_cap')::int`,
      skippedChannel: sql<number>`count(*) filter (where ${automationSends.status} = 'skipped_channel')::int`,
      converted: sql<number>`count(${automationSends.convertedAt})::int`,
      opened: sql<number>`count(*) filter (where ${emailDeliveries.lastEvent} in ('email.opened', 'email.clicked'))::int`,
      lastRunAt: sql<Date | null>`max(${automationSends.createdAt})`,
    })
    .from(automationSends)
    .leftJoin(emailDeliveries, eq(emailDeliveries.id, automationSends.emailDeliveryId))
    .where(gte(automationSends.createdAt, since))
    .groupBy(automationSends.ruleKey);
  // Règles gérées par un autre module : envois comptés dans le journal des e-mails (tag)
  const tags = await db
    .select({ tag: emailDeliveries.template, n: sql<number>`count(*)::int` })
    .from(emailDeliveries)
    .where(and(gte(emailDeliveries.createdAt, since), inArray(emailDeliveries.template, ['career_application_new', 'academy_reminder_d1', 'academy_reminder_d7'])))
    .groupBy(emailDeliveries.template);
  return { rows, tags };
}
