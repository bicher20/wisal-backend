/**
 * Suppression définitive par l'annonceur depuis son espace (décision du 19/12/2026, benchmark Leboncoin, Avito,
 * Indeed, Doctolib) et retour en ligne d'une annonce retirée.
 *
 * Règle : une annonce, une revente de matériel ou une formation se supprime définitivement si rien n'y est lié
 * (ni candidature, ni demande de dossier, ni commande, ni paiement). Sinon, seul le retrait (archivage) est
 * possible : l'historique des personnes et des paiements concernés doit rester consultable.
 * Droit : relation OpenFGA `can_delete` (propriétaire uniquement ; ni l'agence, ni l'équipe Wisal).
 * Effets : fichiers effacés du stockage, droits retirés (outbox), revalidation immédiate du site, entrée d'audit.
 */
import { releaseDocumentFiles, supprimerDocuments } from '../documents/documents.service.js';
import { and, count, eq, inArray, ne, sql } from 'drizzle-orm';
import { listLabels } from '../content/content.service.js';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  academyCourses,
  academyRegistrations,
  accessRequests,
  documents,
  jobApplications,
  listingPhotos,
  listingPromotions,
  listings,
  payments,
  productPhotos,
  products,
  promotionOrders,
  type Listing,
  type Product,
} from '../../db/schema.js';
import { requestSiteRevalidation, RUBRIC_WRITE_TAGS } from '../../shared/revalidate.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { fmt } from '../../shared/utils/message.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { trashOf } from '../admin-content/admin-content.trash.js';
import { imageFileKeys } from '../uploads/images.js';
import { cancelPendingPayments } from '../payments/payments.service.js';
import { check, enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { closeAllAccess } from '../transfer/transfer.access.js';
import { assertStillThere } from './listings.hold.js';
import { revalidateListings } from './listings.revalidate.js';

/** Ce qui empêche la suppression définitive (l'annonce peut toujours être retirée). */
export type DeletionBlocker = 'applications' | 'access_requests' | 'orders' | 'payments' | 'registrations';
export type Deletability = { deletable: boolean; blockers: DeletionBlocker[] };

/** Message affiché quand la suppression est refusée : dit pourquoi et ce qui reste possible. */
// @dictionnaire espace.annonces.liens
const BLOCKER_TEXT: Record<DeletionBlocker, string> = {
  applications: 'des candidatures',
  access_requests: 'des demandes d’accès au dossier',
  orders: 'des commandes',
  payments: 'des paiements',
  registrations: 'des inscriptions',
};
function joinBlockers(blockers: DeletionBlocker[]): string {
  const labels = listLabels('espace.annonces.liens', BLOCKER_TEXT);
  const list = blockers.map((b) => labels[b]);
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} et ${list.at(-1)}` : (list[0] ?? '');
}

const listingRef = (id: string) => `listing:${id}`;
export const productRef = (id: string) => `product:${id}`;
export const courseRef = (id: string) => `course:${id}`;

const toMap = (rows: { id: string; n: number }[]) => new Map(rows.map((r) => [r.id, Number(r.n)]));

/** Liens qui bloquent la suppression, pour plusieurs annonces à la fois (listes de l'espace). */
export async function listingDeletability(db: DbOrTx, ids: string[]): Promise<Map<string, Deletability>> {
  const out = new Map<string, Deletability>();
  if (!ids.length) return out;
  // L'une après l'autre : appelé dans la transaction de suppression (une requête à la fois par connexion)
  const apps = await db.select({ id: jobApplications.listingId, n: count() }).from(jobApplications).where(inArray(jobApplications.listingId, ids)).groupBy(jobApplications.listingId);
  const access = await db.select({ id: accessRequests.listingId, n: count() }).from(accessRequests).where(inArray(accessRequests.listingId, ids)).groupBy(accessRequests.listingId);
  // Seule une commande réellement payée bloque (#56) : une commande en attente, abandonnée ou échouée est annulée à la
  // suppression (ses paiements en attente aussi : un rappel tardif de la banque ne sera pas capturé).
  const orders = await db
    .select({ id: promotionOrders.listingId, n: count() })
    .from(promotionOrders)
    .where(and(inArray(promotionOrders.listingId, ids), eq(promotionOrders.status, 'paid')))
    .groupBy(promotionOrders.listingId);
  // Mise en avant payante (sponsorisée) ou paiement lié à une commande de mise en avant
  const paid = await db
    .select({ id: listingPromotions.listingId, n: count() })
    .from(listingPromotions)
    .where(and(inArray(listingPromotions.listingId, ids), eq(listingPromotions.kind, 'sponsored')))
    .groupBy(listingPromotions.listingId);
  const paidOrders = await db
    .select({ id: promotionOrders.listingId, n: count() })
    .from(payments)
    .innerJoin(promotionOrders, sql`${payments.payableId} = ${promotionOrders.id}::text`)
    .where(and(eq(payments.payableType, 'promotion'), inArray(promotionOrders.listingId, ids), inArray(payments.status, ['paid', 'refunded'])))
    .groupBy(promotionOrders.listingId);
  const [a, r, o, p, po] = [toMap(apps), toMap(access), toMap(orders), toMap(paid), toMap(paidOrders)];
  for (const id of ids) {
    const blockers: DeletionBlocker[] = [];
    if (a.get(id)) blockers.push('applications');
    if (r.get(id)) blockers.push('access_requests');
    if (o.get(id)) blockers.push('orders');
    if (p.get(id) || po.get(id)) blockers.push('payments');
    out.set(id, { deletable: blockers.length === 0, blockers });
  }
  return out;
}

/** Une revente de matériel n'a ni commande ni paiement sur Wisal (contact par devis) : toujours supprimable. */
export function productDeletability(): Deletability {
  return { deletable: true, blockers: [] };
}

export async function courseDeletability(db: DbOrTx, ids: string[]): Promise<Map<string, Deletability>> {
  const out = new Map<string, Deletability>();
  if (!ids.length) return out;
  const regs = toMap(
    await db.select({ id: academyRegistrations.courseId, n: count() }).from(academyRegistrations).where(inArray(academyRegistrations.courseId, ids)).groupBy(academyRegistrations.courseId),
  );
  const paid = toMap(
    await db
      .select({ id: academyRegistrations.courseId, n: count() })
      .from(payments)
      .innerJoin(academyRegistrations, sql`${payments.payableId} = ${academyRegistrations.id}::text`)
      .where(and(eq(payments.payableType, 'academy_registration'), inArray(academyRegistrations.courseId, ids)))
      .groupBy(academyRegistrations.courseId),
  );
  for (const id of ids) {
    const blockers: DeletionBlocker[] = [];
    if (regs.get(id)) blockers.push('registrations');
    if (paid.get(id)) blockers.push('payments');
    out.set(id, { deletable: blockers.length === 0, blockers });
  }
  return out;
}

/**
 * Annule les commandes de mise en avant non payées d'une annonce (en attente, ou déjà closes) et leurs paiements encore
 * en attente. Renvoie le nombre de commandes en attente annulées. Les commandes payées ne sont jamais touchées.
 */
async function cancelUnpaidPromotionOrders(tx: DbOrTx, listingId: string): Promise<number> {
  const unpaid = await tx
    .select({ id: promotionOrders.id, status: promotionOrders.status })
    .from(promotionOrders)
    .where(and(eq(promotionOrders.listingId, listingId), ne(promotionOrders.status, 'paid')));
  // rien-en-dur: motif interne d'annulation d'un paiement (journal des paiements de l'équipe)
  for (const o of unpaid) await cancelPendingPayments(tx, 'promotion', o.id, 'annonce supprimée par l’annonceur');
  const pending = unpaid.filter((o) => o.status === 'pending').map((o) => o.id);
  if (pending.length) await tx.update(promotionOrders).set({ status: 'cancelled' }).where(and(inArray(promotionOrders.id, pending), eq(promotionOrders.status, 'pending')));
  return pending.length;
}

async function removeFiles(keys: { bucket: 'public' | 'private'; key: string }[]) {
  for (const f of keys) {
    try {
      await storage.delete(f.bucket, f.key);
    } catch (err) {
      // Le fichier orphelin n'est plus référencé : on journalise sans faire échouer la suppression
      logger.warn({ err, key: f.key }, 'Fichier non effacé après suppression');
    }
  }
}

const notOwner = () => AppError.forbidden('Seul le propriétaire peut supprimer définitivement.');

async function assertCanDelete(userId: string, object: string) {
  if (!(await check(userId, 'can_delete', object))) throw notOwner();
}

/** Commande de mise en avant passée entre l'annulation des paiements et le verrou de l'annonce : tout est annulé et repris. */
class LateOrder extends Error {}
const DELETE_ATTEMPTS = 5;

/** Supprime définitivement une annonce (Immo, Cession, Emploi) de son propriétaire. */
export async function deleteListing(db: Db, listingId: string, actorId: string, ip?: string): Promise<void> {
  await assertCanDelete(actorId, listingRef(listingId));
  for (let attempt = 1; ; attempt++) {
    try {
      return await deleteListingOnce(db, listingId, actorId, ip);
    } catch (err) {
      if (!(err instanceof LateOrder)) throw err;
      if (attempt >= DELETE_ATTEMPTS) throw AppError.conflict('PAYMENT_IN_PROGRESS', 'Un paiement est en cours sur cette annonce : réessayez dans quelques minutes.');
    }
  }
}

async function deleteListingOnce(db: Db, listingId: string, actorId: string, ip?: string): Promise<void> {
  const { removed, files, docKeys } = await db.transaction(async (tx) => {
    // #56 : paiements en attente des commandes de mise en avant non payées annulés AVANT le verrou de l'annonce, dans
    // le même ordre de verrouillage que le rappel de la banque (paiement → commande → annonce) : pas d'interblocage ;
    // un rappel arrivé avant a déjà payé la commande (elle bloque alors la suppression ci-dessous, et tout est annulé).
    const cancelled = await cancelUnpaidPromotionOrders(tx, listingId);
    // Verrou de la ligne : une candidature ou une demande créée en même temps attend la fin de la transaction
    // (clé étrangère), puis échoue ; aucune n'est effacée en cascade à l'insu de son auteur.
    const [l] = await tx.select().from(listings).where(eq(listings.id, listingId)).for('update');
    if (!l) throw AppError.notFound('Annonce introuvable.');
    assertStillThere(l);
    // Relu en base : l'annonce a pu passer au responsable de la structure sans que la file l'ait encore dit à OpenFGA
    if (l.ownerId !== actorId) throw notOwner();
    // Commande passée entre-temps (l'achat verrouille aussi l'annonce : plus aucune ne peut arriver maintenant). Ses paiements ne
    // sont pas touchés ici, l'annonce étant déjà verrouillée : on relâche tout et on recommence dans le bon ordre.
    const [late] = await tx.select({ id: promotionOrders.id }).from(promotionOrders).where(and(eq(promotionOrders.listingId, l.id), eq(promotionOrders.status, 'pending'))).limit(1);
    if (late) throw new LateOrder();
    const d = (await listingDeletability(tx, [l.id])).get(l.id)!;
    if (!d.deletable) throw new AppError(
        409,
        'LISTING_LINKED',
        fmt('Cette annonce a reçu {liens} : elle ne peut pas être supprimée, pour garder l’historique des personnes concernées. Vous pouvez la retirer : elle disparaît du site.', { liens: joinBlockers(d.blockers) }),
        { blockers: d.blockers },
      );
    const photos = await tx.select({ key: listingPhotos.storageKey }).from(listingPhotos).where(eq(listingPhotos.listingId, l.id));
    const docs = await supprimerDocuments(tx, and(eq(documents.contextType, 'data_room'), eq(documents.contextId, l.id)), actorId);
    await tx.delete(listings).where(eq(listings.id, l.id));
    await enqueueTuples(tx, {
      deletes: [
        { user: PLATFORM, relation: 'platform', object: listingRef(l.id) },
        { user: userRef(l.ownerId), relation: 'owner', object: listingRef(l.id) },
        ...(l.organizationId ? [{ user: orgRef(l.organizationId), relation: 'organization', object: listingRef(l.id) }] : []),
        ...(l.rubric === 'transfer' ? [{ user: listingRef(l.id), relation: 'deal', object: `data_room:${l.id}` }] : []),
      ],
    });
    await audit(tx, { actorId, action: 'listing.deleted', targetType: 'listing', targetId: l.id, meta: { rubric: l.rubric, title: l.title, status: l.status, photos: photos.length, documents: docs.length, cancelledOrders: cancelled }, ip });
    return {
      removed: l,
      files: [
        // Grande taille, vignette et variantes de largeur (WebP, AVIF)
        ...photos.flatMap((p) => imageFileKeys(p.key).map((key) => ({ bucket: 'public' as const, key }))),
      ],
      docKeys: docs.map((x) => x.storageKey),
    };
  });
  await removeFiles(files);
  // Documents de la data room : fichier effacé seulement s'il n'est plus partagé (dédoublonnage)
  await releaseDocumentFiles(db, docKeys);
  // Fiche, recherche et plan du site : même une annonce non publiée a pu être en cache (aperçu, ancienne version)
  await revalidateListings([removed]);
}

/** Supprime définitivement une revente de matériel de son vendeur. */
export async function deleteProduct(db: Db, productId: string, actorId: string, ip?: string): Promise<void> {
  await assertCanDelete(actorId, productRef(productId));
  const files = await db.transaction(async (tx) => {
    const [p] = await tx.select().from(products).where(eq(products.id, productId)).for('update');
    if (!p) throw AppError.notFound('Produit introuvable.');
    if (p.sellerType !== 'practitioner') throw AppError.forbidden('Seules les reventes de praticiens se suppriment depuis l’espace.');
    const photos = await tx.select({ key: productPhotos.storageKey }).from(productPhotos).where(eq(productPhotos.productId, p.id));
    await tx.delete(products).where(eq(products.id, p.id));
    await enqueueTuples(tx, { deletes: [{ user: userRef(p.sellerId!), relation: 'owner', object: productRef(p.id) }] });
    await audit(tx, { actorId, action: 'equip.resale_deleted', targetType: 'product', targetId: p.id, meta: { name: p.name, status: p.status, photos: photos.length }, ip });
    return photos.flatMap((x) => [`${x.key}-lg.webp`, `${x.key}-sm.webp`].map((key) => ({ bucket: 'public' as const, key })));
  });
  await removeFiles(files);
  await requestSiteRevalidation([...RUBRIC_WRITE_TAGS.equip]);
}

/** Supprime définitivement une formation d'un organisme (sessions comprises) si personne n'y est inscrit. */
export async function deleteCourse(db: Db, courseId: string, actorId: string, ip?: string): Promise<void> {
  await assertCanDelete(actorId, courseRef(courseId));
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(academyCourses).where(eq(academyCourses.id, courseId)).for('update');
    if (!c) throw AppError.notFound('Formation introuvable.');
    const d = (await courseDeletability(tx, [c.id])).get(c.id)!;
    if (!d.deletable) throw new AppError(
        409,
        'COURSE_LINKED',
        fmt('Cette formation a reçu {liens} : elle ne peut pas être supprimée, pour garder l’historique des personnes concernées. Vous pouvez l’archiver : elle disparaît du site.', { liens: joinBlockers(d.blockers) }),
        { blockers: d.blockers },
      );
    await tx.delete(academyCourses).where(eq(academyCourses.id, c.id));
    if (c.organizationId) await enqueueTuples(tx, { deletes: [{ user: orgRef(c.organizationId), relation: 'organization', object: courseRef(c.id) }] });
    await audit(tx, { actorId, action: 'academy.course_deleted', targetType: 'academy_course', targetId: c.id, meta: { title: c.title, status: c.status }, ip });
  });
  await requestSiteRevalidation([...RUBRIC_WRITE_TAGS.academy]);
}

// ------------------------------------------------------------------ Remise en ligne après retrait

/**
 * « Republier » une annonce retirée (archivée) : elle repart en vérification (ou en ligne directement pour un
 * annonceur de confiance), comme une nouvelle soumission ; une annonce expirée se prolonge (renew).
 */
export async function republishListing(db: Db, listing: Listing, actorId: string): Promise<Listing> {
  if (listing.status !== 'archived') throw AppError.conflict('INVALID_STATUS', 'Seule une annonce retirée peut être republiée.');
  const u = await db.transaction(async (tx) => {
    const [now] = await tx.select().from(listings).where(eq(listings.id, listing.id)).for('update');
    assertStillThere(now);
    // Mise à la corbeille par l'équipe : seule l'équipe la restaure (sinon la purge effacerait l'annonce republiée)
    if (await trashOf(tx, 'listing', listing.id)) throw AppError.conflict('IN_TRASH', 'Cette annonce a été retirée par l’équipe Wisal : contactez-nous pour la remettre en ligne.');
    const [row] = await tx.update(listings).set({ status: 'draft' }).where(and(eq(listings.id, listing.id), eq(listings.status, 'archived'))).returning();
    // Annonce retirée avant la fermeture automatique : ses anciens accès ne reviennent pas avec elle
    if (row) await closeAllAccess(tx, row, actorId);
    return row;
  });
  if (!u) throw AppError.conflict('INVALID_STATUS', 'Seule une annonce retirée peut être republiée.');
  await audit(db, { actorId, action: 'listing.republished', targetType: 'listing', targetId: listing.id });
  return u;
}

/** Retrait d'une revente (elle disparaît du site ; republiable). */
export async function archiveProduct(db: Db, p: Product, actorId: string): Promise<Product> {
  if (p.status === 'archived') return p;
  const [u] = await db.update(products).set({ status: 'archived' }).where(eq(products.id, p.id)).returning();
  await audit(db, { actorId, action: 'equip.resale_archived', targetType: 'product', targetId: p.id });
  return u!;
}

/** Republier une revente retirée : elle repasse par la vérification de l'équipe Wisal. */
export async function republishProduct(db: Db, p: Product, actorId: string): Promise<Product> {
  if (p.status !== 'archived') throw AppError.conflict('INVALID_STATUS', 'Seule une revente retirée peut être republiée.');
  const [u] = await db.update(products).set({ status: 'draft', verifiedByWisal: false }).where(eq(products.id, p.id)).returning();
  await audit(db, { actorId, action: 'equip.resale_republished', targetType: 'product', targetId: p.id });
  return u!;
}
