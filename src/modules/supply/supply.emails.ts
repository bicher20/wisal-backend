/**
 * Emails de suivi de commande Supply (reçue, confirmée, expédiée, livrée, annulée).
 * Textes modifiables dans Contenus → E-mails automatiques (clés « supply_order_<étape> », catalogue emails.catalog.ts).
 */
import { and, eq, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { DbOrTx } from '../../db/client.js';
import { users, type supplyOrders } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { renderMail } from '../emails/emails.templates.js';

type Order = typeof supplyOrders.$inferSelect;
export type OrderEmailKind = 'received' | 'confirmed' | 'shipped' | 'delivered' | 'cancelled';

const mad = (cents: number) => `${new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 2 }).format(cents / 100).replace(/\u202f|\u00a0/g, ' ')} MAD`;

export async function sendOrderEmail(db: DbOrTx, order: Order, kind: OrderEmailKind) {
  const vars = {
    prenom: order.firstName,
    code: order.code,
    total: mad(order.totalCents),
    suivi: order.trackingNumber ?? '',
    ville: order.city,
    motif: order.cancelReason ?? '',
    cod: order.paymentMethod === 'cod' ? '1' : '',
    lien: `${env.WEB_URL}/supply/commande/${order.code}`,
  };
  // Adresse saisie à la commande : rattachée au compte seulement si c'est la sienne
  const [u] = order.userId ? await db.select({ id: users.id }).from(users).where(and(eq(users.id, order.userId), sql`lower(${users.email}) = ${order.email.toLowerCase()}`)) : [];
  await sendMail({ to: order.email, ...(await renderMail(db, `supply_order_${kind}`, vars)), tag: `supply_order_${kind}`, userId: u?.id ?? null, ...(kind === 'received' ? { cle: `commande:recue:${order.id}` } : {}) });
}
