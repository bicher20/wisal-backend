import type { RequestHandler } from 'express';
import { env, isTest } from '../config/env.js';
import { FileProductrice } from './jobs/producteur.js';
import { logger } from './utils/logger.js';

/**
 * Revalidation immédiate du site après une publication : l'API appelle la route POST /api/revalidate du site
 * (secret partagé REVALIDATE_TOKEN) avec les étiquettes de cache concernées. Sans configuration, rien n'est fait :
 * le site se met alors à jour à l'expiration normale de son cache.
 */
export const SITE_QUEUE = 'site';

const file = new FileProductrice(SITE_QUEUE, { attempts: 6, backoff: { type: 'exponential', delay: 5_000 }, removeOnComplete: 500, removeOnFail: 2000 });
export const siteQueue = () => file.get();

/** Étiquettes non mises en file (Redis indisponible) : gardées en mémoire et redemandées toutes les 30 secondes. */
const enAttente = new Set<string>();
const REPRISE_MS = 30_000;
let reprise: NodeJS.Timeout | undefined;

/**
 * Chaque ordre est répété une fois, cinq secondes après. Next.js date une page en cache de la fin de sa fabrication : si un visiteur la
 * demande juste avant l'ordre, elle est gardée avec l'ancien contenu, l'ordre semble déjà pris en compte, et rien ne change avant une minute
 * (un contenu retiré reste donc en ligne). Le second ordre trouve cette page terminée et la fait refaire.
 */
export const CONFIRMATION_MS = 5_000;
export const delaisDesOrdres = (delaiMs: number): number[] => [delaiMs, delaiMs + CONFIRMATION_MS];

/** La route du site accepte 50 étiquettes au plus par appel. En échec, les étiquettes restantes sont gardées pour la reprise. */
async function mettreEnFile(tags: string[], delaiMs = 0): Promise<void> {
  for (let i = 0; i < tags.length; i += 50) {
    try {
      for (const delay of delaisDesOrdres(delaiMs)) await file.ajouter('revalidate', { tags: tags.slice(i, i + 50) }, delay ? { delay } : {});
    } catch (err) {
      for (const t of tags.slice(i)) enAttente.add(t);
      logger.warn({ err, tags: tags.slice(i) }, 'Revalidation du site non planifiée : nouvel essai prévu');
      reprise ??= setTimeout(() => {
        reprise = undefined;
        const reste = [...enAttente];
        enAttente.clear();
        void mettreEnFile(reste);
      }, REPRISE_MS).unref();
      return;
    }
  }
}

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

/**
 * Demande la revalidation (file avec reprises) ; ne fait jamais échouer l'action de l'utilisateur.
 * `delaiMs` : à fournir quand la demande part avant la validation de la transaction, pour que le site relise le nouvel état.
 */
export async function requestSiteRevalidation(tags: string[], delaiMs = 0): Promise<void> {
  if (!revalidationEnabled() || !tags.length) return;
  if (isTest) {
    // les tests appellent callSiteRevalidate directement ; ils lisent ici les demandes planifiées
    revalidationRequests.push(tags);
    return;
  }
  await mettreEnFile(tags, delaiMs);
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
  // Sans cette ligne, rien ne dit si une page restée ancienne n'a pas reçu l'ordre ou l'a perdu
  logger.info({ tags }, 'Cache du site vidé');
}

export async function closeSiteQueue(): Promise<void> {
  clearTimeout(reprise);
  if (enAttente.size) logger.warn({ tags: [...enAttente] }, 'Arrêt : revalidations non demandées, le site se met à jour à l’expiration de son cache');
  await file.fermer();
}
