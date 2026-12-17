import { Resend } from 'resend';
import { env, isTest } from '../../config/env.js';
import { getEmailQueue } from '../jobs/queues.js';
import { logger } from '../utils/logger.js';

export type Mail = { to: string; subject: string; html: string; text: string; tag?: string };

/** Boîte d'envoi en mémoire (tests et développement sans clé Resend). */
export const devOutbox: Mail[] = [];

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : undefined;

/** Envoi effectif (appelé par le worker, ou directement en test). */
export async function deliverMail(mail: Mail): Promise<void> {
  if (!resend) {
    devOutbox.push(mail);
    // En développement uniquement, le texte (avec le code) est affiché pour tester sans boîte mail
    logger.info({ to: mail.to, subject: mail.subject, tag: mail.tag, ...(env.NODE_ENV === 'development' ? { text: mail.text } : {}) }, 'Email (mode développement, non envoyé)');
    return;
  }
  const { error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to: mail.to,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    ...(mail.tag ? { tags: [{ name: 'type', value: mail.tag }] } : {}),
  });
  if (error) throw new Error(`Resend : ${error.message}`);
}

/** Met l'email en file (relances automatiques en cas d'échec). */
export async function sendMail(mail: Mail): Promise<void> {
  if (isTest) return deliverMail(mail);
  await getEmailQueue().add('send', mail);
}
