import type { Queue } from 'bullmq';
import { isTest } from '../../config/env.js';
import { FileProductrice } from '../../shared/jobs/producteur.js';

export const VISUELS_QUEUE = 'visuels';
export const VISUELS_GENERER_JOB = 'generer';

/**
 * File des générations d'images (modèle de leads.jobs.ts). Une seule tentative de tâche : les 2 essais d'appel au
 * fournisseur, avec délai maximal chacun, sont faits par executerGeneration (statut « echec » consigné à la fin).
 */
const file = new FileProductrice(VISUELS_QUEUE, { attempts: 1, removeOnComplete: 1000, removeOnFail: 5000 });

export const visuelsQueue = (): Queue => file.get();

/**
 * Met une génération en file (identifiant de tâche = génération : jamais deux exécutions en parallèle). En test, l'appelant
 * l'exécute. Redis indisponible : lève `FileIndisponible` en deux secondes au plus.
 */
export async function planifierGeneration(generationId: string): Promise<void> {
  if (isTest) return;
  await file.ajouter(VISUELS_GENERER_JOB, { generationId }, { jobId: `visuel-${generationId}` });
}

export async function closeVisuelsQueue(): Promise<void> {
  await file.fermer();
}
