import { Queue } from 'bullmq';
import { isTest } from '../../config/env.js';
import { bullConnection } from '../../shared/jobs/redis.js';

export const VISUELS_QUEUE = 'visuels';
export const VISUELS_GENERER_JOB = 'generer';
let queue: Queue | undefined;

/**
 * File des générations d'images (modèle de leads.jobs.ts). Une seule tentative de tâche : les 2 essais d'appel au
 * fournisseur, avec délai maximal chacun, sont faits par executerGeneration (statut « echec » consigné à la fin).
 */
export function visuelsQueue(): Queue {
  queue ??= new Queue(VISUELS_QUEUE, {
    connection: bullConnection,
    defaultJobOptions: { attempts: 1, removeOnComplete: 1000, removeOnFail: 5000 },
  });
  return queue;
}

/** Met une génération en file (identifiant de tâche = génération : jamais deux exécutions en parallèle). En test, l'appelant l'exécute. */
export async function planifierGeneration(generationId: string): Promise<void> {
  if (isTest) return;
  await visuelsQueue().add(VISUELS_GENERER_JOB, { generationId }, { jobId: `visuel-${generationId}` });
}

export async function closeVisuelsQueue(): Promise<void> {
  await queue?.close();
}
