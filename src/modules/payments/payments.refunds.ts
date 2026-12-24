/** Remboursements à faire : signalés à l'équipe au moment où un objet payé par carte est annulé (jamais automatiques). */
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { staffNotifications } from '../../db/schema.js';
import { env } from '../../config/env.js';
import { inscrireMail, type Mail } from '../../shared/email/mailer.js';
import { renderMail } from '../emails/emails.templates.js';
import { teamText } from '../notifications/notifications.service.js';
import { envoiEquipe } from '../team-notifications/team-notifications.service.js';
import { paidPaymentsFor, type PayableType } from './payments.service.js';

const mad = (cents: number) => `${new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 2 }).format(cents / 100).replace(/\u202f|\u00a0/g, ' ')} MAD`;

const TEXTE = { cancelled: 'equipe.remboursement', refused: 'equipe.une_refusee', postponed: 'equipe.session_reportee' } as const;

/**
 * Inscrit au centre de notifications de l'équipe chaque paiement encaissé (et non remboursé) des objets donnés.
 * À appeler dans la transaction qui annule : l'alerte ne peut pas se perdre. Une seule alerte d'annulation par paiement
 * (session annulée, puis inscription annulée par le participant). `refused` : « À la une » payée, annonce ensuite refusée.
 * `postponed` : session reportée, le participant a le choix entre le report et le remboursement (CGV, article 8) ; rien à
 * examiner encore, donc pas d'e-mail.
 *
 * `since` : date de la décision signalée ; une alerte plus ancienne concerne une décision précédente (une minute de marge :
 * le journal d'audit peut être écrit juste après le changement).
 *
 * Retourne les e-mails de l'équipe, déjà au journal : à remettre à `envoyerInscrits` après la validation.
 */
export async function notifyRefundDue(tx: DbOrTx, payableType: PayableType, payableIds: string[], object: string, opts: { kind?: keyof typeof TEXTE; reason?: string | null | undefined; since?: Date | null } = {}): Promise<Mail[]> {
  const kind = opts.kind ?? 'cancelled';
  let due = (await paidPaymentsFor(tx, payableType, payableIds)).filter((p) => p.status === 'paid');
  if (due.length && kind !== 'postponed') {
    const paymentId = sql<string>`${staffNotifications.payload}->>'paymentId'`;
    const known = await tx.select({ id: paymentId }).from(staffNotifications).where(and(eq(staffNotifications.link, '/paiements'), inArray(sql`${staffNotifications.payload}->>'kind'`, ['cancelled', 'refused']), inArray(paymentId, due.map((p) => p.id)), opts.since ? gte(staffNotifications.createdAt, new Date(opts.since.getTime() - 60_000)) : undefined));
    due = due.filter((p) => !known.some((k) => k.id === p.id));
  }
  const mails: Mail[] = [];
  if (!due.length) return mails;
  const envoi = kind === 'postponed' ? { outcome: 'skipped_disabled' as const, recipients: [] } : await envoiEquipe(tx, 'payment_refund');
  for (const p of due) {
    await tx.insert(staffNotifications).values({
      category: 'payment_refund',
      ...(await teamText(tx, TEXTE[kind], { reference: p.reference, objet: object, montant: mad(p.amountCents) })),
      link: '/paiements',
      payload: { kind, paymentId: p.id, reference: p.reference, payableType, payableId: p.payableId },
      emailOutcome: envoi.outcome,
    });
    if (!envoi.recipients.length) continue;
    const contenu = await renderMail(tx, 'refund_review', { reference: p.reference, object, amount: mad(p.amountCents), reason: opts.reason ?? '', link: `${env.ADMIN_URL}/paiements` });
    for (const to of envoi.recipients) {
      const m = await inscrireMail(tx, { to, ...contenu, tag: 'refund_review' }, 'payment_refund');
      if (m) mails.push(m);
    }
  }
  return mails;
}
