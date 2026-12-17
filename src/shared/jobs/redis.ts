import { Redis } from 'ioredis';
import { env } from '../../config/env.js';

/** Connexion Redis partagée (limites de tentatives, santé). BullMQ crée les siennes. */
export const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });

export const bullConnection = { url: env.REDIS_URL, maxRetriesPerRequest: null } as const;
