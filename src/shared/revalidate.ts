import { Queue } from 'bullmq';
import { env, isTest } from '../config/env.js';
import { bullConnection } from './jobs/redis.js';
import { logger } from './utils/logger.js';

/**
 * Revalidation immédiate du site après une publication : l'API appelle la route POST /api/revalidate du site
 * (secret partagé REVALIDATE_TOKEN) avec les étiquettes de cache concernées. Sans configuration, rien n'est fait :
 * le site se met alors à jour à l'expiration normale de son cache.
 */
export const SITE_QUEUE = 'site';

let queue: Queue | undefined;
const getQueue = () =>
  (queue ??= new Queue(SITE_QUEUE, {
    connection: bullConnection,
    defaultJobOptions: { attempts: 6, backoff: { type: 'exponential', delay: 5_000 }, removeOnComplete: 500, removeOnFail: 2000 },
  }));

export const revalidationEnabled = () => Boolean(env.SITE_REVALIDATE_URL && env.REVALIDATE_TOKEN);

/** Étiquettes de cache du site pour une page CMS (voir src/lib/** du site : cacheTag). */
export function cmsTags(p: { type: string; slug: string }): string[] {
  const tags = [`cms-${p.type}`, `cms-${p.type}-${p.slug}`];
  if (p.type === 'legal') tags.push('cms-legal', ...['fr', 'ar', 'en'].map((l) => `cms-legal-${l}-${p.slug}`));
  if (p.type === 'article' || p.type === 'guide') tags.push('media-articles', `media-article-${p.slug}`);
  if (p.type === 'city') tags.push('immo-listings');
  return [...new Set(tags)].filter((t) => /^[a-z0-9][a-z0-9-]{0,119}$/.test(t));
}

/** Demande la revalidation (file avec reprises) ; ne fait jamais échouer l'action de l'utilisateur. */
export async function requestSiteRevalidation(tags: string[]): Promise<void> {
  if (!revalidationEnabled() || !tags.length) return;
  if (isTest) return; // les tests appellent callSiteRevalidate directement
  try {
    await getQueue().add('revalidate', { tags });
  } catch (err) {
    logger.warn({ err, tags }, 'Revalidation du site non planifiée');
  }
}

/** Appel HTTP vers le site (exécuté par le worker) ; lève une erreur pour déclencher une reprise. */
export async function callSiteRevalidate(tags: string[], fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!revalidationEnabled()) return;
  const res = await fetchImpl(env.SITE_REVALIDATE_URL!, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.REVALIDATE_TOKEN}` },
    body: JSON.stringify({ tags }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Revalidation du site refusée (HTTP ${res.status})`);
}

export async function closeSiteQueue(): Promise<void> {
  await queue?.close();
}
