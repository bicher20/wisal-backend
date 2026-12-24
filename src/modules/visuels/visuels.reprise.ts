/**
 * Reprise des générations d'images interrompues (A11-5) : une génération acceptée finit toujours « proposee » ou « echec ».
 * Tâche `VISUELS_BALAYAGE_JOB`, toutes les 5 minutes, exécutée par le worker (file `leads`, comme les autres balayages).
 */
import { and, eq, inArray, lt } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { visuelGenerations } from '../../db/schema.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { leadsQueue } from '../leads/leads.jobs.js';
import { planifierGeneration, visuelsQueue } from './visuels.jobs.js';
import { COUT_SANS_ESSAI } from './visuels.service.js';

export const VISUELS_BALAYAGE_JOB = 'visuels-balayage';
/** Délai laissé à une mise en file ou à un passage d'état normal avant toute reprise. */
const DELAI_MS = 2 * 60_000;

export async function registerVisuelsJobs(): Promise<void> {
  await leadsQueue().upsertJobScheduler(VISUELS_BALAYAGE_JOB, { every: 5 * 60_000 }, { name: VISUELS_BALAYAGE_JOB });
}

/** Accès à la file, injectable en test. */
export type FileVisuels = {
  /** Vrai si une tâche attend ou s'exécute pour cette génération. */
  enFile(id: string): Promise<boolean>;
  /** Met la génération en file, en retirant d'abord une tâche terminée du même identifiant (BullMQ ignorerait l'ajout). */
  relancer(id: string): Promise<void>;
};

const FINIES = ['completed', 'failed', 'unknown'];
const fileBullmq: FileVisuels = {
  async enFile(id) {
    const job = await visuelsQueue().getJob(`visuel-${id}`);
    return Boolean(job) && !FINIES.includes(await job!.getState());
  },
  async relancer(id) {
    await (await visuelsQueue().getJob(`visuel-${id}`))?.remove();
    await planifierGeneration(id);
  },
};

/**
 * - « en_attente » sans tâche : remise en file ;
 * - « en_cours » sans tâche (worker arrêté pendant l'appel) : « echec ». Pas de relance automatique, et le coût réservé reste
 *   compté : l'appel interrompu a pu être facturé.
 */
export async function balayerGenerations(db: Db, file: FileVisuels = fileBullmq, now = new Date()): Promise<{ relancees: number; abandonnees: number }> {
  const rows = await db
    .select({ id: visuelGenerations.id, statut: visuelGenerations.statut })
    .from(visuelGenerations)
    .where(and(inArray(visuelGenerations.statut, ['en_attente', 'en_cours']), lt(visuelGenerations.updatedAt, new Date(now.getTime() - DELAI_MS))));
  let relancees = 0;
  let abandonnees = 0;
  for (const r of rows) {
    if (await file.enFile(r.id)) continue;
    if (r.statut === 'en_attente') {
      await file.relancer(r.id);
      relancees++;
      continue;
    }
    const motif = 'Génération interrompue (arrêt du serveur). Relancez une nouvelle demande.';
    const [g] = await db.update(visuelGenerations).set({ statut: 'echec', motif, coutEstime: COUT_SANS_ESSAI }).where(and(eq(visuelGenerations.id, r.id), eq(visuelGenerations.statut, 'en_cours'))).returning({ fournisseur: visuelGenerations.fournisseur });
    if (!g) continue;
    await audit(db, { actorId: null, action: 'visuels.echec', targetType: 'visuel', targetId: r.id, meta: { fournisseur: g.fournisseur, motif } });
    abandonnees++;
  }
  if (relancees || abandonnees) logger.warn({ relancees, abandonnees }, 'Studio visuel : générations interrompues reprises');
  return { relancees, abandonnees };
}
