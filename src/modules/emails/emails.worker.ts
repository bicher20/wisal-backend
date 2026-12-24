import { DelayedError, type Job } from 'bullmq';
import { logger } from '../../shared/utils/logger.js';
import { deliverMail, type DeliverResult, type Mail } from '../../shared/email/mailer.js';

/** Envoi d'une tâche de la file des e-mails (src/worker.ts). */
export async function traiterEmail(job: Job<Mail>, token?: string): Promise<DeliverResult> {
  const r = await deliverMail(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 });
  // Report (plafond, priorité, 429) : le travail attend la date prévue sans consommer de tentative
  if (r.status === 'deferred' && r.deferredUntil) {
    await job.moveToDelayed(r.deferredUntil.getTime(), token);
    throw new DelayedError();
  }
  await effacerContenu(job);
  return r;
}

/** Échec définitif : le renvoi se fait depuis le journal, la file n'a plus besoin du contenu. */
export async function apresEchecEmail(job: Job<Mail>): Promise<void> {
  if (job.finishedOn) await effacerContenu(job);
}

/**
 * La file garde la tâche finie quelque temps (son résultat sert à réparer le journal), jamais l'adresse, le texte ni le code
 * (loi 09-08). Une erreur ici ne fait pas renvoyer l'e-mail : la limite d'âge de la file efface alors la tâche.
 */
async function effacerContenu(job: Job<Mail>): Promise<void> {
  const { deliveryId, tag } = job.data;
  await job.updateData({ deliveryId, tag } as Mail).catch((err: unknown) => logger.warn({ err, deliveryId }, 'Contenu d’un e-mail fini non effacé de la file'));
}
