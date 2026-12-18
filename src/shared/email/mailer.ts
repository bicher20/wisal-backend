import { eq, sql } from 'drizzle-orm';
import { Resend } from 'resend';
import { env, isTest } from '../../config/env.js';
import { getEmailQueue } from '../jobs/queues.js';
import { logger } from '../utils/logger.js';

export type Mail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  tag?: string;
  /** Ligne du journal des envois à mettre à jour à chaque tentative (emails de l'équipe et emails de test). */
  deliveryId?: string;
};

/** Boîte d'envoi en mémoire (tests et développement sans clé Resend). */
export const devOutbox: Mail[] = [];

/** Transport : renvoie l'identifiant du fournisseur, ou lève une erreur. Remplaçable en test. */
export type MailTransport = (mail: Mail) => Promise<{ id: string | null }>;

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : undefined;

const defaultTransport: MailTransport = async (mail) => {
  if (!resend) {
    devOutbox.push(mail);
    // En développement uniquement, le texte (avec le code) est affiché pour tester sans boîte mail
    logger.info({ to: mail.to, subject: mail.subject, tag: mail.tag, ...(env.NODE_ENV === 'development' ? { text: mail.text } : {}) }, 'Email (mode développement, non envoyé)');
    return { id: null };
  }
  const { data, error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to: mail.to,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    ...(mail.tag ? { tags: [{ name: 'type', value: mail.tag }] } : {}),
  });
  if (error) throw new Error(`Resend : ${error.message}`);
  return { id: data?.id ?? null };
};

let transport: MailTransport = defaultTransport;

/** Tests : simuler un fournisseur (erreur, identifiant). Sans argument, rétablit le transport normal. */
export function setMailTransport(t?: MailTransport): void {
  transport = t ?? defaultTransport;
}

/** Met à jour le journal des envois (import différé : le mailer reste utilisable sans base). */
async function recordAttempt(deliveryId: string, outcome: { ok: true; providerId: string | null } | { ok: false; error: string; final: boolean }) {
  const { db } = await import('../../db/client.js');
  const { emailDeliveries } = await import('../../db/schema.js');
  await db
    .update(emailDeliveries)
    .set(
      outcome.ok
        ? { status: 'sent', providerId: outcome.providerId, sentAt: new Date(), lastAttemptAt: new Date(), attempts: sql`${emailDeliveries.attempts} + 1`, lastError: null }
        : { status: outcome.final ? 'failed' : 'queued', lastError: outcome.error.slice(0, 1000), lastAttemptAt: new Date(), attempts: sql`${emailDeliveries.attempts} + 1` },
    )
    .where(eq(emailDeliveries.id, deliveryId));
}

/**
 * Envoi effectif (appelé par le worker, ou directement en test).
 * `attempt` / `maxAttempts` : numéro de la tentative BullMQ, pour journaliser l'échec définitif.
 */
export async function deliverMail(mail: Mail, attempt = { attempt: 1, maxAttempts: 1 }): Promise<void> {
  try {
    const { id } = await transport(mail);
    if (mail.deliveryId) await recordAttempt(mail.deliveryId, { ok: true, providerId: id });
  } catch (err) {
    if (mail.deliveryId) {
      await recordAttempt(mail.deliveryId, { ok: false, error: err instanceof Error ? err.message : String(err), final: attempt.attempt >= attempt.maxAttempts }).catch((e) =>
        logger.error({ err: e }, 'Journal des envois non mis à jour'),
      );
    }
    throw err;
  }
}

/** Nombre de tentatives d'un email en file (doit correspondre à la file BullMQ). */
export const EMAIL_MAX_ATTEMPTS = 5;

/** Met l'email en file (relances automatiques en cas d'échec). */
export async function sendMail(mail: Mail): Promise<void> {
  if (isTest) return deliverMail(mail);
  await getEmailQueue().add('send', mail);
}
