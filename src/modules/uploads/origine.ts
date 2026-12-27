/** Origine des images de catalogue : ce que le site montre et compte, et la correction par l'équipe (27/12/2026). */
import { eq, inArray, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Db } from '../../db/client.js';
import { photoOrigine } from '../../db/origine.js';
import { inspirations, labProfilePhotos, listingPhotos, productPhotos, proPhotos, supplyProductImages } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { revalidateListingIds } from '../listings/listings.revalidate.js';
import { requestSiteRevalidation, RUBRIC_WRITE_TAGS } from '../../shared/revalidate.js';

export const ORIGINES = photoOrigine.enumValues;
export type Origine = (typeof ORIGINES)[number];
/** Seules vraies photos : montrées et comptées sur le site. Une capture, un document ou un dessin ne l'est jamais comme photo. */
const VRAIES: Origine[] = ['photo', 'partenaire'];

export const estVraiePhoto = (origine: Origine): boolean => VRAIES.includes(origine);
export const vraiesPhotos = (colonne: AnyPgColumn): SQL => inArray(colonne, VRAIES);

/** Tables d'images de catalogue : contenu auquel l'image appartient (journal) et pages en cache à refaire sur le site. */
const TABLES = {
  listing: { table: listingPhotos, parent: listingPhotos.listingId, tags: [] },
  product: { table: productPhotos, parent: productPhotos.productId, tags: RUBRIC_WRITE_TAGS.equip },
  supply_product: { table: supplyProductImages, parent: supplyProductImages.productId, tags: RUBRIC_WRITE_TAGS.supply },
  pro_profile: { table: proPhotos, parent: proPhotos.profileId, tags: RUBRIC_WRITE_TAGS.designbuild },
  organization: { table: labProfilePhotos, parent: labProfilePhotos.organizationId, tags: RUBRIC_WRITE_TAGS.lab },
  inspiration: { table: inspirations, parent: inspirations.id, tags: RUBRIC_WRITE_TAGS.designbuild },
} as const;
export type TypeImage = keyof typeof TABLES;
export const TYPES_IMAGE = Object.keys(TABLES) as [TypeImage, ...TypeImage[]];

/** Droit de l'équipe sur chaque type : le même que pour ajouter ou retirer ces images (équipement : voir origine.routes.ts). */
export const DROIT_IMAGE = {
  listing: 'can_manage_content',
  supply_product: 'can_manage_catalog',
  pro_profile: 'can_manage_content',
  organization: 'can_supervise_lab',
  inspiration: 'can_edit_content',
} as const satisfies Record<Exclude<TypeImage, 'product'>, string>;

/** Correction de l'origine par l'équipe. Une fiche en ligne qui perd sa dernière vraie photo le reste, avec « Photo à venir ». */
export async function corrigerOrigine(db: Db, type: TypeImage, id: string, origine: Origine, actorId: string, ip?: string) {
  const { table, parent, tags } = TABLES[type] as { table: typeof listingPhotos; parent: typeof listingPhotos.listingId; tags: readonly string[] };
  const change = await db.transaction(async (tx) => {
    const [avant] = await tx.select({ origine: table.origine, parent }).from(table).where(eq(table.id, id)).for('update');
    if (!avant) throw AppError.notFound('Image introuvable.');
    if (avant.origine === origine) return null;
    await tx.update(table).set({ origine }).where(eq(table.id, id));
    await audit(tx, { actorId, action: 'image.origin_changed', targetType: type, targetId: avant.parent, meta: { imageId: id, before: avant.origine, after: origine }, ip });
    return avant.parent;
  });
  if (change && type === 'listing') await revalidateListingIds(db, [change]);
  else if (change) await requestSiteRevalidation([...tags]);
  return { id, origine };
}
