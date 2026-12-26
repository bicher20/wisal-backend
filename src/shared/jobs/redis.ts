import { Redis } from 'ioredis';
import { env } from '../../config/env.js';
import { logger } from '../utils/logger.js';

const vues = new Map<string, number>();
/**
 * Erreurs d'une connexion ou d'un consommateur Redis, dans le journal structuré : la même au plus une fois par minute. Sans écouteur, ioredis et
 * BullMQ écrivent la pile entière à chaque reconnexion (soixante-dix lignes par seconde, hors JSON, Redis arrêté).
 */
export function journaliserErreurs(source: { on(evenement: 'error', f: (err: Error) => void): unknown }, nom: string): void {
  source.on('error', (err) => {
    const cle = `${nom}:${(err as { code?: string }).code ?? err.message}`;
    if (Date.now() - (vues.get(cle) ?? 0) < 60_000) return;
    vues.set(cle, Date.now());
    logger.error({ err, connexion: nom }, 'Connexion Redis en erreur');
  });
}

/** Connexion Redis partagée (limites de tentatives, santé). BullMQ crée les siennes. */
export const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
journaliserErreurs(redis, 'partagée');

export const bullConnection = { url: env.REDIS_URL, maxRetriesPerRequest: null } as const;
