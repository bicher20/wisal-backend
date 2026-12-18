import { env } from '../../config/env.js';
import { escape, layout } from '../../shared/email/templates.js';
import { RUBRIC_LABELS, type LeadRubric as Rubric } from './leads.schema.js';

const crmLink = (leadId: string) => `${env.ADMIN_URL}/crm/leads/${leadId}`;
const fmt = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(d);

/** Accusé de réception envoyé au praticien. */
export function leadAckEmail(p: { firstName: string; reference: string; rubric: Rubric }) {
  const subject = `Votre demande ${p.reference} est bien reçue`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(p.firstName)},</p>
<p>Votre demande <strong>${RUBRIC_LABELS[p.rubric]}</strong> est bien enregistrée sous la référence <strong>${p.reference}</strong>.</p>
<p>Un conseiller Wisal vous contacte rapidement. Vous pouvez suivre son avancement dans votre espace.</p>
<p><a href="${env.WEB_URL}/mon-espace/demandes" style="color:#1a1a1a">Suivre ma demande</a></p>`,
  );
  const text = `Bonjour ${p.firstName},\n\nVotre demande ${RUBRIC_LABELS[p.rubric]} est enregistrée sous la référence ${p.reference}.\nUn conseiller Wisal vous contacte rapidement.\nSuivre : ${env.WEB_URL}/mon-espace/demandes`;
  return { subject, html, text };
}

/** Accusé de réception pour un visiteur sans compte, avec invitation à créer son compte. */
export function guestLeadAckEmail(p: { name: string; reference: string; rubric: Rubric; link: string }) {
  const subject = `Votre demande ${p.reference} est bien reçue`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(p.name)},</p>
<p>Votre demande <strong>${RUBRIC_LABELS[p.rubric]}</strong> est bien enregistrée sous la référence <strong>${p.reference}</strong>. Un conseiller Wisal vous rappelle rapidement.</p>
<p>Pour suivre votre demande, échanger avec l'équipe et recevoir des alertes, créez votre compte gratuit avec cette même adresse email : votre demande y apparaîtra automatiquement.</p>
<p><a href="${p.link}" style="color:#1a1a1a">Créer mon compte</a></p>
<p style="color:#71717a;font-size:13px">Vous n'êtes pas à l'origine de cette demande ? Ignorez cet email.</p>`,
  );
  const text = `Bonjour ${p.name},\n\nVotre demande ${RUBRIC_LABELS[p.rubric]} est enregistrée sous la référence ${p.reference}. Un conseiller Wisal vous rappelle rapidement.\nCréez votre compte avec cette adresse pour la suivre : ${p.link}`;
  return { subject, html, text };
}

/** Alerte équipe : un nouveau lead à traiter, avec les coordonnées du demandeur. */
export function leadAlertEmail(p: { reference: string; rubric: Rubric; leadId: string; slaDueAt: Date; contact?: { name: string; email: string; phone: string | null }; hasAccount?: boolean }) {
  const subject = `Nouveau lead ${RUBRIC_LABELS[p.rubric]} — ${p.reference}`;
  const c = p.contact;
  const who = c
    ? `<p><strong>${escape(c.name)}</strong>${p.hasAccount ? '' : ' (sans compte)'}<br>${escape(c.email)}${c.phone ? `<br>${escape(c.phone)}` : ''}</p>`
    : '';
  const html = layout(
    subject,
    `<p>Un nouveau lead <strong>${RUBRIC_LABELS[p.rubric]}</strong> vient d'arriver.</p>
${who}
<p>Premier contact attendu avant le <strong>${fmt(p.slaDueAt)}</strong>.</p>
<p><a href="${crmLink(p.leadId)}" style="color:#1a1a1a">Ouvrir dans le CRM</a></p>`,
  );
  const whoText = c ? `\n${c.name}${p.hasAccount ? '' : ' (sans compte)'} · ${c.email}${c.phone ? ` · ${c.phone}` : ''}` : '';
  return { subject, html, text: `${subject}${whoText}\nPremier contact avant le ${fmt(p.slaDueAt)}.\n${crmLink(p.leadId)}` };
}

export function leadEscalationEmail(p: { reference: string; rubric: Rubric; leadId: string }) {
  const subject = `Délai dépassé — lead ${p.reference}`;
  const html = layout(
    subject,
    `<p>Le lead <strong>${p.reference}</strong> (${RUBRIC_LABELS[p.rubric]}) n'a pas encore été contacté dans le délai prévu.</p>
<p><a href="${crmLink(p.leadId)}" style="color:#1a1a1a">Traiter maintenant</a></p>`,
  );
  return { subject, html, text: `${subject}\n${crmLink(p.leadId)}` };
}

export function dailyDigestEmail(p: { date: string; total: number; byRubric: { rubric: Rubric; n: number }[]; overdue: { reference: string; id: string }[]; open: number }) {
  const subject = `Résumé Wisal du ${p.date} : ${p.total} nouveau${p.total > 1 ? 'x' : ''} lead${p.total > 1 ? 's' : ''}`;
  const rows = p.byRubric.map((r) => `<li>${RUBRIC_LABELS[r.rubric]} : ${r.n}</li>`).join('') || '<li>Aucun</li>';
  const late = p.overdue.map((o) => `<li><a href="${crmLink(o.id)}" style="color:#1a1a1a">${o.reference}</a></li>`).join('') || '<li>Aucun</li>';
  const html = layout(
    subject,
    `<p><strong>Nouveaux leads hier :</strong></p><ul>${rows}</ul>
<p><strong>Leads ouverts :</strong> ${p.open}</p>
<p><strong>En retard (sans premier contact) :</strong></p><ul>${late}</ul>
<p><a href="${env.ADMIN_URL}/crm" style="color:#1a1a1a">Ouvrir le CRM</a></p>`,
  );
  const text = `${subject}\n\n${p.byRubric.map((r) => `${RUBRIC_LABELS[r.rubric]} : ${r.n}`).join('\n')}\nOuverts : ${p.open}\nEn retard : ${p.overdue.map((o) => o.reference).join(', ') || 'aucun'}`;
  return { subject, html, text };
}
