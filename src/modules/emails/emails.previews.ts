import type { DbOrTx } from '../../db/client.js';
import { prepareMail, type Mail } from '../../shared/email/mailer.js';
import { EMAIL_DEFS, EMAIL_GROUPS, EMAIL_INDEX } from './emails.catalog.js';
import { previewTag, previewTemplate, renderParts, sampleVars, type TemplateInput } from './emails.templates.js';

/**
 * Aperçus des e-mails pour l'admin (et pour le test d'envoi réel du workflow GitHub) : chaque modèle du catalogue,
 * avec son texte actuel (modifié ou par défaut) et des données d'exemple inventées.
 * Anciennes clés d'aperçu conservées (workflow, liens existants) : notification → lead_alert, supply_order → commande confirmée.
 */
const ALIASES: Record<string, string> = { notification: 'lead_alert', supply_order: 'supply_order_confirmed' };
const keyOf = (key: string) => {
  const k = key.startsWith('template:') ? key.slice('template:'.length) : key;
  return ALIASES[k] ?? k;
};

/** Exemples utilisés par les scripts (rendu local, test d'envoi réel) : une entrée par modèle (hors automatisations). */
export const PREVIEW_SAMPLES: Record<string, { label: string }> = Object.fromEntries(EMAIL_DEFS.filter((d) => !d.automation).map((d) => [d.key, { label: d.label }]));

export type Preview = { key: string; subject: string; html: string; text: string; priority: string; audience: string; headers: Record<string, string> };

export const previewKeys = () => EMAIL_DEFS.map((d) => ({ key: d.key, label: `${EMAIL_GROUPS[d.group]} — ${d.label}`, editable: true }));

/** E-mail d'exemple prêt à l'envoi (logo en cid:, pied de page du destinataire) : test d'envoi réel du workflow GitHub. */
export async function sampleMail(key: string, to: string, subjectPrefix = ''): Promise<Mail> {
  const k = keyOf(key);
  const d = EMAIL_INDEX.get(k)!;
  const m = renderParts(k, { subject: d.subject, preheader: d.preheader ?? '', body: d.body, buttonLabel: d.button?.label ?? '' }, sampleVars(d), false);
  return prepareMail({ to, ...m, subject: `${subjectPrefix}${m.subject}`, tag: previewTag(k), ...(d.audience === 'team' ? { audience: 'team' as const } : {}) });
}

/** Aperçu d'un modèle avec son texte actuel (`db` absent : texte par défaut, pour les scripts). */
export async function renderPreview(db: DbOrTx | null, key: string): Promise<Preview | null> {
  const k = keyOf(key);
  if (!EMAIL_INDEX.has(k)) return null;
  const { errors: _e, ...p } = await previewTemplate(db, k);
  return { ...p, key };
}

/** Aperçu d'un modèle en cours d'édition (non enregistré) : mêmes règles que l'envoi réel. */
export async function renderDraftPreview(db: DbOrTx, key: string, draft: TemplateInput) {
  return previewTemplate(db, keyOf(key), draft);
}
