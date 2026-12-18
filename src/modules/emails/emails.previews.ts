import { env } from '../../config/env.js';
import type { DbOrTx } from '../../db/client.js';
import { inlineLogoForPreview } from '../../shared/email/design/assets.js';
import { prepareMail, type Mail } from '../../shared/email/mailer.js';
import { escape, layout, loginCodeEmail, otpEmail } from '../../shared/email/templates.js';
import { htmlToText } from '../../shared/email/design/text.js';
import { leadAckEmail, leadAlertEmail } from '../leads/leads.emails.js';
import { renderEmailTemplate } from '../cms/cms.service.js';
import { cleanHtml, EMAIL_TEMPLATE_KEYS } from '../cms/cms.schema.js';

/**
 * Aperçus des e-mails pour l'admin (et pour le test d'envoi réel du workflow GitHub) : données d'exemple inventées.
 * Les modèles modifiables (Contenus → E-mails automatiques) sont rendus avec leur texte actuel.
 */
const SAMPLE_VARS: Record<string, string> = {
  firstName: 'Salma',
  prenom: 'Salma',
  name: 'Salma Idrissi',
  code: '482915',
  reference: 'WSL-2612-0042',
  rubric: 'Équipement',
  title: 'Fauteuil dentaire Sirona C8+ (2021)',
  jobTitle: 'Assistant(e) dentaire — Rabat Agdal',
  candidateName: 'Yassine Alaoui',
  status: 'Entretien proposé',
  total: '12 480,00 MAD',
  suivi: 'MA-7781-2234',
  lien: `${env.WEB_URL}/supply/commande/CMD-2612-0042`,
  link: `${env.WEB_URL}/espace/demandes`,
};

type Sample = { label: string; build: () => Pick<Mail, 'subject' | 'html' | 'text' | 'tag'> };

export const PREVIEW_SAMPLES: Record<string, Sample> = {
  login_code: { label: 'Code de connexion', build: () => ({ ...loginCodeEmail({ firstName: 'Salma', code: '482915' }), tag: 'login_code' }) },
  verify_email: { label: 'Confirmation d’inscription', build: () => ({ ...otpEmail({ firstName: 'Salma', code: '482915', purpose: 'verify_email' }), tag: 'verify_email' }) },
  reset_password: { label: 'Mot de passe oublié', build: () => ({ ...otpEmail({ firstName: 'Salma', code: '482915', purpose: 'reset_password' }), tag: 'reset_password' }) },
  lead_ack: { label: 'Accusé de réception d’une demande', build: () => ({ ...leadAckEmail({ firstName: 'Salma', reference: 'WSL-2612-0042', rubric: 'equip' }), tag: 'lead_ack' }) },
  notification: {
    label: 'Notification à l’équipe (nouveau lead)',
    build: () => ({
      ...leadAlertEmail({ reference: 'WSL-2612-0042', rubric: 'equip', leadId: '00000000-0000-4000-8000-000000000042', slaDueAt: new Date(Date.now() + 4 * 3600_000), contact: { name: 'Salma Idrissi', email: 'salma.idrissi@exemple.ma', phone: '06 61 23 45 67' }, hasAccount: true }),
      tag: 'lead_alert',
    }),
  },
  supply_order: {
    label: 'Commande confirmée (Supply)',
    build: () => {
      const subject = 'Commande CMD-2612-0042 confirmée';
      const link = SAMPLE_VARS.lien!;
      return {
        subject,
        html: layout(
          subject,
          `<h1>Merci pour votre commande</h1><p>Bonjour Salma,</p><p>Votre commande <strong>CMD-2612-0042</strong> d’un montant de <strong>12 480,00 MAD</strong> est confirmée. Nous vous écrivons dès son expédition.</p><p><a href="${link}">Suivre ma commande</a></p>`,
        ),
        text: `Bonjour Salma,\n\nVotre commande CMD-2612-0042 (12 480,00 MAD) est confirmée.\nSuivre ma commande : ${link}`,
        tag: 'supply_order_confirmed',
      };
    },
  },
  search_alert: {
    label: 'Alerte de recherche (non transactionnel)',
    build: () => {
      const subject = '3 nouvelles annonces pour « Cabinet à reprendre — Casablanca »';
      const items = [
        ['Cabinet 2 fauteuils, Maârif', 'Casablanca'],
        ['Cabinet équipé avec patientèle, Gauthier', 'Casablanca'],
        ['Local médical 90 m², Bourgogne', 'Casablanca'],
      ]
        .map(([t, c]) => `<li><a href="${env.WEB_URL}/transfer">${escape(t!)}</a> (${escape(c!)})</li>`)
        .join('');
      return {
        subject,
        html: layout(subject, `<p>Bonjour Salma,</p><p>De nouvelles annonces correspondent à votre recherche :</p><ul>${items}</ul><p><a href="${env.WEB_URL}/espace/alertes">Gérer mes alertes</a></p>`),
        text: `Bonjour Salma,\n\nDe nouvelles annonces correspondent à votre recherche :\n- Cabinet 2 fauteuils, Maârif (Casablanca)\n- Cabinet équipé avec patientèle, Gauthier (Casablanca)\n- Local médical 90 m², Bourgogne (Casablanca)\n\nGérer mes alertes : ${env.WEB_URL}/espace/alertes`,
        tag: 'search_alert',
      };
    },
  },
};

export type Preview = { key: string; subject: string; html: string; text: string; priority: string; audience: string; headers: Record<string, string> };

async function finalize(key: string, m: Pick<Mail, 'subject' | 'html' | 'text' | 'tag'>, to = 'apercu@exemple.ma'): Promise<Preview> {
  const p = await prepareMail({ to, ...m });
  return { key, subject: p.subject, html: inlineLogoForPreview(p.html), text: p.text, priority: p.priority!, audience: p.audience!, headers: p.headers ?? {} };
}

export const previewKeys = () => [
  ...Object.entries(PREVIEW_SAMPLES).map(([key, s]) => ({ key, label: s.label, editable: false })),
  ...Object.keys(EMAIL_TEMPLATE_KEYS).map((key) => ({ key: `template:${key}`, label: `Modèle modifiable : ${key}`, editable: true })),
];

/** E-mail d'exemple prêt à l'envoi (logo en cid:, pied de page du destinataire) : test d'envoi réel du workflow GitHub. */
export async function sampleMail(key: keyof typeof PREVIEW_SAMPLES, to: string, subjectPrefix = ''): Promise<Mail> {
  const s = PREVIEW_SAMPLES[key]!.build();
  return prepareMail({ to, ...s, subject: `${subjectPrefix}${s.subject}` });
}

/** Aperçu d'un exemple, ou d'un modèle modifiable avec son texte actuel (null si le modèle n'a pas été modifié). */
export async function renderPreview(db: DbOrTx, key: string): Promise<Preview | null> {
  if (key.startsWith('template:')) {
    const k = key.slice('template:'.length);
    const vars = Object.fromEntries((EMAIL_TEMPLATE_KEYS[k as keyof typeof EMAIL_TEMPLATE_KEYS] ?? []).map((v) => [v, SAMPLE_VARS[v] ?? `{{${v}}}`]));
    const custom = await renderEmailTemplate(db, k, vars);
    return custom ? finalize(key, { ...custom, tag: k }) : null;
  }
  const s = PREVIEW_SAMPLES[key];
  return s ? finalize(key, s.build()) : null;
}

/** Aperçu d'un modèle en cours d'édition (non enregistré) : mêmes règles que l'envoi réel. */
export async function renderDraftPreview(key: string, subject: string, body: string): Promise<Preview> {
  const vars = Object.fromEntries((EMAIL_TEMPLATE_KEYS[key as keyof typeof EMAIL_TEMPLATE_KEYS] ?? []).map((v) => [v, SAMPLE_VARS[v] ?? '']));
  const esc = (s: string) => escape(s);
  const fill = (s: string, e: boolean) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => (k in vars ? (e ? esc(vars[k]!) : vars[k]!) : ''));
  const html = cleanHtml(fill(body, true));
  const subj = fill(subject, false);
  return finalize(`template:${key}`, { subject: subj, html: layout(subj, html), text: htmlToText(html), tag: key });
}
