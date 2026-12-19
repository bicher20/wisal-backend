/**
 * Orchestration des automatisations (#55) : exécution des règles, administration (réglages, textes, aperçu,
 * statistiques), préférences de notification des utilisateurs, newsletter.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { automationRules, automationSends, automationSettings, emailSuppressions, newsletterDrafts, newsletterSubscribers, notificationPreferences, users } from '../../db/schema.js';
import { inlineLogoForPreview } from '../../shared/email/design/assets.js';
import { prepareMail } from '../../shared/email/mailer.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { cleanHtml } from '../cms/cms.schema.js';
import { resetEmailTemplate, setEmailTemplate } from '../cms/cms.service.js';
import { getSetting } from '../settings/settings.service.js';
import {
  defaultParams,
  GUARDS_DEFAULT,
  guardsSchema,
  paramsSchema,
  PREF_CATEGORIES,
  PREF_KEYS,
  RULES,
  RULES_BY_KEY,
  extraTemplateKey,
  tagOf,
  templateKeyOf,
  WELCOME_TIPS_DEFAULT,
  welcomeTipsSchema,
  type Cadence,
  type Channel,
  type PrefCategory,
  type RuleDef,
} from './automations.catalog.js';
import { channelsFor, effectiveTemplate, getAutomationSetting, renderBell, renderEmail, ruleConfig, ruleStats, runContext, sweepConversions, userPrefs } from './automations.engine.js';
import { OPS_RUNNERS, sendNewsletterDraft } from './automations.ops.js';
import { reactivation } from './automations.reactivation.js';
import { BUSINESS_RUNNERS, type RuleResult, type RuleRunner } from './automations.rules.js';
import { fmt } from '../../shared/utils/message.js';

export const RUNNERS: Record<string, RuleRunner> = { ...BUSINESS_RUNNERS, ...OPS_RUNNERS, reactivation };

/** Exécute une règle si elle est activée, puis met à jour ses conversions. */
export async function runRule(db: Db, key: string, now = new Date()): Promise<(RuleResult & { enabled: boolean }) | null> {
  const runner = RUNNERS[key];
  if (!runner) return null;
  const ctx = await runContext(db, key, now);
  let res: RuleResult = { candidates: 0, sent: 0, skipped: 0, converted: 0 };
  if (ctx.cfg.enabled) res = await runner.run(db, ctx);
  // Les conversions continuent d'être mesurées même si la règle a été coupée entre-temps
  // Fenêtre : celle des garde-fous, allongée pour les règles à délai long (comptes inactifs)
  const window = Math.max(ctx.guards.conversionWindowDays, Number(ctx.cfg.params.graceDays ?? 0) + 7);
  if (runner.converted) res.converted = await sweepConversions(db, key, runner.converted, window, now);
  return { ...res, enabled: ctx.cfg.enabled };
}

/** Tâche planifiée : toutes les règles d'une cadence ; une règle en erreur n'empêche pas les autres. */
export async function runCadence(db: Db, cadence: Cadence, now = new Date()) {
  const out: Record<string, unknown> = {};
  for (const r of RULES.filter((x) => x.cadence === cadence)) {
    try {
      out[r.key] = await runRule(db, r.key, now);
    } catch (err) {
      logger.error({ err, rule: r.key }, 'Automatisation en échec');
      out[r.key] = { error: true };
    }
  }
  return out;
}

// ------------------------------------------------------------------ Administration

const SAMPLE: Record<string, string> = {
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
const SAMPLE_BY_RULE: Record<string, Record<string, string>> = {
  reactivation: { resume: '12 nouvelles annonces Immobilier à Rabat · 3 offres d’emploi correspondent à vos compétences' },
};

function summary(def: RuleDef) {
  return {
    key: def.key,
    group: def.group,
    label: def.label,
    description: def.description,
    trigger: def.trigger,
    audience: def.audience,
    priority: def.priority,
    cadence: def.cadence,
    channels: def.channels,
    defaultChannel: def.defaultChannel,
    defaultEnabled: def.defaultEnabled,
    paramFields: def.params,
    defaultParams: defaultParams(def),
    prefCategory: def.prefCategory ?? null,
    capped: def.capped,
    managedBy: def.managedBy ?? null,
    conversion: def.conversion ?? null,
    templateKey: def.email || def.templateKey ? templateKeyOf(def) : null,
    templateVars: def.email?.vars ?? [],
    hasBell: Boolean(def.bell),
    teamCategory: def.teamCategory ?? null,
    tag: tagOf(def),
  };
}

export async function listRules(db: Db) {
  const [{ rows, tags }, quota, guards] = await Promise.all([ruleStats(db), getSetting(db, 'emails.quota'), getAutomationSetting<typeof GUARDS_DEFAULT>(db, 'guards')]);
  const stats = new Map(rows.map((r) => [r.rule, r]));
  const tagCount = new Map(tags.map((t) => [t.tag, t.n]));
  const items = [];
  for (const def of RULES) {
    const cfg = await ruleConfig(db, def.key);
    const s = stats.get(def.key);
    const external = def.cadence === 'event' || def.key === 'academy_reminder' ? (def.key === 'academy_reminder' ? (tagCount.get('academy_reminder_d1') ?? 0) + (tagCount.get('academy_reminder_d7') ?? 0) : (tagCount.get(tagOf(def)) ?? 0)) : null;
    items.push({
      ...summary(def),
      config: cfg,
      effective: channelsFor(def, cfg.channel, quota.proMode),
      stats: {
        days: 30,
        triggered: s?.total ?? external ?? 0,
        sent: s?.sent ?? external ?? 0,
        actions: s?.actions ?? 0,
        emailed: s?.emailed ?? external ?? 0,
        belled: s?.belled ?? 0,
        skippedPref: s?.skippedPref ?? 0,
        skippedCap: s?.skippedCap ?? 0,
        skippedChannel: s?.skippedChannel ?? 0,
        opened: s?.opened ?? 0,
        converted: s?.converted ?? 0,
        lastRunAt: s?.lastRunAt ?? null,
      },
    });
  }
  return { items, proMode: quota.proMode, guards, openTracking: false, prefCategories: PREF_CATEGORIES };
}

export async function getRule(db: Db, key: string) {
  const def = RULES_BY_KEY[key];
  if (!def) throw AppError.notFound('Automatisation introuvable.');
  const all = await listRules(db);
  const item = all.items.find((i) => i.key === key)!;
  const tpl = await effectiveTemplate(db, def);
  const recent = await db.select().from(automationSends).where(eq(automationSends.ruleKey, key)).orderBy(desc(automationSends.createdAt)).limit(30);
  // E-mails supplémentaires (seconde tentative, dernier rappel) : texte effectif de chacun
  const extraTemplates = [];
  for (const e of def.extraEmails ?? []) extraTemplates.push({ key: e.key, label: e.label, vars: e.vars, template: (await effectiveTemplate(db, def, e.key))! });
  return { ...item, proMode: all.proMode, template: tpl, defaultTemplate: def.email ?? null, defaultBell: def.bell ?? null, extraTemplates, recent };
}

export type RulePatch = { enabled?: boolean | undefined; channel?: Channel | undefined; params?: Record<string, unknown> | undefined; bellTitle?: string | null | undefined; bellBody?: string | null | undefined };

export async function updateRule(db: Db, key: string, patch: RulePatch, actorId: string, ip?: string) {
  const def = RULES_BY_KEY[key];
  if (!def) throw AppError.notFound('Automatisation introuvable.');
  if (def.cadence === 'event') throw AppError.conflict('MANAGED_ELSEWHERE', fmt('Cette automatisation est réglée dans {ecran}.', { ecran: def.managedBy ?? '' }));
  if (patch.channel && !def.channels.includes(patch.channel)) throw AppError.badRequest('INVALID_CHANNEL', 'Canal non disponible pour cette automatisation.');
  const current = await ruleConfig(db, key);
  let params = current.params;
  if (patch.params) {
    const parsed = paramsSchema(def).partial().safeParse(patch.params);
    // erreur-dynamique : message de validation technique (Zod) des réglages d'une automatisation
    if (!parsed.success) throw AppError.badRequest('INVALID_PARAMS', parsed.error.issues.map((i) => `${i.path.join('.')} : ${i.message}`).join(' ; '));
    params = { ...current.params, ...parsed.data };
  }
  const row = {
    enabled: patch.enabled ?? current.enabled,
    channel: patch.channel ?? current.channel,
    params,
    bellTitle: patch.bellTitle === undefined ? (current.customized ? current.bellTitle : null) : patch.bellTitle,
    bellBody: patch.bellBody === undefined ? (current.customized ? current.bellBody : null) : patch.bellBody,
    updatedById: actorId,
  };
  await db.insert(automationRules).values({ key, ...row }).onConflictDoUpdate({ target: automationRules.key, set: row });
  await audit(db, { actorId, action: 'automations.rule_updated', targetType: 'automation', targetId: key, meta: { before: current, after: row }, ip });
  return ruleConfig(db, key);
}

export async function resetRule(db: Db, key: string, actorId: string, ip?: string) {
  if (!RULES_BY_KEY[key]) throw AppError.notFound('Automatisation introuvable.');
  await db.delete(automationRules).where(eq(automationRules.key, key));
  await audit(db, { actorId, action: 'automations.rule_reset', targetType: 'automation', targetId: key, ip });
  return ruleConfig(db, key);
}

/** Clé du modèle d'une règle (ou de l'un de ses e-mails supplémentaires). */
function templateKeyFor(key: string, variant?: string) {
  const def = RULES_BY_KEY[key];
  if (!def?.email && !def?.templateKey) throw AppError.notFound('Cette automatisation n’a pas de modèle d’e-mail.');
  if (!variant) return templateKeyOf(def);
  const extra = def.extraEmails?.find((e) => e.key === variant);
  if (!extra) throw AppError.notFound('Cette automatisation n’a pas de modèle d’e-mail.');
  return extraTemplateKey(def, extra.key);
}

export async function saveTemplate(db: Db, key: string, subject: string, body: string, actorId: string, variant?: string) {
  await setEmailTemplate(db, templateKeyFor(key, variant), subject, body, actorId);
}

export async function resetTemplate(db: Db, key: string, actorId: string, variant?: string) {
  await resetEmailTemplate(db, templateKeyFor(key, variant), actorId);
}

/** Aperçu : e-mail dans l'enveloppe et le pied de page réels, et texte de la cloche, avec des données d'exemple. */
export async function previewRule(db: Db, key: string, draft?: { subject?: string | undefined; body?: string | undefined; bellTitle?: string | undefined; bellBody?: string | undefined; variant?: string | undefined }) {
  const def = RULES_BY_KEY[key];
  if (!def) throw AppError.notFound('Automatisation introuvable.');
  const cfg = await ruleConfig(db, key);
  const base = def.audience === 'team' ? env.ADMIN_URL : env.WEB_URL;
  const vars = { ...SAMPLE, ...(SAMPLE_BY_RULE[key] ?? {}), link: `${base}/exemple` };
  if (draft?.variant) templateKeyFor(key, draft.variant);
  const tpl = await effectiveTemplate(db, def, draft?.variant);
  let email = null;
  if (tpl) {
    const m = renderEmail({ subject: draft?.subject ?? tpl.subject, body: draft?.body !== undefined ? cleanHtml(draft.body) : tpl.body }, vars);
    const p = await prepareMail({ to: 'apercu@exemple.ma', ...m, tag: tagOf(def), priority: def.priority, audience: def.audience });
    email = { subject: p.subject, html: inlineLogoForPreview(p.html), text: p.text, priority: p.priority, audience: p.audience };
  }
  const bell = def.bell ? renderBell({ bellTitle: draft?.bellTitle ?? cfg.bellTitle, bellBody: draft?.bellBody ?? cfg.bellBody }, vars) : null;
  return { email, bell };
}

export async function recentSends(db: Db, key: string, limit = 50) {
  return db.select().from(automationSends).where(eq(automationSends.ruleKey, key)).orderBy(desc(automationSends.createdAt)).limit(limit);
}

export async function getGlobalSettings(db: DbOrTx) {
  return { guards: await getAutomationSetting<typeof GUARDS_DEFAULT>(db, 'guards'), welcomeTips: await getAutomationSetting<typeof WELCOME_TIPS_DEFAULT>(db, 'welcomeTips') };
}

export async function setGlobalSetting(db: Db, key: 'guards' | 'welcomeTips', value: unknown, actorId: string, ip?: string) {
  const parsed = key === 'guards' ? guardsSchema.parse(value) : welcomeTipsSchema.parse(value);
  await db.insert(automationSettings).values({ key, value: parsed, updatedById: actorId }).onConflictDoUpdate({ target: automationSettings.key, set: { value: parsed, updatedById: actorId } });
  await audit(db, { actorId, action: 'automations.settings_updated', targetType: 'automation_setting', targetId: key, ip });
  return getGlobalSettings(db);
}

// ------------------------------------------------------------------ Newsletter (validation de l'équipe)

export const listNewsletterDrafts = (db: Db) => db.select().from(newsletterDrafts).orderBy(desc(newsletterDrafts.period)).limit(24);

async function draftOr404(db: Db, id: string) {
  const [d] = await db.select().from(newsletterDrafts).where(eq(newsletterDrafts.id, id));
  if (!d) throw AppError.notFound('Brouillon introuvable.');
  return d;
}

export async function updateNewsletterDraft(db: Db, id: string, input: { subject: string; body: string }, actorId: string) {
  const d = await draftOr404(db, id);
  if (d.status === 'sent') throw AppError.conflict('ALREADY_SENT', 'Cette newsletter est déjà partie.');
  const [u] = await db.update(newsletterDrafts).set({ subject: input.subject, body: cleanHtml(input.body), status: 'draft', approvedAt: null, approvedById: null }).where(eq(newsletterDrafts.id, id)).returning();
  await audit(db, { actorId, action: 'automations.newsletter_edited', targetType: 'newsletter_draft', targetId: id });
  return u!;
}

export async function decideNewsletterDraft(db: Db, id: string, decision: 'approve' | 'discard' | 'send', actorId: string) {
  const d = await draftOr404(db, id);
  if (d.status === 'sent') throw AppError.conflict('ALREADY_SENT', 'Cette newsletter est déjà partie.');
  if (decision === 'discard') {
    await db.update(newsletterDrafts).set({ status: 'discarded' }).where(eq(newsletterDrafts.id, id));
  } else {
    await db.update(newsletterDrafts).set({ status: 'approved', approvedAt: new Date(), approvedById: actorId }).where(eq(newsletterDrafts.id, id));
    if (decision === 'send') {
      const quota = await getSetting(db, 'emails.quota');
      if (!quota.proMode) throw AppError.conflict('PRO_MODE_REQUIRED', 'Newsletter validée : elle partira automatiquement dès le passage en mode Pro (E-mails → Plafonds).');
      await sendNewsletterDraft(db, id);
    }
  }
  await audit(db, { actorId, action: `automations.newsletter_${decision}`, targetType: 'newsletter_draft', targetId: id });
  return draftOr404(db, id);
}

// ------------------------------------------------------------------ Préférences de l'utilisateur

/** Messages toujours envoyés (non réglables) : affichés en lecture seule sur la page des préférences. */
export const LOCKED_CATEGORIES = [
  { key: 'compte', label: 'Compte et sécurité', description: 'Codes de connexion, mot de passe, changements importants du compte.' },
  { key: 'transactions', label: 'Commandes, paiements et reçus', description: 'Confirmations de commande, reçus, suivi de livraison.' },
  { key: 'demandes_recues', label: 'Réponses à vos demandes', description: 'Accusés de réception, messages de l’équipe et des professionnels, candidatures reçues.' },
];

export async function getPreferences(db: Db, userId: string) {
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  if (!u) throw AppError.notFound();
  const prefs = await userPrefs(db, userId);
  const [sub] = await db.select({ status: newsletterSubscribers.status }).from(newsletterSubscribers).where(sql`lower(${newsletterSubscribers.email}) = ${u.email.toLowerCase()}`);
  const [supp] = await db.select({ reason: emailSuppressions.reason }).from(emailSuppressions).where(eq(emailSuppressions.email, u.email.toLowerCase()));
  return {
    categories: PREF_KEYS.map((k) => ({
      key: k,
      ...PREF_CATEGORIES[k],
      email: k === 'newsletter' ? sub?.status === 'confirmed' : prefs[k].email,
      inApp: prefs[k].inApp,
      // La newsletter n'existe que par e-mail
      channels: k === 'newsletter' ? (['email'] as const) : (['email', 'inApp'] as const),
    })),
    locked: LOCKED_CATEGORIES,
    /** Désinscription en un clic depuis un e-mail : plus aucun e-mail non essentiel tant qu'elle n'est pas levée. */
    emailPaused: supp?.reason === 'unsubscribe',
    emailBlocked: supp && supp.reason !== 'unsubscribe' ? supp.reason : null,
  };
}

export async function setPreferences(db: Db, userId: string, input: Partial<Record<PrefCategory, { email?: boolean | undefined; inApp?: boolean | undefined }>>, opts: { resumeEmails?: boolean | undefined } = {}) {
  const [u] = await db.select({ email: users.email, verified: users.emailVerifiedAt }).from(users).where(eq(users.id, userId));
  if (!u) throw AppError.notFound();
  const current = await userPrefs(db, userId);
  for (const [k, v] of Object.entries(input) as [PrefCategory, { email?: boolean; inApp?: boolean }][]) {
    if (!v) continue;
    if (k === 'newsletter') {
      if (v.email === undefined) continue;
      const addr = u.email.toLowerCase();
      // Compte à l'adresse vérifiée : inscription directe (le double opt-in est déjà acquis par la vérification)
      if (v.email && !u.verified) throw AppError.conflict('EMAIL_NOT_VERIFIED', 'Confirmez d’abord votre adresse e-mail.');
      const [existing] = await db.select({ id: newsletterSubscribers.id }).from(newsletterSubscribers).where(sql`lower(${newsletterSubscribers.email}) = ${addr}`);
      const set = v.email ? { status: 'confirmed' as const, confirmedAt: new Date(), unsubscribedAt: null, confirmTokenHash: null } : { status: 'unsubscribed' as const, unsubscribedAt: new Date() };
      if (existing) await db.update(newsletterSubscribers).set(set).where(eq(newsletterSubscribers.id, existing.id));
      else if (v.email) await db.insert(newsletterSubscribers).values({ email: addr, source: 'preferences', ...set });
      continue;
    }
    const next = { email: v.email ?? current[k].email, inApp: v.inApp ?? current[k].inApp };
    await db.insert(notificationPreferences).values({ userId, category: k, ...next }).onConflictDoUpdate({ target: [notificationPreferences.userId, notificationPreferences.category], set: next });
  }
  if (opts.resumeEmails) await db.delete(emailSuppressions).where(and(eq(emailSuppressions.email, u.email.toLowerCase()), eq(emailSuppressions.reason, 'unsubscribe')));
  return getPreferences(db, userId);
}

/** Règles exposées aux autres modules (ex. cycle de vie des annonces, rappels Academy). */
export { ruleConfig };
export const ruleKeys = () => RULES.map((r) => r.key);
