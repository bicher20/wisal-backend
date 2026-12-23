import { and, desc, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { cmsPages, cmsPageVersions } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';

type Page = typeof cmsPages.$inferSelect;

/**
 * Nouvelle adresse d'une page publiée qui portait `slug` auparavant (A04-9), ou null. Les anciennes adresses sont lues dans
 * l'historique : la dernière version publiée sous chaque ancienne adresse n'est jamais effacée (voir saveVersion).
 */
export async function nouvelleAdresse(db: DbOrTx, type: Page['type'], slug: string, locale: Page['locale'] = 'fr'): Promise<string | null> {
  const [r] = await db
    .select({ slug: cmsPages.slug })
    .from(cmsPageVersions)
    .innerJoin(cmsPages, eq(cmsPages.id, cmsPageVersions.pageId))
    .where(and(eq(cmsPages.type, type), eq(cmsPages.locale, locale), eq(cmsPages.status, 'published'), eq(cmsPageVersions.kind, 'published'), sql`${cmsPageVersions.snapshot}->>'slug' = ${slug}`))
    .orderBy(desc(cmsPageVersions.createdAt))
    .limit(1);
  return r && r.slug !== slug ? r.slug : null;
}

/**
 * Page déplacée : toujours un 404 (un site qui ne connaît pas `redirectTo` garde sa page « introuvable »), avec la nouvelle
 * adresse dans `details.redirectTo` pour que le site réponde une redirection 301.
 */
export const pageDeplacee = (redirectTo: string) => new AppError(404, 'PAGE_MOVED', 'Cette page a changé d’adresse.', { redirectTo });
