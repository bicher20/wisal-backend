import { Queue } from 'bullmq';
import type { RequestHandler } from 'express';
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

/** Demandes de revalidation enregistrées en test (aucune file Redis). */
export const revalidationRequests: string[][] = [];

export const revalidationEnabled = () => Boolean(env.SITE_REVALIDATE_URL && env.REVALIDATE_TOKEN);

/** Étiquettes de cache du site pour une page CMS (voir src/lib/** du site : cacheTag). */
export function cmsTags(p: { type: string; slug: string }): string[] {
  const tags = [`cms-${p.type}`, `cms-${p.type}-${p.slug}`];
  if (p.type === 'legal') tags.push('cms-legal', ...['fr', 'ar', 'en'].map((l) => `cms-legal-${l}-${p.slug}`));
  if (p.type === 'article' || p.type === 'guide') tags.push('media-articles', `media-article-${p.slug}`);
  if (p.type === 'city') tags.push('immo-listings');
  return [...new Set(tags)].filter((t) => /^[a-z0-9][a-z0-9-]{0,119}$/.test(t));
}

/**
 * Étiquettes de cache du site pour une annonce (recherche de la rubrique avec l'encart « À la une », fiche, plan du site).
 * Rubriques sans pages d'annonces sur le site : aucune étiquette.
 */
const LISTING_TAGS: Record<string, (slug: string) => string[]> = {
  immo: (slug) => ['immo-listings', `immo-listing-${slug}`],
  transfer: (slug) => ['transfer-listings', `transfer-listing-${slug}`],
  career: (slug) => ['career-jobs', `career-job-${slug}`],
};
export function listingTags(items: { rubric: string; slug: string }[]): string[] {
  const tags = items.flatMap((l) => LISTING_TAGS[l.rubric]?.(l.slug) ?? []);
  if (tags.length) tags.push('sitemap');
  return [...new Set(tags)].filter((t) => /^[a-z0-9][a-z0-9-]{0,119}$/.test(t));
}

/**
 * Rubriques sans revalidation fine (Formation, Campus, Laboratoires, Aménagement, Équipement, Fournitures) :
 * toute écriture réussie sur leurs routes revalide la liste de la rubrique (les fiches portent aussi cette étiquette
 * côté site) et le plan du site. Sans cela, un contenu dépublié restait visible jusqu'à l'expiration du cache.
 */
export const RUBRIC_WRITE_TAGS = {
  academy: ['academy-courses', 'sitemap'],
  campus: ['campus-events', 'sitemap'],
  lab: ['lab-directory', 'sitemap'],
  designbuild: ['designbuild-pros', 'designbuild-inspirations', 'sitemap'],
  equip: ['equip-products', 'sitemap'],
  supply: ['supply-products', 'supply-meta', 'sitemap'],
} as const;

/** Middleware : après une requête d'écriture réussie (POST, PUT, PATCH, DELETE < 400), revalide les étiquettes. */
export function revalidateOnWrite(tags: readonly string[]): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    res.on('finish', () => {
      if (res.statusCode < 400) void requestSiteRevalidation([...tags]);
    });
    next();
  };
}

/** Demande la revalidation (file avec reprises) ; ne fait jamais échouer l'action de l'utilisateur. */
export async function requestSiteRevalidation(tags: string[]): Promise<void> {
  if (!revalidationEnabled() || !tags.length) return;
  if (isTest) {
    // les tests appellent callSiteRevalidate directement ; ils lisent ici les demandes planifiées
    revalidationRequests.push(tags);
    return;
  }
  try {
    // la route du site accepte 50 étiquettes au plus par appel
    for (let i = 0; i < tags.length; i += 50) await getQueue().add('revalidate', { tags: tags.slice(i, i + 50) });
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
