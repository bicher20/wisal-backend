import type { Queue } from 'bullmq';
import { fermerProducteur, FileProductrice } from './producteur.js';

export const QUEUES = { emails: 'emails', outbox: 'outbox' } as const;

export const fileEmails = new FileProductrice(QUEUES.emails, {
  attempts: 5, // = EMAIL_MAX_ATTEMPTS du mailer
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
});

export const getEmailQueue = (): Queue => fileEmails.get();

export async function closeQueues(): Promise<void> {
  await fileEmails.fermer();
}

/** Connexion partagée par toutes les files côté producteur : à fermer après elles. */
export { fermerProducteur };
