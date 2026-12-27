import { env } from '../../config/env.js';
import type { DbOrTx } from '../../db/client.js';
import { escape } from '../../shared/email/templates.js';
import { renderMail } from '../emails/emails.templates.js';
import { RUBRIC_LABELS, type LeadRubric as Rubric } from './leads.schema.js';

/**
 * E-mails des demandes : textes modifiables dans Contenus → E-mails automatiques (catalogue emails.catalog.ts) ;
 * ce fichier ne fait que préparer les variables.
 */
const crmLink = (leadId: string) => `${env.ADMIN_URL}/crm/leads/${leadId}`;
const fmt = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(d);

/** « lundi 28 décembre à 11:00 », heure du Maroc ; vide si aucun rappel n'est promis. */
const callbackText = (d: Date | null) => (d ? new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Casablanca' }).format(d) : '');

/** Accusé de réception envoyé au praticien. */
export function leadAckEmail(db: DbOrTx, p: { firstName: string; reference: string; rubric: Rubric; callbackBy: Date | null }) {
  return renderMail(db, 'lead_ack', { firstName: p.firstName, reference: p.reference, rubric: RUBRIC_LABELS[p.rubric], link: `${env.WEB_URL}/espace/demandes`, callback: callbackText(p.callbackBy) });
}

/** Accusé de réception pour un visiteur sans compte, avec invitation à créer son compte. */
export function guestLeadAckEmail(db: DbOrTx, p: { name: string; reference: string; rubric: Rubric; link: string; consentLink: string; callbackBy: Date | null }) {
  return renderMail(db, 'guest_lead_ack', { name: p.name, reference: p.reference, rubric: RUBRIC_LABELS[p.rubric], link: p.link, consentLink: p.consentLink, callback: callbackText(p.callbackBy) });
}

/** Alerte équipe : un nouveau lead à traiter, avec les coordonnées du demandeur. */
export function leadAlertEmail(db: DbOrTx, p: { reference: string; rubric: Rubric; leadId: string; slaDueAt: Date; contact?: { name: string; email: string; phone: string | null }; hasAccount?: boolean }) {
  const c = p.contact;
  return renderMail(db, 'lead_alert', {
    reference: p.reference,
    rubric: RUBRIC_LABELS[p.rubric],
    deadline: fmt(p.slaDueAt),
    contactName: c?.name ?? '',
    contactEmail: c?.email ?? '',
    contactPhone: c?.phone ?? '',
    guest: c && !p.hasAccount ? '1' : '',
    link: crmLink(p.leadId),
  });
}

export function leadEscalationEmail(db: DbOrTx, p: { reference: string; rubric: Rubric; leadId: string }) {
  return renderMail(db, 'lead_escalation', { reference: p.reference, rubric: RUBRIC_LABELS[p.rubric], link: crmLink(p.leadId) });
}

/** Équipe : la relance d'un lead perdu arrive à échéance (le lead est rouvert). */
export function leadRecontactEmail(db: DbOrTx, p: { reference: string; rubric: Rubric; leadId: string; reason: string }) {
  return renderMail(db, 'lead_recontact', { reference: p.reference, rubric: RUBRIC_LABELS[p.rubric], reason: p.reason, link: crmLink(p.leadId) });
}

/** Équipe : devis, refus, choix ou rappel sur une demande sans responsable. */
export function leadUpdateEmail(db: DbOrTx, p: { reference: string; rubric: Rubric; leadId: string; title: string; summary: string }) {
  return renderMail(db, 'lead_update', { reference: p.reference, rubric: RUBRIC_LABELS[p.rubric], title: p.title, summary: p.summary, link: crmLink(p.leadId) });
}

export function dailyDigestEmail(db: DbOrTx, p: { date: string; total: number; byRubric: { rubric: Rubric; n: number }[]; overdue: { reference: string; id: string }[]; open: number }) {
  return renderMail(db, 'daily_digest', {
    date: p.date,
    total: p.total,
    plural: p.total > 1 ? '1' : '',
    open: p.open,
    byRubricHtml: p.byRubric.map((r) => `<li>${escape(RUBRIC_LABELS[r.rubric])} : ${r.n}</li>`).join(''),
    overdueHtml: p.overdue.map((o) => `<li><a href="${escape(crmLink(o.id))}">${escape(o.reference)}</a></li>`).join(''),
    link: `${env.ADMIN_URL}/crm`,
  });
}
