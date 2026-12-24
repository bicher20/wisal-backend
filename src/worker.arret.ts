import { logger } from './shared/utils/logger.js';

/**
 * Arrêt borné (A09-12) : Docker laisse 35 s (`stop_grace_period`), la sortie est forcée avant. Une tâche coupée est
 * reprise par la file au démarrage suivant (verrou expiré), un message d'outbox non validé reste en attente.
 */
export const ARRET_MAX_MS = 25_000;

export async function arreterDans(etapes: (() => Promise<unknown>)[], opts: { maxMs?: number; enCours?: () => string[]; sortir?: (code: number) => void } = {}): Promise<void> {
  const sortir = opts.sortir ?? ((code) => process.exit(code));
  let sorti = false;
  const finir = (code: number) => {
    if (sorti) return;
    sorti = true;
    sortir(code);
  };
  const minuterie = setTimeout(() => {
    logger.warn({ taches: opts.enCours?.() ?? [] }, 'Arrêt forcé : les tâches en cours seront reprises');
    finir(1);
  }, opts.maxMs ?? ARRET_MAX_MS);
  for (const etape of etapes) await etape().catch((err: unknown) => logger.error({ err }, 'Arrêt du worker'));
  clearTimeout(minuterie);
  finir(0);
}
