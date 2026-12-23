import { inArray } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { listings } from '../../db/schema.js';
import { listingTags, requestSiteRevalidation, revalidationEnabled } from '../../shared/revalidate.js';
import { logger } from '../../shared/utils/logger.js';

/** Avance maximale d'une demande faite dans une transaction sur sa validation. */
const APRES_VALIDATION_MS = 5000;

/**
 * Revalidation immédiate du site quand une annonce change de visibilité (publiée, retirée, expirée, archivée)
 * ou quand sa mise en avant « À la une » change (pause, arrêt, remboursement…) : recherche de la rubrique
 * (avec l'encart), fiche et plan du site. Sans SITE_REVALIDATE_URL / REVALIDATE_TOKEN, rien n'est fait.
 * Ne fait jamais échouer l'action de l'utilisateur.
 */
export async function revalidateListings(items: { rubric: string; slug: string }[]): Promise<void> {
  await requestSiteRevalidation(listingTags(items));
}

/**
 * Même chose depuis une transaction encore ouverte : Redis n'est pas attendu (la transaction garde ses verrous) et le site
 * n'est prévenu que cinq secondes plus tard, une fois la transaction validée.
 */
export async function revalidateListingIdsDansTransaction(tx: DbOrTx, ids: string[]): Promise<void> {
  if (!ids.length || !revalidationEnabled()) return;
  const rows = await tx.select({ rubric: listings.rubric, slug: listings.slug }).from(listings).where(inArray(listings.id, ids));
  void requestSiteRevalidation(listingTags(rows), APRES_VALIDATION_MS);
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
