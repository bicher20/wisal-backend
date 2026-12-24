import type { Queue } from 'bullmq';
import { fermerProducteur, FileProductrice } from './producteur.js';

export const QUEUES = { emails: 'emails', outbox: 'outbox' } as const;

const UN_JOUR_S = 24 * 3600;

export const fileEmails = new FileProductrice(QUEUES.emails, {
  attempts: 5, // = EMAIL_MAX_ATTEMPTS du mailer
  backoff: { type: 'exponential', delay: 10_000 },
  // Le contenu est déjà effacé à la fin de la tâche (emails.worker.ts) ; un jour au plus pour le reste
  removeOnComplete: { age: UN_JOUR_S, count: 1000 },
  removeOnFail: { age: UN_JOUR_S, count: 5000 },
});

/**
 * Cadence du worker des e-mails. Autant d'envois à la fois que d'envois par seconde : la cadence est tenue tant qu'un envoi dure moins
 * d'une seconde. Avec deux à la fois, un envoi de 0,5 s la bloquerait à 4 par seconde.
 */
export const cadenceEmails = (parSeconde: number) => ({ concurrency: parSeconde, limiter: { max: parSeconde, duration: 1000 } });

export const getEmailQueue = (): Queue => fileEmails.get();

export async function closeQueues(): Promise<void> {
  await fileEmails.fermer();
}

/** Connexion partagée par toutes les files côté producteur : à fermer après elles. */
export { fermerProducteur };
