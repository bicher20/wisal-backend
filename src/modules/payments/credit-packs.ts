/** Objet payable « pack de crédits » : achat en ligne d'un pack défini dans les paramètres (credits.packs). */
import { eq, sql } from 'drizzle-orm';
import { textOf } from '../content/content.service.js';
import type { Db } from '../../db/client.js';
import { creditPackOrders, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { addCredits, getBalance } from '../credits/credits.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { getSetting } from '../settings/settings.service.js';
import { createPayment, registerPayable } from './payments.service.js';

registerPayable('credit_pack', {
  async onPaid(tx, orderId, payment) {
    const [o] = await tx.select().from(creditPackOrders).where(eq(creditPackOrders.id, orderId)).for('update');
    if (!o || o.status === 'paid') return;
    await tx.update(creditPackOrders).set({ status: 'paid' }).where(eq(creditPackOrders.id, orderId));
    // Référence = paiement : un rappel rejoué ne crédite jamais deux fois
    await addCredits(tx, { userId: o.userId, amount: o.credits, reason: 'purchase', referenceId: `payment:${payment.id}`, note: textOf('api.credits.note_pack', { pack: o.label }), channel: 'cmi' });
    await notify(tx, { userId: o.userId, type: 'credits.updated', ...(await notifText(tx, 'credits_pack', { credits: o.credits, pack: o.label })), link: '/espace/credits' });
  },
  async onFailed(tx, orderId) {
    await tx.update(creditPackOrders).set({ status: 'cancelled' }).where(eq(creditPackOrders.id, orderId));
  },
  /**
   * Crédits non utilisés repris (CGV, article 8), une seule fois et jamais au-delà du solde : les crédits déjà dépensés
   * restent acquis et sont signalés à l'équipe. Le remboursement, déjà fait à la banque, n'est jamais bloqué.
   */
  async onRefunded(tx, orderId, payment) {
    const [o] = await tx.select().from(creditPackOrders).where(eq(creditPackOrders.id, orderId)).for('update');
    if (!o || o.status !== 'paid') return;
    await tx.execute(sql`select id from users where id = ${o.userId} for update`); // même verrou qu'une dépense
    const taken = Math.max(0, Math.min(o.credits, await getBalance(tx, o.userId)));
    if (taken) {
      await addCredits(tx, { userId: o.userId, amount: -taken, reason: 'admin_adjustment', referenceId: `refund:${payment.id}`, note: textOf('api.credits.note_pack_rembourse', { pack: o.label }), channel: 'cmi', createdById: payment.refundedById ?? undefined });
      await notify(tx, { userId: o.userId, type: 'credits.updated', ...(await notifText(tx, 'credits_ajustes', { nombre: -taken })), link: '/espace/credits' });
    }
    await tx.update(creditPackOrders).set({ status: 'refunded' }).where(eq(creditPackOrders.id, orderId));
    return { details: { creditsTaken: taken, creditsMissing: o.credits - taken } };
  },
  async describe(db, orderId) {
    const [o] = await db.select().from(creditPackOrders).where(eq(creditPackOrders.id, orderId));
    return o ? { creditPack: { label: o.label, credits: o.credits, status: o.status } } : {};
  },
});

export async function buyCreditPack(db: Db, userId: string, packKey: string) {
  const packs = await getSetting(db, 'credits.packs');
  const pack = packs.find((p) => p.key === packKey);
  if (!pack) throw AppError.badRequest('INVALID_PACK', 'Pack inconnu.');
  if (!pack.priceMad) throw AppError.badRequest('PACK_NOT_FOR_SALE', 'Ce pack n’est pas vendu en ligne : faites une demande à l’équipe Wisal.');
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw AppError.unauthorized();
  return db.transaction(async (tx) => {
    const [o] = await tx.insert(creditPackOrders).values({ userId, packKey: pack.key, label: pack.label, credits: pack.credits, priceCents: pack.priceMad * 100 }).returning();
    const p = await createPayment(tx, { payableType: 'credit_pack', payableId: o!.id, userId, payerEmail: u.email, amountCents: o!.priceCents, name: `${u.firstName} ${u.lastName}`, phone: u.phone ?? undefined });
    return { reference: p.payment.reference, form: p.form };
  });
}
