import { env } from '../../config/env.js';
import type { DbOrTx } from '../../db/client.js';
import type { AcademyCourse, AcademySession } from '../../db/schema.js';
import { refreshContentCache, textOf } from '../content/content.service.js';
import { renderMail } from '../emails/emails.templates.js';

/**
 * E-mails Academy : textes modifiables dans Contenus → E-mails automatiques (catalogue emails.catalog.ts) ;
 * morceaux de phrases (lieu, tarif, échéance) dans Libellés et listes → E-mails. Ce fichier prépare les variables.
 */
const fmt = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(d);
/** Date d'une session telle qu'écrite dans les messages. */
export const sessionDate = fmt;
const price = (n: number | null | undefined) => (n ? `${new Intl.NumberFormat('fr-FR').format(n)} MAD` : textOf('email.formation.gratuit'));
const courseLink = (c: Pick<AcademyCourse, 'slug'>) => `${env.WEB_URL}/academy/${c.slug}`;
const mySpace = `${env.WEB_URL}/espace/academy`;

function where(s: AcademySession | null) {
  if (!s) return textOf('email.formation.elearning');
  const date = fmt(s.startsAt);
  if (!s.city) return textOf('email.formation.lieu_en_ligne', { date });
  return s.venue ? textOf('email.formation.lieu_ville_salle', { date, ville: s.city, salle: s.venue }) : textOf('email.formation.lieu_ville', { date, ville: s.city });
}

/** Confirmation (ou liste d'attente) envoyée au participant. */
export async function registrationEmail(db: DbOrTx, p: { firstName: string; course: AcademyCourse; session: AcademySession | null; status: string; paidOnline?: boolean }) {
  await refreshContentCache(db);
  return renderMail(db, p.status === 'waitlisted' ? 'academy_waitlisted' : 'academy_registration', {
    firstName: p.firstName,
    course: p.course.title,
    where: where(p.session),
    price: price(p.session ? p.session.price : p.course.elearningPrice),
    paidOnline: p.paidOnline ? '1' : '',
    link: mySpace,
  });
}

export async function organizerNewRegistrationEmail(db: DbOrTx, p: { firstName: string; course: AcademyCourse; session: AcademySession | null; status: string; attendee: string; paidOnline?: boolean }) {
  await refreshContentCache(db);
  return renderMail(db, 'academy_organizer_registration', {
    firstName: p.firstName,
    course: p.course.title,
    where: where(p.session),
    attendee: p.attendee,
    waitlisted: p.status === 'waitlisted' ? '1' : '',
    paidOnline: p.paidOnline ? '1' : '',
    link: `${env.WEB_URL}/espace/academy/organisateur/${p.course.id}`,
  });
}

export async function promotedEmail(db: DbOrTx, p: { firstName: string; course: AcademyCourse; session: AcademySession; payBy?: Date | null }) {
  await refreshContentCache(db);
  const vars = { firstName: p.firstName, course: p.course.title, where: where(p.session), link: mySpace };
  return p.payBy ? renderMail(db, 'academy_promoted_pay', { ...vars, payBy: fmt(p.payBy) }) : renderMail(db, 'academy_promoted', vars);
}

export async function sessionCancelledEmail(db: DbOrTx, p: { firstName: string; course: AcademyCourse; session: AcademySession; reason: string }) {
  return renderMail(db, 'academy_session_cancelled', { firstName: p.firstName, course: p.course.title, date: fmt(p.session.startsAt), reason: p.reason, link: courseLink(p.course) });
}

/** Date, lieu ou lien modifiés. Le lien de connexion n'est donné qu'aux inscriptions confirmées. */
export async function sessionChangedEmail(db: DbOrTx, p: { firstName: string; course: AcademyCourse; session: AcademySession; status: string; choice: boolean }) {
  await refreshContentCache(db);
  return renderMail(db, 'academy_session_changed', {
    firstName: p.firstName,
    course: p.course.title,
    where: where(p.session),
    waitlisted: p.status === 'waitlisted' ? '1' : '',
    choice: p.choice ? '1' : '',
    onlineUrl: p.status === 'confirmed' ? (p.session.onlineUrl ?? '') : '',
    link: mySpace,
  });
}

/** Inscription annulée par quelqu'un d'autre, ou paiement remboursé. */
export async function registrationCancelledEmail(db: DbOrTx, p: { firstName: string; course: AcademyCourse; session: AcademySession | null; paidOnline: boolean; refunded: boolean }) {
  await refreshContentCache(db);
  return renderMail(db, 'academy_registration_cancelled', {
    firstName: p.firstName,
    course: p.course.title,
    where: where(p.session),
    refunded: p.refunded ? '1' : '',
    paidOnline: p.paidOnline && !p.refunded ? '1' : '',
    link: mySpace,
  });
}

export async function reminderEmail(db: DbOrTx, p: { firstName: string; course: AcademyCourse; session: AcademySession; daysBefore: number }) {
  await refreshContentCache(db);
  const when = p.daysBefore === 1 ? textOf('email.formation.demain') : p.daysBefore === 7 ? textOf('email.formation.semaine') : textOf('email.formation.jours', { jours: p.daysBefore });
  return renderMail(db, 'academy_reminder', { firstName: p.firstName, course: p.course.title, when, where: where(p.session), onlineUrl: p.session.onlineUrl ?? '', link: mySpace });
}

export async function moderationEmail(db: DbOrTx, p: { firstName: string; course: AcademyCourse; approved: boolean; reason?: string | undefined }) {
  return renderMail(db, p.approved ? 'academy_course_published' : 'academy_course_rejected', {
    firstName: p.firstName,
    course: p.course.title,
    reason: p.reason ?? '',
    link: p.approved ? courseLink(p.course) : `${env.WEB_URL}/espace/academy/organisateur/${p.course.id}`,
  });
}
