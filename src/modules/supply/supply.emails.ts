/**
 * Emails de suivi de commande Supply (reçue, confirmée, expédiée, livrée, annulée).
 * Chaque modèle est modifiable dans l'admin (CMS > modèles d'email, clé « supply_order_<étape> », variables
 * {{prenom}}, {{code}}, {{total}}, {{suivi}}, {{lien}}) ; à défaut, le texte ci-dessous.
 */
import { env } from '../../config/env.js';
import type { DbOrTx } from '../../db/client.js';
import type { supplyOrders } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { escape, layout } from '../../shared/email/templates.js';
import { renderEmailTemplate } from '../cms/cms.service.js';

type Order = typeof supplyOrders.$inferSelect;
export type OrderEmailKind = 'received' | 'confirmed' | 'shipped' | 'delivered' | 'cancelled';

const mad = (cents: number) => `${new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 2 }).format(cents / 100).replace(/\u202f|\u00a0/g, ' ')} MAD`;

const DEFAULTS: Record<OrderEmailKind, { subject: string; lines: (o: Order) => string[] }> = {
  received: {
    subject: 'Commande {{code}} reçue',
    lines: (o) => [
      `Nous avons bien reçu votre commande <strong>${escape(o.code)}</strong> d’un montant de <strong>${mad(o.totalCents)}</strong>.`,
      o.paymentMethod === 'cod' ? 'Paiement à la livraison : notre équipe vous appelle pour confirmer la commande avant l’expédition.' : 'Votre paiement par carte a été accepté.',
    ],
  },
  confirmed: { subject: 'Commande {{code}} confirmée', lines: (o) => [`Votre commande <strong>${escape(o.code)}</strong> est confirmée et en cours de préparation.`] },
  shipped: {
    subject: 'Commande {{code}} expédiée',
    lines: (o) => [`Votre commande <strong>${escape(o.code)}</strong> est en route vers ${escape(o.city)}.`, o.trackingNumber ? `Numéro de suivi : <strong>${escape(o.trackingNumber)}</strong>.` : ''],
  },
  delivered: { subject: 'Commande {{code}} livrée', lines: (o) => [`Votre commande <strong>${escape(o.code)}</strong> a été livrée. Merci pour votre confiance ; vous pouvez désormais donner votre avis sur les produits.`] },
  cancelled: { subject: 'Commande {{code}} annulée', lines: (o) => [`Votre commande <strong>${escape(o.code)}</strong> a été annulée.`, o.cancelReason ? `Motif : ${escape(o.cancelReason)}.` : ''] },
};

export async function sendOrderEmail(db: DbOrTx, order: Order, kind: OrderEmailKind) {
  const link = `${env.WEB_URL}/supply/commande/${order.code}`;
  const vars = { prenom: order.firstName, code: order.code, total: mad(order.totalCents), suivi: order.trackingNumber ?? '', lien: link };
  const custom = await renderEmailTemplate(db, `supply_order_${kind}`, vars);
  if (custom) {
    await sendMail({ to: order.email, subject: custom.subject, html: layout(custom.subject, custom.html), text: custom.text, tag: `supply_order_${kind}` });
    return;
  }
  const d = DEFAULTS[kind];
  const subject = d.subject.replace('{{code}}', order.code);
  const body = d
    .lines(order)
    .filter(Boolean)
    .map((l) => `<p>${l}</p>`)
    .join('');
  const html = layout(subject, `<p>Bonjour ${escape(order.firstName)},</p>${body}<p><a href="${link}" style="color:#054A87">Suivre ma commande</a> (munissez-vous de votre numéro de commande et de votre email).</p>`);
  const text = `Bonjour ${order.firstName},\n${body.replace(/<[^>]+>/g, '')}\nSuivre ma commande : ${link}`;
  await sendMail({ to: order.email, subject, html, text, tag: `supply_order_${kind}` });
}
