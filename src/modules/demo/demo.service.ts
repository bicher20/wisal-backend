/**
 * Données d'exemple (démo client, décision de Marouane du 18/12/2026) : décompte et suppression en un clic.
 *
 * Une donnée d'exemple porte `is_example = true` (badge « Exemple » sur le site et dans l'admin) ou appartient
 * à un compte d'exemple (`users.is_example`, adresses @exemple.wisal.ma). La suppression retire, dans une seule
 * transaction, tout ce qui est marqué ou rattaché à ces comptes, puis les fichiers (photos, documents) et
 * demande la revalidation du site. Les vraies données ne sont jamais touchées : chaque requête filtre sur le marquage.
 */
import { releaseDocumentFiles } from '../documents/documents.service.js';
import { and, eq, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  academyCourses,
  accessRequests,
  adCampaigns,
  campusEvents,
  cmsPages,
  conversations,
  documents,
  inspirations,
  labOrders,
  labProfilePhotos,
  labProfiles,
  leads,
  listingPhotos,
  listingPromotions,
  mediaAssets,
  listings,
  organizations,
  productPhotos,
  products,
  proPhotos,
  proProfiles,
  projectForwards,
  projectQuotes,
  supplyCategories,
  taxonomyTerms,
  supplyFlashSales,
  supplyProductImages,
  supplyProducts,
  supplyPromoCodes,
  users,
} from '../../db/schema.js';
import { requestSiteRevalidation } from '../../shared/revalidate.js';
import { storage } from '../../shared/storage/storage.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { imageFileKeys } from '../uploads/images.js';

import { EXAMPLE_EMAIL_DOMAIN } from '../../shared/example-data.js';
export { EXAMPLE_EMAIL_DOMAIN };

const exampleUsers = sql`(select id from users where is_example)`;
const exampleOrgs = sql`(select id from organizations where is_example)`;

/** Annonces d'exemple : marquées, ou publiées par un compte ou une structure d'exemple. */
const listingCond = (): SQL => or(eq(listings.isExample, true), sql`${listings.ownerId} in ${exampleUsers}`, sql`${listings.organizationId} in ${exampleOrgs}`)!;
const productCond = (): SQL => or(eq(products.isExample, true), sql`${products.sellerId} in ${exampleUsers}`)!;
const courseCond = (): SQL => or(eq(academyCourses.isExample, true), sql`${academyCourses.organizationId} in ${exampleOrgs}`, sql`${academyCourses.createdById} in ${exampleUsers}`)!;
const leadCond = (): SQL => or(eq(leads.isExample, true), sql`${leads.requesterId} in ${exampleUsers}`)!;

async function n(q: PromiseLike<{ n: number }[]>): Promise<number> {
  const [r] = await q;
  return r?.n ?? 0;
}
const countSql = sql<number>`count(*)::int`;

/** Nombre de données d'exemple par rubrique (affiché dans l'admin avant la suppression). */
export async function exampleCounts(db: DbOrTx) {
  const byRubric = await db.select({ rubric: listings.rubric, n: countSql }).from(listings).where(listingCond()).groupBy(listings.rubric);
  const listingsByRubric = Object.fromEntries(byRubric.map((r) => [r.rubric, r.n]));
  return {
    users: await n(db.select({ n: countSql }).from(users).where(eq(users.isExample, true))),
    organizations: await n(db.select({ n: countSql }).from(organizations).where(eq(organizations.isExample, true))),
    listings: listingsByRubric as Record<string, number>,
    equipProducts: await n(db.select({ n: countSql }).from(products).where(productCond())),
    academyCourses: await n(db.select({ n: countSql }).from(academyCourses).where(courseCond())),
    campusEvents: await n(db.select({ n: countSql }).from(campusEvents).where(eq(campusEvents.isExample, true))),
    cmsPages: await n(db.select({ n: countSql }).from(cmsPages).where(eq(cmsPages.isExample, true))),
    labProfiles: await n(db.select({ n: countSql }).from(labProfiles).where(or(eq(labProfiles.isExample, true), sql`${labProfiles.organizationId} in ${exampleOrgs}`))),
    proProfiles: await n(db.select({ n: countSql }).from(proProfiles).where(or(eq(proProfiles.isExample, true), sql`${proProfiles.organizationId} in ${exampleOrgs}`))),
    inspirations: await n(db.select({ n: countSql }).from(inspirations).where(eq(inspirations.isExample, true))),
    supplyProducts: await n(db.select({ n: countSql }).from(supplyProducts).where(eq(supplyProducts.isExample, true))),
    supplyCategories: await n(db.select({ n: countSql }).from(supplyCategories).where(eq(supplyCategories.isExample, true))),
    supplyPromoCodes: await n(db.select({ n: countSql }).from(supplyPromoCodes).where(eq(supplyPromoCodes.isExample, true))),
    leads: await n(db.select({ n: countSql }).from(leads).where(leadCond())),
    promotions: await n(db.select({ n: countSql }).from(listingPromotions).where(or(eq(listingPromotions.isExample, true), sql`${listingPromotions.listingId} in (select id from listings where ${listingCond()})`))),
  };
}

export type ExampleCounts = Awaited<ReturnType<typeof exampleCounts>>;

export function totalOf(c: ExampleCounts): number {
  return Object.values(c).reduce<number>((s, v) => s + (typeof v === 'number' ? v : Object.values(v).reduce((a, b) => a + b, 0)), 0);
}

/** Table de chaque type de contenu de la corbeille commune (`content_trash.target_type`). */
const TRASH_TABLES: Record<string, string> = {
  listing: 'listings',
  academy_course: 'academy_courses',
  cms_page: 'cms_pages',
  campus_event: 'campus_events',
  pro_profile: 'pro_profiles',
  product: 'products',
  supply_product: 'supply_products',
};
/** Signalements : types de cible connus (les autres ne sont jamais touchés). */
const REPORT_TABLES: Record<string, string> = { listing: 'listings' };

/**
 * Supprime les lignes de corbeille et les signalements qui pointent vers un contenu qui n'existe plus.
 * Noms de tables tirés de constantes du code (jamais d'une saisie). Renvoie le nombre de lignes retirées.
 */
export async function purgeOrphanReferences(tx: DbOrTx): Promise<{ trash: number; reports: number }> {
  let trash = 0;
  let reports = 0;
  for (const [type, table] of Object.entries(TRASH_TABLES)) {
    const r = await tx.execute(sql`delete from content_trash t where t.target_type = ${type} and not exists (select 1 from ${sql.identifier(table)} x where x.id = t.target_id)`);
    trash += r.rowCount ?? 0;
  }
  for (const [type, table] of Object.entries(REPORT_TABLES)) {
    const r = await tx.execute(sql`delete from reports t where t.target_type = ${type} and not exists (select 1 from ${sql.identifier(table)} x where x.id = t.target_id)`);
    reports += r.rowCount ?? 0;
  }
  return { trash, reports };
}

/**
 * Supprime toutes les données d'exemple. Retourne le décompte d'avant suppression.
 * Ordre imposé par les clés étrangères sans cascade (voir le schéma) ; les tables filles en cascade suivent seules.
 */
export async function purgeExamples(db: Db, opts: { actorId?: string | null; ip?: string | undefined } = {}) {
  const before = await exampleCounts(db);
  const files: { visibility: 'public' | 'private'; key: string }[] = [];
  const docKeys: string[] = [];
  // Grande taille, vignette et variantes de largeur éventuelles (WebP, AVIF)
  const img = (keys: (string | null)[]) => keys.forEach((k) => k && files.push(...imageFileKeys(k).map((key) => ({ visibility: 'public' as const, key }))));
  const tags = new Set<string>(['sitemap', 'immo-listings', 'transfer-listings', 'career-jobs', 'equip-products', 'academy-courses', 'campus-events', 'lab-directory', 'designbuild-pros', 'designbuild-inspirations', 'supply-products', 'supply-meta', 'media-articles', 'media-categories', 'cms-guide', 'cms-article']);

  await db.transaction(async (tx) => {
    // Fichiers à retirer après validation
    const lst = await tx.select({ id: listings.id, rubric: listings.rubric, slug: listings.slug }).from(listings).where(listingCond());
    const lstIds = lst.map((l) => l.id);
    lst.forEach((l) => tags.add(`${l.rubric}-listing-${l.slug}`).add(`career-job-${l.slug}`));
    if (lstIds.length) img((await tx.select({ k: listingPhotos.storageKey }).from(listingPhotos).where(inArray(listingPhotos.listingId, lstIds))).map((r) => r.k));
    const prods = await tx.select({ id: products.id, slug: products.slug }).from(products).where(productCond());
    prods.forEach((p) => tags.add(`equip-product-${p.slug}`));
    if (prods.length) img((await tx.select({ k: productPhotos.storageKey }).from(productPhotos).where(inArray(productPhotos.productId, prods.map((p) => p.id)))).map((r) => r.k));
    img((await tx.select({ k: labProfilePhotos.storageKey }).from(labProfilePhotos).where(sql`${labProfilePhotos.organizationId} in ${exampleOrgs}`)).map((r) => r.k));
    img((await tx.select({ k: proPhotos.storageKey }).from(proPhotos).where(sql`${proPhotos.profileId} in (select id from pro_profiles where is_example or organization_id in ${exampleOrgs})`)).map((r) => r.k));
    img((await tx.select({ k: inspirations.storageKey }).from(inspirations).where(eq(inspirations.isExample, true))).map((r) => r.k));
    const sp = await tx.select({ id: supplyProducts.id, slug: supplyProducts.slug }).from(supplyProducts).where(eq(supplyProducts.isExample, true));
    sp.forEach((p) => tags.add(`supply-product-${p.slug}`));
    if (sp.length) img((await tx.select({ k: supplyProductImages.storageKey }).from(supplyProductImages).where(inArray(supplyProductImages.productId, sp.map((p) => p.id)))).map((r) => r.k));
    const pages = await tx.select({ type: cmsPages.type, slug: cmsPages.slug, cover: cmsPages.coverKey }).from(cmsPages).where(eq(cmsPages.isExample, true));
    pages.forEach((p) => tags.add(`cms-${p.type}-${p.slug}`).add(`media-article-${p.slug}`));
    img(pages.map((p) => p.cover));
    // Couvertures d'exemple : aussi retirées de la médiathèque
    const covers = pages.map((p) => p.cover).filter((k): k is string => !!k);
    if (covers.length) await tx.delete(mediaAssets).where(inArray(mediaAssets.key, covers));
    const docs = await tx.delete(documents).where(sql`${documents.uploadedById} in ${exampleUsers}`).returning({ k: documents.storageKey });
    docKeys.push(...docs.map((d) => d.k));

    // Leads (CRM) : d'abord ce qui les référence sans cascade
    const leadIds = (await tx.select({ id: leads.id }).from(leads).where(leadCond())).map((l) => l.id);
    if (leadIds.length) {
      await tx.delete(accessRequests).where(inArray(accessRequests.leadId, leadIds));
      await tx.delete(conversations).where(inArray(conversations.leadId, leadIds));
      await tx.delete(leads).where(inArray(leads.id, leadIds));
    }
    await tx.delete(labOrders).where(or(sql`${labOrders.dentistId} in ${exampleUsers}`, sql`${labOrders.labOrganizationId} in ${exampleOrgs}`));
    await tx.delete(projectQuotes).where(sql`${projectQuotes.createdById} in ${exampleUsers}`);
    await tx.delete(projectForwards).where(sql`${projectForwards.forwardedById} in ${exampleUsers}`);
    await tx.delete(listingPromotions).where(eq(listingPromotions.isExample, true));
    if (lstIds.length) await tx.delete(listings).where(inArray(listings.id, lstIds));
    if (prods.length) await tx.delete(products).where(inArray(products.id, prods.map((p) => p.id)));
    await tx.delete(academyCourses).where(courseCond());
    await tx.delete(campusEvents).where(eq(campusEvents.isExample, true));
    await tx.delete(cmsPages).where(eq(cmsPages.isExample, true));
    await tx.delete(inspirations).where(eq(inspirations.isExample, true));
    await tx.delete(proProfiles).where(eq(proProfiles.isExample, true));
    await tx.delete(labProfiles).where(eq(labProfiles.isExample, true));
    await tx.delete(supplyFlashSales).where(eq(supplyFlashSales.isExample, true));
    await tx.delete(supplyPromoCodes).where(eq(supplyPromoCodes.isExample, true));
    if (sp.length) await tx.delete(supplyProducts).where(inArray(supplyProducts.id, sp.map((p) => p.id)));
    // Catégories Fournitures d'exemple : termes de la taxonomie depuis #50 (sous-catégories d'abord)
    await tx.delete(taxonomyTerms).where(and(eq(taxonomyTerms.scheme, 'supply.category'), eq(taxonomyTerms.isExample, true), isNotNull(taxonomyTerms.parentId)));
    await tx.delete(taxonomyTerms).where(and(eq(taxonomyTerms.scheme, 'supply.category'), eq(taxonomyTerms.isExample, true)));
    await tx.delete(adCampaigns).where(sql`${adCampaigns.organizationId} in ${exampleOrgs}`);
    // Structures puis comptes (adhésions, profils, sessions, favoris… en cascade)
    await tx.delete(organizations).where(eq(organizations.isExample, true));
    await tx.delete(users).where(eq(users.isExample, true));
    // #60 : références orphelines laissées par la suppression (pas de clé étrangère possible : tables polymorphes).
    // Corbeille : une ligne vers un contenu effacé casserait la restauration ; signalements : file de modération.
    // Le journal d'audit (append-only) et les paiements (pièces comptables) ne sont jamais touchés.
    const orphans = await purgeOrphanReferences(tx);
    // Journal des e-mails : lignes vers des adresses d'exemple (jamais envoyées, admin-11)
    const mails = await tx.execute(sql`delete from email_deliveries d where exists (select 1 from unnest(d.recipients) r where lower(r) like ${`%@${EXAMPLE_EMAIL_DOMAIN}`})`);
    await audit(tx, { actorId: opts.actorId ?? null, action: 'demo.examples_purged', targetType: 'demo', meta: { counts: before, orphans, emailLines: mails.rowCount ?? 0 }, ip: opts.ip });
  });

  for (const f of files) await storage.delete(f.visibility, f.key).catch(() => undefined);
  // Documents : fichier effacé seulement s'il n'est plus partagé par un vrai document (dédoublonnage)
  await releaseDocumentFiles(db, docKeys);
  try {
    await requestSiteRevalidation([...tags].filter((t) => /^[a-z0-9][a-z0-9-]{0,119}$/.test(t)));
  } catch (err) {
    logger.warn({ err }, 'Revalidation après suppression des exemples non planifiée');
  }
  return { deleted: before, files: files.length };
}
