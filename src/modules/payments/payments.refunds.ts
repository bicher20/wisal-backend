/** Remboursements à faire : signalés à l'équipe au moment où un objet payé par carte est annulé (jamais automatiques). */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { staffNotifications } from '../../db/schema.js';
import { teamText } from '../notifications/notifications.service.js';
import { paidPaymentsFor, type PayableType } from './payments.service.js';

const mad = (cents: number) => `${new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 2 }).format(cents / 100).replace(/\u202f|\u00a0/g, ' ')} MAD`;

/**
 * Inscrit au centre de notifications de l'équipe chaque paiement encaissé (et non remboursé) des objets donnés.
 * À appeler dans la transaction qui annule : l'alerte ne peut pas se perdre. Une seule alerte d'annulation par paiement
 * (session annulée, puis inscription annulée par le participant). `postponed` : session reportée, le participant a le choix
 * entre le report et le remboursement (CGV, article 8). Pas d'e-mail pour l'instant : il faut un
 * modèle dans le catalogue des e-mails et une catégorie « paiements » (énumération en base) ; voir docs/00-decisions.md.
 */
export async function notifyRefundDue(tx: DbOrTx, payableType: PayableType, payableIds: string[], object: string, kind: 'cancelled' | 'postponed' = 'cancelled'): Promise<number> {
  let due = (await paidPaymentsFor(tx, payableType, payableIds)).filter((p) => p.status === 'paid');
  if (due.length && kind === 'cancelled') {
    const paymentId = sql<string>`${staffNotifications.payload}->>'paymentId'`;
    const known = await tx.select({ id: paymentId }).from(staffNotifications).where(and(eq(staffNotifications.link, '/paiements'), eq(sql`${staffNotifications.payload}->>'kind'`, kind), inArray(paymentId, due.map((p) => p.id))));
    due = due.filter((p) => !known.some((k) => k.id === p.id));
  }
  for (const p of due) {
    await tx.insert(staffNotifications).values({
      category: 'moderation_queue',
      ...(await teamText(tx, kind === 'postponed' ? 'equipe.session_reportee' : 'equipe.remboursement', { reference: p.reference, objet: object, montant: mad(p.amountCents) })),
      link: '/paiements',
      payload: { kind, paymentId: p.id, reference: p.reference, payableType, payableId: p.payableId },
      emailOutcome: 'skipped_disabled',
    });
  }
  return due.length;
}
