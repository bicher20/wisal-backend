/**
 * « À la une » acheté en ligne par l'annonceur (objet payable « promotion »), via le module de paiement commun (CMI).
 * - Formules réglées par l'équipe (`promotions.offers` : durée, prix TTC en MAD, priorité) ; le prix n'est jamais lu du navigateur.
 * - Le paiement validé crée une mise en avant « Sponsorisée » qui démarre tout de suite, ou à la fin de celle déjà achetée
 *   (les achats successifs s'enchaînent sans se chevaucher).
 * - L'annonce doit rester en ligne pendant toute la durée achetée (sinon : prolonger l'annonce d'abord).
 */
import { revalidateListingIds, revalidateListingIdsDansTransaction } from '../listings/listings.revalidate.js';
import { textOf } from '../content/content.service.js';
import { and, desc, eq, gt, inArray, max, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, listingPromotions, listings, promotionOrders, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { assertCanEdit, getListingOr404, ownerSpacePath } from '../listings/listings.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { createPayment, hasLivePayment, isCardPaymentAvailable, registerPayable } from '../payments/payments.service.js';
import { notifyRefundDue } from '../payments/payments.refunds.js';
import { getSetting } from '../settings/settings.service.js';
import { envoyerInscrits } from '../../shared/email/mailer.js';
import { fmt } from '../../shared/utils/message.js';

const DAY = 86_400_000;

/** Formules vendues en ligne (prix > 0) et disponibilité du paiement par carte. */
export async function onlineOffers(db: DbOrTx) {
  const offers = (await getSetting(db, 'promotions.offers')).filter((o) => o.priceMad > 0);
  return { cardPayment: isCardPaymentAvailable() && offers.length > 0, offers: offers.map((o) => ({ key: o.key, label: o.label, days: o.days, priceMad: o.priceMad })) };
}

/** Début de la prochaine période achetée : maintenant, ou fin de la mise en avant sponsorisée en cours la plus tardive. */
async function nextStart(tx: DbOrTx, listingId: string): Promise<Date> {
  const [row] = await tx
    .select({ end: max(listingPromotions.endsAt) })
    .from(listingPromotions)
    .where(and(eq(listingPromotions.listingId, listingId), eq(listingPromotions.kind, 'sponsored'), inArray(listingPromotions.status, ['active', 'paused'])));
  const now = new Date();
  return row?.end && row.end > now ? row.end : now;
}

export async function buyPromotion(db: Db, userId: string, listingId: string, offerKey: string) {
  const listing = await getListingOr404(db, listingId);
  await assertCanEdit(listing, userId);
  const offer = (await getSetting(db, 'promotions.offers')).find((o) => o.key === offerKey);
  if (!offer) throw AppError.badRequest('INVALID_OFFER', 'Formule inconnue.');
  if (!offer.priceMad) throw AppError.badRequest('OFFER_NOT_FOR_SALE', 'Cette formule n’est pas vendue en ligne : contactez l’équipe Wisal.');
  if (!isCardPaymentAvailable()) throw new AppError(503, 'CARD_PAYMENT_UNAVAILABLE', 'Le paiement par carte n’est pas disponible pour le moment.');
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw AppError.unauthorized();
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(listings).where(eq(listings.id, listingId)).for('update');
    if (!l || l.status !== 'published' || !l.expiresAt || l.expiresAt <= new Date()) {
      throw AppError.conflict('NOT_ELIGIBLE', 'Seule une annonce en ligne peut être mise à la une.');
    }
    const end = new Date((await nextStart(tx, listingId)).getTime() + offer.days * DAY);
    if (end > l.expiresAt) {
      throw AppError.conflict('LISTING_EXPIRES_SOON', fmt('Votre annonce expire avant la fin de la mise en avant ({jours} jours) : prolongez-la d’abord.', { jours: offer.days }));
    }
    const [o] = await tx
      .insert(promotionOrders)
      .values({ listingId, userId, offerKey: offer.key, label: offer.label, days: offer.days, priority: offer.priority, priceCents: offer.priceMad * 100 })
      .returning();
    const p = await createPayment(tx, { payableType: 'promotion', payableId: o!.id, userId, payerEmail: u.email, amountCents: o!.priceCents, name: `${u.firstName} ${u.lastName}`, phone: u.phone ?? undefined, city: l.city ?? undefined });
    return { reference: p.payment.reference, form: p.form };
  });
}

/** Mises en avant achetées par l'utilisateur (espace annonceur) : commande, statut du paiement, période. */
export async function myPromotionOrders(db: Db, userId: string) {
  const rows = await db
    .select({ o: promotionOrders, title: listings.title, slug: listings.slug, rubric: listings.rubric, startsAt: listingPromotions.startsAt, endsAt: listingPromotions.endsAt, promoStatus: listingPromotions.status })
    .from(promotionOrders)
    .innerJoin(listings, eq(listings.id, promotionOrders.listingId))
    .leftJoin(listingPromotions, eq(listingPromotions.id, promotionOrders.promotionId))
    .where(eq(promotionOrders.userId, userId))
    .orderBy(desc(promotionOrders.createdAt))
    .limit(100);
  const now = new Date();
  return rows.map((r) => ({
    id: r.o.id,
    listingId: r.o.listingId,
    listing: { title: r.title, slug: r.slug, rubric: r.rubric },
    label: r.o.label,
    days: r.o.days,
    priceCents: r.o.priceCents,
    status: r.o.status,
    createdAt: r.o.createdAt,
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    live: r.promoStatus === 'active' && !!r.startsAt && r.startsAt <= now && !!r.endsAt && r.endsAt > now,
  }));
}

/**
 * Annonce qui peut encore être mise en avant : en ligne ou en vérification (modifiée pendant le paiement), et non échue.
 * Verrou partagé : un retrait en cours est attendu, un retrait suivant attend la fin du paiement.
 */
async function canBeFeatured(tx: DbOrTx, listingId: string): Promise<boolean> {
  const [l] = await tx.select({ status: listings.status, expiresAt: listings.expiresAt }).from(listings).where(eq(listings.id, listingId)).for('share');
  return !!l && (l.status === 'published' || l.status === 'pending_review') && (!l.expiresAt || l.expiresAt > new Date());
}

/** Retraits décidés par l'équipe, et changements d'état qui les remplacent (journal d'audit). */
const RETRAITS_EQUIPE = ['listing.rejected', 'listing.request_changes_by_staff', 'listing.unpublish_by_staff', 'listing.archive_by_staff', 'listing.trashed'];
const AUTRES_ETATS = ['listing.approved', 'listing.publish_by_staff', 'listing.restored', 'listing.archived', 'listing.republished'];

/**
 * « À la une » payée, puis annonce refusée ou retirée par l'équipe avant la fin de la période : remboursement à examiner,
 * signalé une fois par décision (refusée, remise en ligne, puis refusée de nouveau : deux fois). Le retrait par l'annonceur
 * est son choix : rien à examiner. Jamais de remboursement automatique : l'annonce peut encore être remise en ligne.
 */
async function signalerRefusees(db: Db, now: Date): Promise<number> {
  const dernier = db
    .select({ action: auditLogs.action, at: auditLogs.createdAt })
    .from(auditLogs)
    .where(and(eq(auditLogs.targetType, 'listing'), sql`${auditLogs.targetId} = ${listings.id}::text`, inArray(auditLogs.action, [...RETRAITS_EQUIPE, ...AUTRES_ETATS])))
    .orderBy(desc(auditLogs.createdAt))
    .limit(1)
    .as('dernier');
  const rows = await db
    .select({ id: promotionOrders.id, label: promotionOrders.label, title: listings.title, reason: listings.rejectionReason, action: dernier.action, at: dernier.at })
    .from(promotionOrders)
    .innerJoin(listings, eq(listings.id, promotionOrders.listingId))
    .innerJoin(listingPromotions, eq(listingPromotions.id, promotionOrders.promotionId))
    .leftJoinLateral(dernier, sql`true`)
    .where(
      and(
        eq(promotionOrders.status, 'paid'),
        gt(listingPromotions.endsAt, now),
        or(eq(listings.status, 'rejected'), and(inArray(listings.status, ['draft', 'archived']), inArray(dernier.action, RETRAITS_EQUIPE))),
      ),
    );
  for (const r of rows) {
    const decision = r.action && RETRAITS_EQUIPE.includes(r.action) ? r.at : null;
    await envoyerInscrits(await db.transaction((tx) => notifyRefundDue(tx, 'promotion', [r.id], `${r.title} (${r.label})`, { kind: 'refused', reason: r.reason, since: decision })));
  }
  return rows.length;
}

registerPayable('promotion', {
  sweep: signalerRefusees,
  async canCapture(tx, orderId) {
    const [o] = await tx.select({ status: promotionOrders.status, listingId: promotionOrders.listingId }).from(promotionOrders).where(eq(promotionOrders.id, orderId)).for('update');
    if (o?.status !== 'pending') return false;
    if (await canBeFeatured(tx, o.listingId)) return true;
    // Annonce retirée, refusée, échue ou supprimée entre-temps : rien n'est débité et la commande est close
    await tx.update(promotionOrders).set({ status: 'cancelled' }).where(eq(promotionOrders.id, orderId));
    return false;
  },
  async onPaid(tx, orderId, payment) {
    const [o] = await tx.select().from(promotionOrders).where(eq(promotionOrders.id, orderId)).for('update');
    // canCapture vient de le vérifier sous les mêmes verrous ; une erreur ici annule tout et la banque ne capture pas
    if (!o || o.status !== 'pending' || !(await canBeFeatured(tx, o.listingId))) throw new Error(`Mise en avant ${orderId} non payable au moment de la capture`);
    const startsAt = await nextStart(tx, o.listingId);
    const [promo] = await tx
      .insert(listingPromotions)
      .values({ listingId: o.listingId, kind: 'sponsored', priority: o.priority, startsAt, endsAt: new Date(startsAt.getTime() + o.days * DAY), note: textOf('api.une.note_achat', { formule: o.label, reference: payment.reference }), createdById: o.userId })
      .returning();
    await tx.update(promotionOrders).set({ status: 'paid', promotionId: promo!.id }).where(eq(promotionOrders.id, orderId));
    await audit(tx, { actorId: o.userId, action: 'promotion.purchased', targetType: 'listing_promotion', targetId: promo!.id, meta: { listingId: o.listingId, offer: o.offerKey, days: o.days, amountCents: o.priceCents, payment: payment.reference } });
    const [l] = await tx.select({ id: listings.id, rubric: listings.rubric }).from(listings).where(eq(listings.id, o.listingId));
    // Lien vers la liste de l'espace qui contient l'annonce (Emploi : offres du recruteur, Cession : mes cessions)
    await notify(tx, { userId: o.userId, type: 'promotion.purchased', ...(await notifText(tx, 'mise_en_avant_payee', { formule: o.label })), link: l ? ownerSpacePath(l) : '/espace/annonces' });
  },
  // Après la validation : le site relit l'annonce déjà mise en avant, et Redis arrêté ne bloque pas la réponse à la banque
  async afterPaid(db, orderId) {
    const [o] = await db.select({ listingId: promotionOrders.listingId }).from(promotionOrders).where(eq(promotionOrders.id, orderId));
    await revalidateListingIds(db, [o?.listingId]);
  },
  async onFailed(tx, orderId, payment) {
    // Abandon ou refus : la commande est close s'il ne reste aucun autre paiement en cours
    if (await hasLivePayment(tx, 'promotion', orderId, payment.id)) return;
    await tx.update(promotionOrders).set({ status: 'cancelled' }).where(and(eq(promotionOrders.id, orderId), eq(promotionOrders.status, 'pending')));
  },
  async onRefunded(tx, orderId) {
    const [o] = await tx.select().from(promotionOrders).where(eq(promotionOrders.id, orderId)).for('update');
    if (!o) return;
    await tx.update(promotionOrders).set({ status: 'cancelled' }).where(eq(promotionOrders.id, orderId));
    if (o.promotionId) {
      await tx.update(listingPromotions).set({ status: 'ended', endedReason: 'rembourse' }).where(eq(listingPromotions.id, o.promotionId));
      // Remboursée : retirée de l'encart « À la une » du site sans attendre l'expiration du cache
      await revalidateListingIdsDansTransaction(tx, [o.listingId]);
    }
  },
  async describe(db, orderId) {
    const [o] = await db.select({ label: promotionOrders.label, days: promotionOrders.days, status: promotionOrders.status, title: listings.title }).from(promotionOrders).innerJoin(listings, eq(listings.id, promotionOrders.listingId)).where(eq(promotionOrders.id, orderId));
    return o ? { promotion: { label: o.label, days: o.days, status: o.status, listingTitle: o.title } } : {};
  },
});
