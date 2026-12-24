/**
 * Modèles d'e-mails modifiables (Contenus → E-mails automatiques) : texte effectif (modifié ou par défaut), rendu dans
 * l'enveloppe commune, validation des variables, enregistrement, retour au défaut, aperçu.
 * Un seul système pour tous les e-mails : transactionnels (catalogue emails.catalog.ts) et automatisations.
 */
import { eq } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { emailTemplates } from '../../db/schema.js';
import { inlineLogoForPreview } from '../../shared/email/design/assets.js';
import { prepareMail } from '../../shared/email/mailer.js';
import { renderTemplate, syntaxErrors, usedVars, type TemplateParts, type TemplateVars } from '../../shared/email/render.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { AUTOMATION_SAMPLE } from '../automations/automations.catalog.js';
import { cleanEmailHtml, cleanHtml } from '../cms/cms.schema.js';
import { EMAIL_DEFS, EMAIL_GROUPS, EMAIL_INDEX, type EmailDef } from './emails.catalog.js';

export type EffectiveTemplate = TemplateParts & { customized: boolean; updatedAt: Date | null };

const defOf = (key: string): EmailDef => {
  const d = EMAIL_INDEX.get(key);
  if (!d) throw new Error(`Modèle d'e-mail inconnu : ${key}`);
  return d;
};

const defaults = (d: EmailDef): TemplateParts => ({ subject: d.subject, preheader: d.preheader ?? '', body: d.body, buttonLabel: d.button?.label ?? '' });

/** Texte effectif : celui de l'équipe s'il existe, sinon celui du code. */
export async function effectiveTemplate(db: DbOrTx | null, key: string): Promise<EffectiveTemplate> {
  const d = defOf(key);
  if (!db) return { ...defaults(d), customized: false, updatedAt: null };
  const [t] = await db.select().from(emailTemplates).where(eq(emailTemplates.key, key));
  if (!t) return { ...defaults(d), customized: false, updatedAt: null };
  return { subject: t.subject, preheader: t.preheader ?? '', body: t.body, buttonLabel: t.buttonLabel ?? '', customized: true, updatedAt: t.updatedAt };
}

/** Rendu d'un texte (enregistré, par défaut ou brouillon) avec ses variables. */
export function renderParts(key: string, parts: TemplateParts, vars: TemplateVars, customized: boolean) {
  const d = defOf(key);
  // Textes de l'équipe et automatisations : HTML nettoyé après insertion des variables (comme avant ce lot)
  const clean = d.automation ? cleanHtml : customized ? cleanEmailHtml : undefined;
  return renderTemplate(parts, vars, { buttonUrl: d.button?.url, homeUrl: env.WEB_URL, clean });
}

/** E-mail prêt pour sendMail ({ subject, html, text }) : texte effectif et variables du moment. */
export async function renderMail(db: DbOrTx | null, key: string, vars: TemplateVars) {
  const t = await effectiveTemplate(db, key);
  return renderParts(key, t, vars, t.customized);
}

/** Erreurs d'un texte : variables inconnues, variables obligatoires absentes, passages mal formés. */
export function templateErrors(key: string, parts: TemplateParts): string[] {
  const d = defOf(key);
  const known = new Set(d.vars.map((v) => v.name));
  const all = [parts.subject, parts.preheader ?? '', parts.body, parts.buttonLabel ?? ''];
  const errors = all.flatMap((s) => syntaxErrors(s));
  const used = new Set(all.flatMap((s) => [...usedVars(s)]));
  for (const u of used) if (!known.has(u)) errors.push(`Variable inconnue : « {{${u}}} ». Variables disponibles : ${d.vars.map((x) => `{{${x.name}}}`).join(', ') || 'aucune'}.`);
  for (const r of d.vars.filter((x) => x.required)) if (!used.has(r.name)) errors.push(`La variable « {{${r.name}}} » est obligatoire dans ce modèle.`);
  // L'objet se lit dans le journal des envois : un lien personnel y serait visible (W2)
  const links = d.vars.filter((x) => /^https?:/.test(x.sample) && usedVars(parts.subject).has(x.name));
  for (const l of links) errors.push(`Un lien ne va pas dans l’objet : retirez « {{${l.name}}} ».`);
  if (/\{\{\s*bouton\s*\}\}/.test(parts.body) && !d.button) errors.push('Ce modèle n’a pas de bouton : retirez « {{bouton}} ».');
  return errors;
}

export type TemplateInput = { subject: string; preheader?: string | undefined; body: string; buttonLabel?: string | undefined };

export async function saveTemplate(db: Db, key: string, input: TemplateInput, actorId: string) {
  const d = defOf(key);
  const body = d.automation ? cleanHtml(input.body) : cleanEmailHtml(input.body);
  const parts = { subject: input.subject, preheader: input.preheader ?? '', body, buttonLabel: d.button ? (input.buttonLabel ?? '') : '' };
  const errors = templateErrors(key, parts);
  // erreur-dynamique : liste des erreurs du modèle, écran équipe (Contenus → E-mails automatiques)
  if (errors.length) throw AppError.badRequest('INVALID_TEMPLATE', errors.join(' '));
  const row = { subject: parts.subject, preheader: parts.preheader || null, body, buttonLabel: parts.buttonLabel, updatedById: actorId };
  await db.insert(emailTemplates).values({ key, ...row }).onConflictDoUpdate({ target: emailTemplates.key, set: { ...row, updatedAt: new Date() } });
  await audit(db, { actorId, action: 'cms.email_template_updated', targetType: 'email_template', targetId: key });
}

export async function resetTemplate(db: Db, key: string, actorId: string) {
  defOf(key);
  await db.delete(emailTemplates).where(eq(emailTemplates.key, key));
  await audit(db, { actorId, action: 'cms.email_template_reset', targetType: 'email_template', targetId: key });
}

/** Valeurs d'exemple d'un modèle (aperçu). */
export const sampleVars = (d: EmailDef): Record<string, string> => Object.fromEntries(d.vars.map((x) => [x.name, x.sample || AUTOMATION_SAMPLE[x.name] || (x.name === 'link' ? `${d.audience === 'team' ? env.ADMIN_URL : env.WEB_URL}/exemple` : '')]));

/** Tag d'envoi d'un modèle dans les aperçus (priorité et public déduits comme à l'envoi réel). */
const PREVIEW_TAG: Record<string, string> = { geo_quota: 'geo-quota', lead_escalation: 'lead_sla', academy_waitlisted: 'academy_registration', academy_promoted_pay: 'academy_promoted', academy_course_published: 'academy_moderation', academy_course_rejected: 'academy_moderation', academy_reminder: 'academy_reminder_d1', project_quote_guest: 'project_quote' };
export const previewTag = (key: string) => PREVIEW_TAG[key] ?? key;

/** Aperçu dans l'enveloppe et le pied de page réels : texte enregistré, ou brouillon non enregistré de l'éditeur. */
export async function previewTemplate(db: DbOrTx | null, key: string, draft?: TemplateInput) {
  const d = defOf(key);
  const current = await effectiveTemplate(db, key);
  const parts = draft ? { subject: draft.subject, preheader: draft.preheader ?? '', body: d.automation ? cleanHtml(draft.body) : cleanEmailHtml(draft.body), buttonLabel: draft.buttonLabel ?? '' } : current;
  const m = renderParts(key, parts, sampleVars(d), draft ? true : current.customized);
  const p = await prepareMail({ to: 'apercu@exemple.ma', ...m, tag: previewTag(key), ...(d.audience === 'team' ? { audience: 'team' as const } : {}) });
  return { key: `template:${key}`, subject: p.subject, html: inlineLogoForPreview(p.html), text: p.text, priority: p.priority!, audience: p.audience!, headers: p.headers ?? {}, errors: draft ? templateErrors(key, parts) : [] };
}

/** Liste pour l'écran Contenus → E-mails automatiques. */
export async function adminTemplates(db: DbOrTx) {
  const rows = await db.select().from(emailTemplates);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return {
    groups: EMAIL_GROUPS,
    items: EMAIL_DEFS.map((d) => {
      const r = byKey.get(d.key);
      return {
        key: d.key,
        group: d.group,
        label: d.label,
        when: d.when,
        audience: d.audience,
        vars: d.vars.map((x) => ({ name: x.name, label: x.label, required: Boolean(x.required), sample: sampleVars(d)[x.name] ?? '' })),
        hasButton: Boolean(d.button),
        default: defaults(d),
        custom: r ? { subject: r.subject, preheader: r.preheader ?? '', body: r.body, buttonLabel: r.buttonLabel ?? '', updatedAt: r.updatedAt } : null,
      };
    }),
  };
}
