import { env } from '../../config/env.js';
import type { AcademyCourse, AcademySession } from '../../db/schema.js';
import { escape, layout } from '../../shared/email/templates.js';

const fmt = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(d);
const price = (n: number | null | undefined) => (n ? `${new Intl.NumberFormat('fr-FR').format(n)} MAD` : 'Gratuit');
const courseLink = (c: Pick<AcademyCourse, 'slug'>) => `${env.WEB_URL}/academy/${c.slug}`;
const mySpace = `${env.WEB_URL}/espace/academy`;
const PAYMENT_NOTE = 'Le règlement éventuel se fait directement auprès de l’organisateur, qui vous contactera.';
const PAID_NOTE = 'Votre paiement par carte a bien été reçu par Wisal.ma : aucun autre règlement ne vous sera demandé pour cette inscription.';
const paymentNote = (paidOnline?: boolean) => (paidOnline ? PAID_NOTE : PAYMENT_NOTE);

function where(s: AcademySession | null) {
  if (!s) return 'E-learning, à votre rythme';
  return `${fmt(s.startsAt)}${s.city ? ` — ${s.city}${s.venue ? `, ${s.venue}` : ''}` : ' — en ligne'}`;
}

/** Confirmation (ou liste d'attente) envoyée au participant. */
export function registrationEmail(p: { firstName: string; course: AcademyCourse; session: AcademySession | null; status: string; paidOnline?: boolean }) {
  const waiting = p.status === 'waitlisted';
  const subject = waiting ? `Liste d’attente : ${p.course.title}` : `Inscription confirmée : ${p.course.title}`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(p.firstName)},</p>
<p>${waiting ? 'La session est complète : vous êtes sur la <strong>liste d’attente</strong>. Si une place se libère, elle vous est attribuée automatiquement et vous recevez un email.' : 'Votre inscription est <strong>confirmée</strong>.'}</p>
<p><strong>${escape(p.course.title)}</strong><br>${escape(where(p.session))}<br>Tarif : ${price(p.session ? p.session.price : p.course.elearningPrice)}</p>
<p>${paymentNote(p.paidOnline)}</p>
<p><a href="${mySpace}" style="color:#1a1a1a">Voir mes formations</a></p>`,
  );
  const text = `Bonjour ${p.firstName},\n\n${waiting ? 'Session complète : vous êtes sur la liste d’attente. Si une place se libère, elle vous est attribuée automatiquement.' : 'Votre inscription est confirmée.'}\n\n${p.course.title}\n${where(p.session)}\nTarif : ${price(p.session ? p.session.price : p.course.elearningPrice)}\n\n${paymentNote(p.paidOnline)}\n\nMes formations : ${mySpace}`;
  return { subject, html, text };
}

export function organizerNewRegistrationEmail(p: { firstName: string; course: AcademyCourse; session: AcademySession | null; status: string; attendee: string; paidOnline?: boolean }) {
  const subject = `${p.status === 'waitlisted' ? 'Liste d’attente' : 'Nouvelle inscription'} : ${p.course.title}`;
  const link = `${env.WEB_URL}/espace/academy/organisateur/${p.course.id}`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(p.firstName)},</p>
<p><strong>${escape(p.attendee)}</strong> s’est inscrit(e)${p.status === 'waitlisted' ? ' en liste d’attente' : ''} à <strong>${escape(p.course.title)}</strong> (${escape(where(p.session))}).</p>
${p.paidOnline ? '<p>Inscription <strong>payée par carte sur Wisal.ma</strong>.</p>' : ''}
<p>Ses coordonnées sont dans votre espace organisateur, avec l’export des inscrits.</p>
<p><a href="${link}" style="color:#1a1a1a">Voir les inscrits</a></p>`,
  );
  const text = `Bonjour ${p.firstName},\n\n${p.attendee} s’est inscrit(e)${p.status === 'waitlisted' ? ' en liste d’attente' : ''} à ${p.course.title} (${where(p.session)}).${p.paidOnline ? '\nInscription payée par carte sur Wisal.ma.' : ''}\nInscrits : ${link}`;
  return { subject, html, text };
}

export function promotedEmail(p: { firstName: string; course: AcademyCourse; session: AcademySession; payBy?: Date | null }) {
  const subject = `Une place s’est libérée : ${p.course.title}`;
  const status = p.payBy
    ? `une place s’est libérée et elle vous est <strong>réservée jusqu’au ${escape(fmt(p.payBy))}</strong> : réglez votre inscription par carte depuis votre espace pour la confirmer.`
    : `une place s’est libérée et votre inscription à <strong>${escape(p.course.title)}</strong> est maintenant <strong>confirmée</strong>.`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(p.firstName)},</p>
<p>Bonne nouvelle : ${status}</p>
<p><strong>${escape(p.course.title)}</strong><br>${escape(where(p.session))}</p>
<p>Vous ne pouvez plus venir ? Annulez depuis votre espace pour libérer la place.</p>
${p.payBy ? '' : `<p>${PAYMENT_NOTE}</p>`}
<p><a href="${mySpace}" style="color:#1a1a1a">${p.payBy ? 'Payer et confirmer ma place' : 'Voir mes formations'}</a></p>`,
  );
  const text = p.payBy
    ? `Bonjour ${p.firstName},\n\nUne place s’est libérée pour ${p.course.title} : elle vous est réservée jusqu’au ${fmt(p.payBy)}. Réglez votre inscription par carte depuis votre espace pour la confirmer : ${mySpace}\n${where(p.session)}`
    : `Bonjour ${p.firstName},\n\nUne place s’est libérée : votre inscription à ${p.course.title} est confirmée.\n${where(p.session)}\nVous ne pouvez plus venir ? Annulez depuis votre espace : ${mySpace}\n\n${PAYMENT_NOTE}`;
  return { subject, html, text };
}

export function sessionCancelledEmail(p: { firstName: string; course: AcademyCourse; session: AcademySession; reason: string }) {
  const subject = `Session annulée : ${p.course.title}`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(p.firstName)},</p>
<p>L’organisateur a annulé la session du ${escape(fmt(p.session.startsAt))} de <strong>${escape(p.course.title)}</strong>.</p>
<p>Motif : ${escape(p.reason)}</p>
<p>Si vous aviez réglé l’organisateur, le remboursement se fait directement avec lui. D’autres dates sont peut-être disponibles :</p>
<p><a href="${courseLink(p.course)}" style="color:#1a1a1a">Voir la formation</a></p>`,
  );
  const text = `Bonjour ${p.firstName},\n\nLa session du ${fmt(p.session.startsAt)} de ${p.course.title} est annulée.\nMotif : ${p.reason}\nRemboursement éventuel : directement avec l’organisateur.\nAutres dates : ${courseLink(p.course)}`;
  return { subject, html, text };
}

export function reminderEmail(p: { firstName: string; course: AcademyCourse; session: AcademySession; daysBefore: number }) {
  const when = p.daysBefore === 1 ? 'demain' : p.daysBefore === 7 ? 'dans une semaine' : `dans ${p.daysBefore} jours`;
  const subject = `Rappel : ${p.course.title} ${when}`;
  const access = p.session.onlineUrl ? `<p>Lien de connexion : <a href="${escape(p.session.onlineUrl)}" style="color:#1a1a1a">${escape(p.session.onlineUrl)}</a></p>` : '';
  const html = layout(
    subject,
    `<p>Bonjour ${escape(p.firstName)},</p>
<p>Votre formation <strong>${escape(p.course.title)}</strong> commence ${when}.</p>
<p>${escape(where(p.session))}</p>${access}
<p>Vous ne pouvez plus venir ? Annulez depuis votre espace pour libérer votre place.</p>
<p><a href="${mySpace}" style="color:#1a1a1a">Mes formations</a></p>`,
  );
  const text = `Bonjour ${p.firstName},\n\nVotre formation ${p.course.title} commence ${when}.\n${where(p.session)}${p.session.onlineUrl ? `\nLien : ${p.session.onlineUrl}` : ''}\nAnnuler : ${mySpace}`;
  return { subject, html, text };
}

export function moderationEmail(p: { firstName: string; course: AcademyCourse; approved: boolean; reason?: string | undefined }) {
  const subject = p.approved ? `Formation publiée : ${p.course.title}` : `Formation à corriger : ${p.course.title}`;
  const link = p.approved ? courseLink(p.course) : `${env.WEB_URL}/espace/academy/organisateur/${p.course.id}`;
  const html = layout(
    subject,
    `<p>Bonjour ${escape(p.firstName)},</p>
<p>${p.approved ? 'Votre formation est en ligne sur Wisal.' : 'L’équipe Wisal n’a pas pu publier votre formation en l’état.'}</p>
${p.reason ? `<p>Motif : ${escape(p.reason)}</p>` : ''}
<p><a href="${link}" style="color:#1a1a1a">${p.approved ? 'Voir la formation' : 'Corriger et renvoyer'}</a></p>`,
  );
  const text = `Bonjour ${p.firstName},\n\n${p.approved ? 'Votre formation est en ligne.' : 'Votre formation doit être corrigée.'}${p.reason ? `\nMotif : ${p.reason}` : ''}\n${link}`;
  return { subject, html, text };
}
