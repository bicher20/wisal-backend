/** Remboursements à faire : signalés à l'équipe au moment où un objet payé par carte est annulé (jamais automatiques). */
import type { DbOrTx } from '../../db/client.js';
import { staffNotifications } from '../../db/schema.js';
import { teamText } from '../notifications/notifications.service.js';
import { paidPaymentsFor, type PayableType } from './payments.service.js';

const mad = (cents: number) => `${new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 2 }).format(cents / 100).replace(/\u202f|\u00a0/g, ' ')} MAD`;

/**
 * Inscrit au centre de notifications de l'équipe chaque paiement encaissé (et non remboursé) des objets donnés.
 * À appeler dans la transaction qui annule : l'alerte ne peut pas se perdre. Pas d'e-mail pour l'instant : il faut un
 * modèle dans le catalogue des e-mails et une catégorie « paiements » (énumération en base) ; voir docs/00-decisions.md.
 */
export async function notifyRefundDue(tx: DbOrTx, payableType: PayableType, payableIds: string[], object: string): Promise<number> {
  const due = (await paidPaymentsFor(tx, payableType, payableIds)).filter((p) => p.status === 'paid');
  for (const p of due) {
    await tx.insert(staffNotifications).values({
      category: 'moderation_queue',
      ...(await teamText(tx, 'equipe.remboursement', { reference: p.reference, objet: object, montant: mad(p.amountCents) })),
      link: '/paiements',
      payload: { paymentId: p.id, reference: p.reference, payableType, payableId: p.payableId },
      emailOutcome: 'skipped_disabled',
    });
  }
  return due.length;
}
