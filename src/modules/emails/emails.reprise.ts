import type { Queue } from 'bullmq';
import { and, asc, eq, gt, inArray, isNotNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { emailDeliveries } from '../../db/schema.js';
import { optionsEnvoi, REPRISE_MAX_MS, type DeliverResult, type Mail } from '../../shared/email/mailer.js';
import { normalizePriority } from '../../shared/email/policy.js';
import { logger } from '../../shared/utils/logger.js';
import { signalerInvitation } from './emails.invitations.js';
import { retablirLiens } from './emails.liens.js';

const DELAI_MS = 15 * 60_000;
/**
 * Resend oublie la clé d'unicité après 24 heures : une reprise plus tardive pourrait envoyer deux fois (marge d'une heure).
 * Au-delà, l'e-mail n'est plus envoyé tout seul : il est marqué « échec » et l'équipe peut le renvoyer depuis l'admin.
 */
const AGE_MAX_MS = REPRISE_MAX_MS;
const PAGE = 200;

type Ligne = typeof emailDeliveries.$inferSelect;

const mailDe = (l: Ligne): Mail => ({
  to: l.recipients[0]!,
  subject: l.payload!.subject,
  html: l.payload!.html,
  text: l.payload!.text,
  tag: l.template,
  priority: normalizePriority(l.priority) ?? 'business',
  audience: l.audience as 'user' | 'team',
  ...(l.payload!.headers ? { headers: l.payload!.headers } : {}),
  prepared: true,
  deliveryId: l.id,
});

/**
 * Comptes supprimés (journal déjà anonymisé) : leurs e-mails en attente quittent la file avec leur contenu, sans attendre la
 * date d'envoi prévue (jusqu'au mois suivant). Même chose pour un envoi annulé qui attendait encore (`deferred_until` renseigné,
 * vidé une fois la tâche retirée). Une tâche en cours ne se retire pas : l'envoi la refuse (deliverMail).
 */
export async function retirerAnnules(db: Db, queue: Queue): Promise<number> {
  const lignes = await db
    .select({ id: emailDeliveries.id })
    .from(emailDeliveries)
    .where(
      or(
        and(inArray(emailDeliveries.status, ['queued', 'deferred']), sql`cardinality(${emailDeliveries.recipients}) > 0`, sql`not exists (select 1 from unnest(${emailDeliveries.recipients}) r where r not like '%.invalid')`),
        and(eq(emailDeliveries.status, 'suppressed'), isNotNull(emailDeliveries.deferredUntil)),
      ),
    );
  for (const { id } of lignes) {
    try {
      await (await queue.getJob(id))?.remove();
    } catch (err) {
      logger.warn({ err, deliveryId: id }, 'E-mail annulé encore dans la file');
      continue;
    }
    await db.update(emailDeliveries).set({ deferredUntil: null }).where(and(eq(emailDeliveries.id, id), eq(emailDeliveries.status, 'suppressed')));
    await db.update(emailDeliveries).set({ status: 'suppressed', lastError: 'Compte supprimé avant l’envoi' }).where(and(eq(emailDeliveries.id, id), inArray(emailDeliveries.status, ['queued', 'deferred'])));
  }
  return lignes.length;
}

/**
 * Rapproche le journal de la file (A09-9) : lignes « En file » ou « Reporté » depuis plus de quinze minutes.
 * - tâche encore dans la file : rien à faire ;
 * - tâche finie, journal non mis à jour : le journal prend le vrai résultat ;
 * - tâche perdue (Redis vidé ou indisponible à la demande) : remise en file si le contenu est conservé et récent ;
 *   sinon « échec », donc visible. Un code à usage unique n'est jamais renvoyé : il serait périmé.
 * Aucun doublon : la tâche garde l'identifiant de la ligne, transmis aussi à Resend comme clé d'idempotence.
 */
export async function reconcilierEmails(db: Db, queue: Queue, now = new Date()): Promise<{ remis: number; repares: number; echecs: number }> {
  await retirerAnnules(db, queue);
  const bilan = { remis: 0, repares: 0, echecs: 0 };
  const limite = new Date(now.getTime() - DELAI_MS);
  const enSuspens = or(
    and(eq(emailDeliveries.status, 'queued'), lt(sql`coalesce(${emailDeliveries.lastAttemptAt}, ${emailDeliveries.createdAt})`, limite.toISOString())),
    and(eq(emailDeliveries.status, 'deferred'), lt(emailDeliveries.deferredUntil, limite)),
  );
  // Le worker peut avoir fini entre la lecture et l'écriture : son résultat n'est jamais écrasé
  const marquer = async (l: Ligne, set: Partial<Ligne>) => {
    await db.update(emailDeliveries).set(set).where(and(eq(emailDeliveries.id, l.id), inArray(emailDeliveries.status, ['queued', 'deferred'])));
  };
  let apres: string | undefined;
  for (;;) {
    const lignes = await db
      .select()
      .from(emailDeliveries)
      .where(and(enSuspens, apres ? gt(emailDeliveries.id, apres) : undefined))
      .orderBy(asc(emailDeliveries.id))
      .limit(PAGE);
    for (const l of lignes) {
      const job = await queue.getJob(l.id);
      const etat = job ? await job.getState() : 'unknown';
      if (job && etat === 'completed') {
        const r = job.returnvalue as DeliverResult | null;
        if (r?.status === 'sent') await marquer(l, { status: 'sent', providerId: r.providerId ?? null, sentAt: new Date(job.finishedOn ?? now), lastError: null, deferredUntil: null });
        else await marquer(l, { status: r?.status === 'suppressed' ? 'suppressed' : 'failed' });
        bilan.repares++;
      } else if (etat === 'failed') {
        await marquer(l, { status: 'failed', lastError: (job?.failedReason ?? 'Échec de l’envoi').slice(0, 1000) });
        bilan.echecs++;
      } else if (etat === 'unknown') {
        const echeance = l.deferredUntil && l.deferredUntil > l.createdAt ? l.deferredUntil : l.createdAt;
        if (l.payload && now.getTime() - echeance.getTime() < AGE_MAX_MS) {
          await queue.add('send', await retablirLiens(db, mailDe(l), l.recipients[0]!), optionsEnvoi(l.priority, l.id));
          bilan.remis++;
        } else {
          await marquer(l, { status: 'failed', lastError: l.payload ? 'Absent de la file depuis plus de 23 heures : à renvoyer si l’e-mail est encore utile' : 'Absent de la file, contenu non conservé : non envoyé' });
          bilan.echecs++;
          // Code jamais parti : personne ne le redemandera, l'équipe doit le savoir (B8-3)
          if (['staff_invite', 'account_invite'].includes(l.template)) await signalerInvitation(db, l.recipients[0]!).catch((err: unknown) => logger.error({ err, deliveryId: l.id }, 'Invitation non partie, non signalée'));
        }
      }
    }
    if (lignes.length < PAGE) break;
    apres = lignes.at(-1)!.id;
  }
  if (bilan.remis || bilan.repares || bilan.echecs) logger.warn(bilan, 'Journal des e-mails rapproché de la file');
  return bilan;
}
