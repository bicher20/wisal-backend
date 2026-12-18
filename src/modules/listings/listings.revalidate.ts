import { inArray } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { listings } from '../../db/schema.js';
import { listingTags, requestSiteRevalidation, revalidationEnabled } from '../../shared/revalidate.js';
import { logger } from '../../shared/utils/logger.js';

/**
 * Revalidation immédiate du site quand une annonce change de visibilité (publiée, retirée, expirée, archivée)
 * ou quand sa mise en avant « À la une » change (pause, arrêt, remboursement…) : recherche de la rubrique
 * (avec l'encart), fiche et plan du site. Sans SITE_REVALIDATE_URL / REVALIDATE_TOKEN, rien n'est fait.
 * Ne fait jamais échouer l'action de l'utilisateur.
 */
export async function revalidateListings(items: { rubric: string; slug: string }[]): Promise<void> {
  await requestSiteRevalidation(listingTags(items));
}

export async function revalidateListingIds(db: DbOrTx, ids: (string | null | undefined)[]): Promise<void> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length || !revalidationEnabled()) return;
  try {
    const rows = await db.select({ rubric: listings.rubric, slug: listings.slug }).from(listings).where(inArray(listings.id, unique));
    await revalidateListings(rows);
  } catch (err) {
    logger.warn({ err }, 'Revalidation des annonces non planifiée');
  }
}
