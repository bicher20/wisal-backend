/**
 * Corbeille des catalogues et des événements (agent ADMIN-CRUD-2, 18/12/2026) : produits Équipement (catalogue Wisal
 * et reventes de praticiens), produits Fournitures et événements Campus. Une suppression par l'équipe retire le
 * contenu du site (statut « archivé ») et le place 30 jours dans la corbeille commune, restaurable à l'identique ;
 * la suppression définitive (super admin ou purge automatique) efface ensuite fichiers et dépendances.
 *
 * Aussi : revente de matériel créée par l'équipe au nom d'un praticien (même parcours que sur le site).
 */
import { and, count, eq } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { campusEvents, contentTrash, productPhotos, products, supplyOrderItems, supplyProductImages, supplyProducts, users } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { vraiesPhotos } from '../uploads/origine.js';
import { AppError } from '../../shared/utils/AppError.js';
import { createProduct } from '../equip/equip.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { requestSiteRevalidation, RUBRIC_WRITE_TAGS } from '../../shared/revalidate.js';
import { auditChange } from './admin-content.audit.js';
import { compteSupprime, putInTrash, trashDays, trashOf } from './admin-content.trash.js';

type TrashRow = typeof contentTrash.$inferSelect;
/** Revalidation du site après une écriture (même étiquettes que les routes des rubriques). */
const reval = (k: keyof typeof RUBRIC_WRITE_TAGS) => requestSiteRevalidation([...RUBRIC_WRITE_TAGS[k]]);
/** Exécute l'écriture puis revalide la rubrique. */
async function then<T>(k: keyof typeof RUBRIC_WRITE_TAGS, p: Promise<T>): Promise<T> {
  const r = await p;
  await reval(k);
  return r;
}

async function deleteImageFiles(keys: string[]) {
  for (const k of keys) {
    await storage.delete('public', `${k}-lg.webp`).catch(() => undefined);
    await storage.delete('public', `${k}-sm.webp`).catch(() => undefined);
  }
}

async function leaveTrash(tx: DbOrTx, targetType: string, id: string) {
  const t = await trashOf(tx, targetType, id);
  if (!t) throw AppError.conflict('NOT_IN_TRASH', 'Ce contenu n’est pas dans la corbeille.');
  await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
  return t;
}

// ======================================================================= Équipement (products)

async function equipOr404(db: DbOrTx, id: string) {
  const [p] = await db.select().from(products).where(eq(products.id, id));
  if (!p) throw AppError.notFound('Produit introuvable.');
  return p;
}

export async function trashEquipProduct(db: Db, id: string, reason: string | undefined, actorId: string, ip?: string) {
  const before = await equipOr404(db, id);
  return then('equip', db.transaction(async (tx) => {
    await putInTrash(tx, { targetType: 'product', targetId: id, rubric: 'equip', title: before.name, previousStatus: before.status, reason, snapshot: before, actorId });
    const [u] = await tx.update(products).set({ status: 'archived' }).where(eq(products.id, id)).returning();
    await auditChange(tx, { actorId, action: 'equip.product_trashed', targetType: 'product', targetId: id, before: { status: before.status }, after: { status: 'archived' }, ip, extra: { reason: reason ?? null, purgeInDays: await trashDays(tx) } });
    return u!;
  }));
}

export async function restoreEquipProduct(db: Db, id: string, actorId: string, ip?: string) {
  const before = await equipOr404(db, id);
  return then('equip', db.transaction(async (tx) => {
    const t = await leaveTrash(tx, 'product', id);
    // Vendeur parti entre-temps : la revente sort de la corbeille mais ne revient pas en ligne, personne n'y répondrait
    const status = before.sellerId && (await compteSupprime(tx, before.sellerId)) ? 'archived' : (t.previousStatus as typeof before.status);
    const [u] = await tx.update(products).set({ status }).where(eq(products.id, id)).returning();
    await auditChange(tx, { actorId, action: 'equip.product_restored', targetType: 'product', targetId: id, before: { status: before.status }, after: { status: u!.status }, ip });
    return u!;
  }));
}

async function purgeEquipProduct(db: Db, t: TrashRow, actorId: string | null, ip?: string) {
  const photos = await db.select({ k: productPhotos.storageKey }).from(productPhotos).where(eq(productPhotos.productId, t.targetId));
  await db.transaction(async (tx) => {
    await tx.delete(products).where(eq(products.id, t.targetId)); // photos en cascade
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    await auditChange(tx, { actorId, action: 'equip.product_purged', targetType: 'product', targetId: t.targetId, ip, extra: { title: t.title, automatic: actorId === null, photos: photos.length } });
  });
  await deleteImageFiles(photos.map((p) => p.k));
  await reval('equip');
}

/**
 * Revente de matériel au nom d'un praticien (il en devient vendeur, la retrouve dans « Mes reventes »).
 * Même règle que sur le site : réservée aux praticiens ; brouillon, puis photos (2 au moins) et vérification par Wisal.
 */
export async function createResaleForPractitioner(db: Db, input: { ownerId: string; yearOfPurchase?: number | undefined; specs?: Record<string, string> | undefined } & Record<string, unknown>, actorId: string, ip?: string) {
  const [owner] = await db.select().from(users).where(eq(users.id, input.ownerId));
  if (!owner || owner.kind !== 'customer') throw AppError.badRequest('OWNER_NOT_FOUND', 'Compte introuvable : choisissez le praticien vendeur.');
  if (owner.status === 'disabled') throw AppError.badRequest('OWNER_DISABLED', 'Ce compte est désactivé.');
  if (owner.accountType !== 'practitioner') throw AppError.badRequest('OWNER_TYPE', 'La revente de matériel est réservée aux praticiens.');
  const { ownerId: _o, yearOfPurchase, ...rest } = input;
  const p = await createProduct(
    db,
    { ...(rest as { name: string; categoryId: string }), specs: { ...(rest.specs ?? {}), ...(yearOfPurchase ? { 'Année d’achat': String(yearOfPurchase) } : {}) }, priceMode: 'shown', sellerType: 'practitioner', sellerId: owner.id, status: 'draft' },
    actorId,
  );
  await auditChange(db, { actorId, action: 'equip.resale_created_by_staff', targetType: 'product', targetId: p.id, after: p as unknown as Record<string, unknown>, ip, extra: { onBehalfOf: owner.id } });
  await notify(db, { userId: owner.id, type: 'equip.resale_created_by_staff', title: (await notifText(db, 'revente_preparee')).title, body: p.name, link: '/espace' });
  return p;
}

/** Envoi en vérification d'une revente préparée par l'équipe (2 photos au moins, comme sur le site). */
export async function submitResaleByStaff(db: Db, id: string, actorId: string, ip?: string) {
  const p = await equipOr404(db, id);
  if (p.sellerType !== 'practitioner') throw AppError.badRequest('NOT_RESALE', 'Ce produit n’est pas une revente de praticien.');
  if (await trashOf(db, 'product', id)) throw AppError.conflict('IN_TRASH', 'Restaurez d’abord ce produit depuis la corbeille.');
  if (!['draft', 'rejected'].includes(p.status)) throw AppError.conflict('INVALID_STATUS', 'Ce produit ne peut pas être envoyé en vérification.');
  const [{ n }] = (await db.select({ n: count() }).from(productPhotos).where(and(eq(productPhotos.productId, id), vraiesPhotos(productPhotos.origine)))) as [{ n: number }];
  if (n < 2) throw AppError.badRequest('PHOTO_REQUIRED', 'Ajoutez au moins 2 photos pour la vérification par l’équipe Wisal.');
  const [u] = await db.update(products).set({ status: 'pending_review' }).where(eq(products.id, id)).returning();
  await auditChange(db, { actorId, action: 'equip.resale_submitted_by_staff', targetType: 'product', targetId: id, before: { status: p.status }, after: { status: 'pending_review' }, ip });
  return u!;
}

// ======================================================================= Fournitures (supply_products)

async function supplyOr404(db: DbOrTx, id: string) {
  const [p] = await db.select().from(supplyProducts).where(eq(supplyProducts.id, id));
  if (!p) throw AppError.notFound('Produit introuvable.');
  return p;
}

export async function trashSupplyProduct(db: Db, id: string, reason: string | undefined, actorId: string, ip?: string) {
  const before = await supplyOr404(db, id);
  const [{ n }] = (await db.select({ n: count() }).from(supplyOrderItems).where(eq(supplyOrderItems.productId, id))) as [{ n: number }];
  return then('supply', db.transaction(async (tx) => {
    await putInTrash(tx, { targetType: 'supply_product', targetId: id, rubric: 'supply', title: before.name, previousStatus: before.status, reason, snapshot: before, actorId });
    const [u] = await tx.update(supplyProducts).set({ status: 'archived' }).where(eq(supplyProducts.id, id)).returning();
    await auditChange(tx, { actorId, action: 'supply.product_trashed', targetType: 'supply_product', targetId: id, before: { status: before.status }, after: { status: 'archived' }, ip, extra: { reason: reason ?? null, purgeInDays: await trashDays(tx), orders: Number(n) } });
    return { ...u!, orders: Number(n) };
  }));
}

export async function restoreSupplyProduct(db: Db, id: string, actorId: string, ip?: string) {
  const before = await supplyOr404(db, id);
  return then('supply', db.transaction(async (tx) => {
    const t = await leaveTrash(tx, 'supply_product', id);
    const [u] = await tx.update(supplyProducts).set({ status: t.previousStatus as typeof before.status }).where(eq(supplyProducts.id, id)).returning();
    await auditChange(tx, { actorId, action: 'supply.product_restored', targetType: 'supply_product', targetId: id, before: { status: before.status }, after: { status: u!.status }, ip });
    return u!;
  }));
}

async function purgeSupplyProduct(db: Db, t: TrashRow, actorId: string | null, ip?: string) {
  const [{ n }] = (await db.select({ n: count() }).from(supplyOrderItems).where(eq(supplyOrderItems.productId, t.targetId))) as [{ n: number }];
  if (Number(n) > 0) throw AppError.conflict('HAS_ORDERS', 'Produit présent dans des commandes : il reste archivé pour l’historique des commandes et la comptabilité.');
  const images = await db.select({ k: supplyProductImages.storageKey }).from(supplyProductImages).where(eq(supplyProductImages.productId, t.targetId));
  await db.transaction(async (tx) => {
    await tx.delete(supplyProducts).where(eq(supplyProducts.id, t.targetId)); // variantes, images, paliers, avis, envies en cascade
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    await auditChange(tx, { actorId, action: 'supply.product_purged', targetType: 'supply_product', targetId: t.targetId, ip, extra: { title: t.title, automatic: actorId === null, images: images.length } });
  });
  await deleteImageFiles(images.map((i) => i.k));
  await reval('supply');
}

// ======================================================================= Campus (campus_events)

async function eventOr404(db: DbOrTx, id: string) {
  const [e] = await db.select().from(campusEvents).where(eq(campusEvents.id, id));
  if (!e) throw AppError.notFound('Événement introuvable.');
  return e;
}

export async function trashCampusEvent(db: Db, id: string, reason: string | undefined, actorId: string, ip?: string) {
  const before = await eventOr404(db, id);
  return then('campus', db.transaction(async (tx) => {
    await putInTrash(tx, { targetType: 'campus_event', targetId: id, rubric: 'campus', title: before.title, previousStatus: before.status, reason, snapshot: before, actorId });
    const [u] = await tx.update(campusEvents).set({ status: 'archived' }).where(eq(campusEvents.id, id)).returning();
    await auditChange(tx, { actorId, action: 'campus.event_trashed', targetType: 'campus_event', targetId: id, before: { status: before.status }, after: { status: 'archived' }, ip, extra: { reason: reason ?? null, purgeInDays: await trashDays(tx) } });
    return u!;
  }));
}

export async function restoreCampusEvent(db: Db, id: string, actorId: string, ip?: string) {
  const before = await eventOr404(db, id);
  return then('campus', db.transaction(async (tx) => {
    const t = await leaveTrash(tx, 'campus_event', id);
    const [u] = await tx.update(campusEvents).set({ status: t.previousStatus as typeof before.status }).where(eq(campusEvents.id, id)).returning();
    await auditChange(tx, { actorId, action: 'campus.event_restored', targetType: 'campus_event', targetId: id, before: { status: before.status }, after: { status: u!.status }, ip });
    return u!;
  }));
}

async function purgeCampusEvent(db: Db, t: TrashRow, actorId: string | null, ip?: string) {
  await db.transaction(async (tx) => {
    await tx.delete(campusEvents).where(and(eq(campusEvents.id, t.targetId)));
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    await auditChange(tx, { actorId, action: 'campus.event_purged', targetType: 'campus_event', targetId: t.targetId, ip, extra: { title: t.title, automatic: actorId === null } });
  });
  await reval('campus');
}

export const catalogTrashHandlers = {
  product: { restore: restoreEquipProduct, purge: purgeEquipProduct },
  supply_product: { restore: restoreSupplyProduct, purge: purgeSupplyProduct },
  campus_event: { restore: restoreCampusEvent, purge: purgeCampusEvent },
};
