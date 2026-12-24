import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { emailDeliveries } from '../../db/schema.js';
import { CODE_TAGS } from '../../shared/email/policy.js';

/**
 * Adresse d'un client changée par l'équipe : ses e-mails en attente (report, panne) ne partent plus à l'ancienne, qui peut
 * appartenir à quelqu'un d'autre. Le suivi (commandes, demandes, inscriptions) part à la nouvelle ; les codes et les relances
 * sont annulés (code sans valeur, lien de désinscription lié à l'ancienne adresse). La newsletter suit son inscription, et
 * l'avertissement du changement reste destiné à l'ancienne adresse. L'envoi lit le destinataire dans le journal (deliverMail).
 */
export async function suivreAdresse(tx: DbOrTx, ancienne: string, nouvelle: string): Promise<void> {
  const enAttente = and(
    inArray(emailDeliveries.status, ['queued', 'deferred']),
    eq(emailDeliveries.audience, 'user'),
    sql`cardinality(${emailDeliveries.recipients}) = 1 and lower(${emailDeliveries.recipients}[1]) = ${ancienne.toLowerCase()}`,
    notInArray(emailDeliveries.template, ['account_email_changed', 'newsletter_issue']),
  );
  const annule = sql`(${inArray(emailDeliveries.template, [...CODE_TAGS])} or ${inArray(emailDeliveries.priority, ['engagement', 'marketing'])})`;
  await tx.update(emailDeliveries).set({ status: 'suppressed', payload: null, lastError: 'Adresse du compte changée avant l’envoi' }).where(and(enAttente, annule));
  await tx.update(emailDeliveries).set({ recipients: [nouvelle] }).where(enAttente);
}
