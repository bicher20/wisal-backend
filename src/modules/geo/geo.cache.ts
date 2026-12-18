import { createHash } from 'node:crypto';
import { env, isTest } from '../../config/env.js';
import { redis } from '../../shared/jobs/redis.js';
import { logger } from '../../shared/utils/logger.js';
import type { GeocodingResult } from './geo.types.js';

/**
 * Cache Redis des réponses du géocodeur. Autorisé pour Photon (données OpenStreetMap, ODbL :
 * réutilisation et stockage permis avec attribution). Une panne de Redis ne bloque jamais la recherche.
 * Si un fournisseur aux conditions plus strictes est ajouté, désactiver le cache pour lui.
 */
const memory = new Map<string, { value: GeocodingResult[]; expires: number }>();

function key(parts: unknown[]): string {
  return `geo:v1:${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)}`;
}

export async function cached(parts: unknown[], load: () => Promise<GeocodingResult[]>): Promise<{ value: GeocodingResult[]; hit: boolean }> {
  const k = key(parts);
  const ttl = env.GEOCODER_CACHE_TTL_S;
  if (ttl <= 0) return { value: await load(), hit: false };
  if (isTest) {
    const m = memory.get(k);
    if (m && m.expires > Date.now()) return { value: m.value, hit: true };
    const value = await load();
    memory.set(k, { value, expires: Date.now() + ttl * 1000 });
    return { value, hit: false };
  }
  try {
    const raw = await redis.get(k);
    if (raw) return { value: JSON.parse(raw) as GeocodingResult[], hit: true };
  } catch (err) {
    logger.warn({ err }, 'cache géocodage indisponible (lecture)');
  }
  const value = await load();
  // On ne garde pas les réponses vides longtemps : la base Photon peut être mise à jour
  redis.set(k, JSON.stringify(value), 'EX', value.length ? ttl : Math.min(ttl, 3600)).catch((err: unknown) => logger.warn({ err }, 'cache géocodage indisponible (écriture)'));
  return { value, hit: false };
}

export function clearMemoryCache() {
  memory.clear();
}
