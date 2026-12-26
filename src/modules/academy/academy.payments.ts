/**
 * Academy ⇄ module de paiement commun : objet payable « academy_registration » (inscription à une formation payante).
 * - La place est réservée à l'inscription (« en attente de paiement ») ; seul le rappel signé de la banque la confirme.
 * - Ordre des verrous, partout : paiement → session → inscription (le rappel de la banque commence par le paiement).
 * - Une inscription annulée ou déjà réglée n'est jamais capturée (pas de double débit).
 * - Délai dépassé sans paiement : l'inscription est annulée, la place rendue et la liste d'attente avance (tâche du worker).
 */
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { academyCourses, academyRegistrations, academySessions, emailDeliveries, payments, users } from '../../db/schema.js';
import { idDeCle } from '../../shared/email/mailer.js';
import { isDeletedEmail, isExampleEmail } from '../../shared/example-data.js';
import { logger } from '../../shared/utils/logger.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { hasLivePayment, registerPayable, suitesDuPaiement } from '../payments/payments.service.js';
import { afterRegistration, cleInscription, courseManagers, notifyPromoted, notifyRegistrationCancelled, promoteWaitlist } from './academy.service.js';

/**
 * Inscriptions payées dont les suites manquent, en tout ou partie : API arrêtée entre la capture et la demande au CRM, ou entre la
 * demande et les e-mails. Reprises pendant 24 heures. Rien n'est refait deux fois : la demande est liée à l'inscription dans sa propre
 * transaction, et chaque e-mail a sa clé d'unicité.
 */
async function reprendreSuites(db: Db, now: Date): Promise<void> {
  const rows = await db
    .select({ payableType: payments.payableType, payableId: payments.payableId, reference: payments.reference, paidAt: payments.paidAt, r: { id: academyRegistrations.id, status: academyRegistrations.status, leadId: academyRegistrations.leadId, userId: academyRegistrations.userId }, email: users.email, organizationId: academyCourses.organizationId })
    .from(payments)
    .innerJoin(academyRegistrations, sql`${academyRegistrations.id}::text = ${payments.payableId}`)
    .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
    .innerJoin(users, eq(users.id, academyRegistrations.userId))
    .where(
      and(
        eq(payments.payableType, 'academy_registration'),
        eq(payments.status, 'paid'),
        gte(payments.paidAt, new Date(now.getTime() - 24 * 3600_000)),
        lt(payments.paidAt, new Date(now.getTime() - 5 * 60_000)),
        eq(academyRegistrations.status, 'confirmed'),
      ),
    )
    .limit(1000);
  for (const { r, email, organizationId, paidAt, ...p } of rows) {
    if (r.leadId && ((await dejaPrevenue(db, r.userId, paidAt!)) || !(await messagesManquants(db, r, email, organizationId)))) continue;
    logger.warn({ reference: p.reference }, 'Inscription payée dont les suites manquaient : reprises');
    await suitesDuPaiement(db, p);
  }
}

/**
 * E-mail parti d'une version sans clé d'unicité (identifiant au hasard, UUID v4 ; une clé donne un v8) : à la mise en ligne, les inscriptions
 * payées la veille ne sont pas annoncées une seconde fois.
 */
async function dejaPrevenue(db: Db, userId: string, paidAt: Date): Promise<boolean> {
  const [m] = await db
    .select({ id: emailDeliveries.id })
    .from(emailDeliveries)
    .where(and(eq(emailDeliveries.template, 'academy_registration'), eq(emailDeliveries.userId, userId), gte(emailDeliveries.createdAt, paidAt), sql`substr(${emailDeliveries.id}::text, 15, 1) = '4'`))
    .limit(1);
  return !!m;
}

/** E-mail du participant absent du journal, ou aucun responsable de l'organisme prévenu. Adresses d'exemple et comptes supprimés : jamais écrits, donc jamais attendus. */
async function messagesManquants(db: Db, r: { id: string; status: string }, email: string, organizationId: string | null): Promise<boolean> {
  const ecrits = (e: string) => !isExampleEmail(e) && !isDeletedEmail(e);
  const responsables = (await courseManagers(db, { organizationId })).filter((m) => ecrits(m.email)).map((m) => idDeCle(cleInscription(r, m.id)));
  const participant = ecrits(email) ? idDeCle(cleInscription(r, 'participant')) : null;
  const attendus = [...responsables, ...(participant ? [participant] : [])];
  if (!attendus.length) return false;
  const vus = new Set((await db.select({ id: emailDeliveries.id }).from(emailDeliveries).where(inArray(emailDeliveries.id, attendus))).map((x) => x.id));
  return (participant !== null && !vus.has(participant)) || (responsables.length > 0 && !responsables.some((id) => vus.has(id)));
}

registerPayable('academy_registration', {
  sweep: reprendreSuites,
  async canCapture(tx, registrationId) {
    // Session d'abord (verrou partagé), puis inscription : une annulation de session simultanée attend, ou est déjà visible
    const [r0] = await tx.select({ sessionId: academyRegistrations.sessionId, courseId: academyRegistrations.courseId }).from(academyRegistrations).where(eq(academyRegistrations.id, registrationId));
    const s = r0?.sessionId ? (await tx.select({ status: academySessions.status }).from(academySessions).where(eq(academySessions.id, r0.sessionId)).for('share'))[0] : null;
    // E-learning : la formation peut avoir été retirée pendant le paiement (une session prévue, elle, a toujours lieu)
    const c = r0 && !r0.sessionId ? (await tx.select({ status: academyCourses.status }).from(academyCourses).where(eq(academyCourses.id, r0.courseId)).for('share'))[0] : null;
    const [r] = await tx.select({ status: academyRegistrations.status }).from(academyRegistrations).where(eq(academyRegistrations.id, registrationId)).for('update');
    return r?.status === 'pending_payment' && (r0?.sessionId ? s?.status === 'scheduled' : c?.status === 'published');
  },
  async onPaid(tx, registrationId) {
    const [r] = await tx.select().from(academyRegistrations).where(eq(academyRegistrations.id, registrationId)).for('update');
    // canCapture vient de le vérifier sous le même verrou ; une erreur ici annule tout et la banque ne capture pas
    if (!r || r.status !== 'pending_payment') throw new Error(`Inscription ${registrationId} non payable au moment de la capture`);
    await tx.update(academyRegistrations).set({ status: 'confirmed', paidOnline: true, paymentDueAt: null }).where(eq(academyRegistrations.id, registrationId));
  },
  async afterPaid(db, registrationId) {
    const [row] = await db
      .select({ r: academyRegistrations, c: academyCourses, s: academySessions })
      .from(academyRegistrations)
      .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
      .leftJoin(academySessions, eq(academySessions.id, academyRegistrations.sessionId))
      .where(eq(academyRegistrations.id, registrationId));
    if (!row || row.r.status !== 'confirmed') return;
    await afterRegistration(db, row.r.userId, row.c, row.s, row.r, { message: row.r.message ?? undefined, partnerConsent: row.r.partnerConsent, source: {} });
  },
  // Refus de la carte : la place reste réservée jusqu'au délai, le participant peut réessayer depuis son espace.
  // Abandon : la tâche expireUnpaidRegistrations annule l'inscription (une fois qu'aucun paiement n'est plus en cours).
  async onRefunded(tx, registrationId, payment) {
    // Session puis inscription, comme les autres chemins
    const [r0] = await tx.select({ sessionId: academyRegistrations.sessionId }).from(academyRegistrations).where(eq(academyRegistrations.id, registrationId));
    const s = r0?.sessionId ? (await tx.select().from(academySessions).where(eq(academySessions.id, r0.sessionId)).for('update'))[0] : null;
    const [r] = await tx.select().from(academyRegistrations).where(eq(academyRegistrations.id, registrationId)).for('update');
    if (!r) return;
    // Déjà annulée (par la personne ou avec la session) : il reste à lui dire que le remboursement est fait
    if (r.status === 'cancelled') return { afterCommit: (db) => notifyRegistrationCancelled(db, r, { refund: payment.id, silent: true }) };
    let promoted: Awaited<ReturnType<typeof promoteWaitlist>> = [];
    await tx.update(academyRegistrations).set({ status: 'cancelled', cancelledAt: new Date() }).where(eq(academyRegistrations.id, registrationId));
    if (s && ['confirmed', 'attended', 'no_show', 'pending_payment'].includes(r.status)) {
      const [after] = await tx.update(academySessions).set({ seatsTaken: sql`greatest(${academySessions.seatsTaken} - 1, 0)` }).where(eq(academySessions.id, s.id)).returning();
      promoted = await promoteWaitlist(tx, after!);
    }
    return {
      afterCommit: async (db) => {
        await notifyPromoted(db, promoted);
        await notifyRegistrationCancelled(db, r, { refund: payment.id });
      },
    };
  },
  async describe(db, registrationId) {
    const [row] = await db
      .select({ status: academyRegistrations.status, title: academyCourses.title, slug: academyCourses.slug })
      .from(academyRegistrations)
      .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
      .where(eq(academyRegistrations.id, registrationId));
    return row ? { registration: { status: row.status, courseTitle: row.title, courseSlug: row.slug } } : {};
  },
});

/**
 * Inscriptions « en attente de paiement » dont le délai est dépassé et sans paiement encore en cours à la banque :
 * annulées, place rendue, liste d'attente avancée et prévenue. Tâche récurrente (après l'expiration des paiements).
 */
export async function expireUnpaidRegistrations(db: Db, now = new Date()): Promise<number> {
  const due = await db
    .select({ id: academyRegistrations.id })
    .from(academyRegistrations)
    .where(and(eq(academyRegistrations.status, 'pending_payment'), lt(academyRegistrations.paymentDueAt, now)))
    .limit(200);
  let n = 0;
  for (const { id } of due) {
    try {
      const res = await db.transaction(async (tx) => {
        const [r0] = await tx.select().from(academyRegistrations).where(eq(academyRegistrations.id, id));
        // Verrou dans l'ordre session → inscription, comme les autres chemins
        const s = r0?.sessionId ? (await tx.select().from(academySessions).where(eq(academySessions.id, r0.sessionId)).for('update'))[0] : null;
        const [r] = await tx.select().from(academyRegistrations).where(eq(academyRegistrations.id, id)).for('update');
        if (!r || r.status !== 'pending_payment' || !r.paymentDueAt || r.paymentDueAt >= now) return null;
        if (await hasLivePayment(tx, 'academy_registration', id)) return null;
        await tx.update(academyRegistrations).set({ status: 'cancelled', cancelledAt: now, paymentDueAt: null }).where(eq(academyRegistrations.id, id));
        let promoted: Awaited<ReturnType<typeof promoteWaitlist>> = [];
        if (s) {
          const [after] = await tx.update(academySessions).set({ seatsTaken: sql`greatest(${academySessions.seatsTaken} - 1, 0)` }).where(eq(academySessions.id, s.id)).returning();
          promoted = await promoteWaitlist(tx, after!);
        }
        return { userId: r.userId, courseId: r.courseId, promoted };
      });
      if (!res) continue;
      n++;
      const [c] = await db.select({ title: academyCourses.title }).from(academyCourses).where(eq(academyCourses.id, res.courseId));
      await notify(db, { userId: res.userId, type: 'academy.registration_expired', title: (await notifText(db, 'formation_expiree')).title, body: c?.title ?? '', link: '/espace/academy' });
      await notifyPromoted(db, res.promoted);
    } catch (err) {
      logger.error({ err, registrationId: id }, 'Expiration d’une inscription Academy non payée');
    }
  }
  return n;
}
