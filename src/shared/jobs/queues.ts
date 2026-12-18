import { Queue } from 'bullmq';
import { bullConnection } from './redis.js';

export const QUEUES = { emails: 'emails', outbox: 'outbox' } as const;

let emailQueue: Queue | undefined;

export function getEmailQueue(): Queue {
  emailQueue ??= new Queue(QUEUES.emails, {
    connection: bullConnection,
    defaultJobOptions: {
      attempts: 5, // = EMAIL_MAX_ATTEMPTS du mailer
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    },
  });
  return emailQueue;
}

export async function closeQueues(): Promise<void> {
  await emailQueue?.close();
}
