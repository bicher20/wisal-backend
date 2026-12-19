/** Objet payable « pack de crédits » : achat en ligne d'un pack défini dans les paramètres (credits.packs). */
import { eq } from 'drizzle-orm';
import { textOf } from '../content/content.service.js';
import type { Db } from '../../db/client.js';
import { creditPackOrders, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { addCredits } from '../credits/credits.service.js';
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
