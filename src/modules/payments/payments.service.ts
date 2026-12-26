/**
 * Paiements en ligne : création, rappel serveur du CMI (seule source de vérité), retours navigateur, expiration, remboursement.
 *
 * Écarts volontaires par rapport à l'implémentation d'allmedicaldental (corrigés ici) :
 * - les prix ne viennent jamais du navigateur : chaque objet payable fixe son montant côté serveur ;
 * - hash comparé en temps constant ; options de test (fausse devise, mauvais hash) non exposées au client ;
 * - stock réservé à la commande et rendu à l'expiration (pas de survente pendant le passage à la banque) ;
 * - rappel tardif d'un paiement expiré → « FAILURE » : la pré-autorisation n'est pas capturée, le client n'est pas débité ;
 * - statut d'un paiement consultable seulement par son titulaire (compte ou email), pas par la seule référence.
 */
import { textOf } from '../content/content.service.js';
import { and, count, desc, eq, ilike, inArray, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { paymentEvents, payments } from '../../db/schema.js';
import { apresValidation } from '../../shared/envoi-contexte.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { getSetting } from '../settings/settings.service.js';
import { buildCmiForm, cmiConfig, nouvelleReference, sanitizeParams, verifyHash, type CmiForm } from './cmi.js';
import { trackServerEvent } from '../stats/stats.collect.js';

export type Payment = typeof payments.$inferSelect;
export type PayableType = Payment['payableType'];

/** Suites d'un remboursement : `details` est renvoyé à l'admin et journalisé ; `afterCommit` part après la transaction. */
export type RefundOutcome = { details?: Record<string, number>; afterCommit?: (db: Db) => Promise<void> };

/** Ce que chaque rubrique branche sur le module de paiement (commande Supply, pack de crédits, mise en avant, inscription…). */
export type PayableHandler = {
  /** Appelé dans la même transaction que le passage à « payé » : doit être idempotent. */
  onPaid(tx: DbOrTx, payableId: string, payment: Payment): Promise<void>;
  /** Refus de la banque ou paiement abandonné : rendre ce qui était réservé (stock, place…). */
  onFailed?(tx: DbOrTx, payableId: string, payment: Payment, reason: 'declined' | 'expired' | 'amount_mismatch'): Promise<void>;
  onRefunded?(tx: DbOrTx, payableId: string, payment: Payment): Promise<void | RefundOutcome>;
  /** Effets externes (emails, lead CRM) après validation de la transaction : une erreur ici n'annule pas le paiement. */
  afterPaid?(db: Db, payableId: string): Promise<void>;
  /**
   * Dernier contrôle avant capture (rappel signé, bon montant) : `false` = l'objet ne peut plus être payé
   * (inscription annulée, déjà réglée par un autre paiement…) → paiement refusé, la banque ne capture pas.
   */
  canCapture?(tx: DbOrTx, payableId: string, payment: Payment): Promise<boolean>;
  /** Passage régulier (tâche « payments-expire ») : libérer ce qui reste réservé sans paiement en cours. */
  sweep?(db: Db, now: Date): Promise<unknown>;
  /** Résumé public de l'objet payé (page de retour). */
  describe?(db: DbOrTx, payableId: string): Promise<Record<string, unknown>>;
};

const handlers = new Map<PayableType, PayableHandler>();
export function registerPayable(type: PayableType, handler: PayableHandler): void {
  handlers.set(type, handler);
}

export const isCardPaymentAvailable = () => cmiConfig().configured;

/** Crée un paiement « en attente » dans la transaction de l'objet payable, et prépare le formulaire de la banque. */
export async function createPayment(
  tx: DbOrTx,
  input: { payableType: PayableType; payableId: string; userId: string | null; payerEmail: string; amountCents: number; name: string; phone?: string; city?: string; address?: string },
): Promise<{ payment: Payment; form: CmiForm }> {
  if (!isCardPaymentAvailable()) throw new AppError(503, 'CARD_PAYMENT_UNAVAILABLE', 'Le paiement par carte n’est pas disponible pour le moment.');
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw AppError.badRequest('INVALID_AMOUNT', 'Montant invalide.');
  const minutes = await getSetting(tx, 'payments.expiryMinutes');
  const [payment] = await tx
    .insert(payments)
    .values({
      reference: nouvelleReference(),
      payableType: input.payableType,
      payableId: input.payableId,
      userId: input.userId,
      payerEmail: input.payerEmail.trim().toLowerCase(),
      amountCents: input.amountCents,
      expiresAt: new Date(Date.now() + minutes * 60_000),
    })
    .returning();
  await tx.insert(paymentEvents).values({ paymentId: payment!.id, reference: payment!.reference, source: 'init', outcome: 'created', payload: { amountCents: String(input.amountCents) } });
  return { payment: payment!, form: formFor(payment!, input) };
}

function formFor(p: Payment, who: { name: string; phone?: string; city?: string; address?: string }): CmiForm {
  return buildCmiForm({ reference: p.reference, amountCents: p.amountCents, email: p.payerEmail, ...who });
}

/** Nouveau formulaire pour un paiement encore en attente (le client a fermé l'onglet de la banque, par exemple). */
export async function formForPending(db: Db, reference: string, who: { userId?: string; email?: string }, contact: { name: string; phone?: string; city?: string; address?: string }) {
  const p = await findForViewer(db, reference, who);
  if (p.status !== 'created' || p.expiresAt < new Date()) throw AppError.conflict('PAYMENT_NOT_PENDING', 'Ce paiement n’est plus en attente : relancez le paiement depuis votre commande.');
  return formFor(p, contact);
}

async function logEvent(db: DbOrTx, e: { paymentId?: string | null; reference?: string; source: string; hashValid?: boolean; outcome: string; payload: Record<string, string> }) {
  await db.insert(paymentEvents).values({ paymentId: e.paymentId ?? null, reference: e.reference ?? null, source: e.source, hashValid: e.hashValid ?? null, outcome: e.outcome, payload: sanitizeParams(e.payload) });
}

/** Montant renvoyé par le CMI (« 123.40 ») → centimes, sans erreur d'arrondi. */
export function amountToCents(v: string | undefined): number | null {
  if (!v || !/^\d+(\.\d{1,2})?$/.test(v.trim())) return null;
  const [i, d = ''] = v.trim().split('.');
  return Number(i) * 100 + Number((d + '00').slice(0, 2));
}

const accepteParBanque = (params: Record<string, string>) => params.ProcReturnCode === '00' && (params.Response ?? '').toLowerCase() === 'approved';
/** Rappel de la capture déjà enregistrée (même transaction de la banque) : elle peut capturer. */
const memeCapture = (p: Payment, params: Record<string, string>) => p.status === 'paid' && accepteParBanque(params) && (!p.providerTransId || !params.TransId || p.providerTransId === params.TransId);

/**
 * Rappel serveur à serveur du CMI. Renvoie `true` si la banque doit capturer le paiement.
 * Idempotent : un second rappel identique d'un paiement déjà payé renvoie `true` sans rien refaire.
 */
export async function handleCallback(db: Db, params: Record<string, string>): Promise<boolean> {
  const cfg = cmiConfig();
  const hashValid = verifyHash(params, cfg.storeKey);
  const reference = params.oid ?? '';
  if (hashValid && !cfg.configured) {
    // Vrai rappel, paiement par carte fermé : refusé, et visible sur le paiement
    const [p] = await db.select({ id: payments.id }).from(payments).where(eq(payments.reference, reference));
    await logEvent(db, { paymentId: p?.id, reference, source: 'callback', hashValid, outcome: 'closed', payload: params });
    logger.error({ reference }, 'Rappel CMI signé, mais paiement par carte fermé : refusé');
    return false;
  }
  if (!hashValid) {
    await logEvent(db, { reference, source: 'callback', hashValid: false, outcome: 'rejected_hash', payload: params });
    logger.warn({ reference }, 'Rappel CMI avec un hash invalide (rejeté)');
    return false;
  }
  let paidNow: Payment | null = null;
  let failedNow: { payableType: string; motif: 'refuse' | 'montant' | 'non_capturable' } | null = null;
  const ok = await db.transaction(async (tx) => {
    const [p] = await tx.select().from(payments).where(eq(payments.reference, reference)).for('update');
    if (!p) {
      await logEvent(tx, { reference, source: 'callback', hashValid, outcome: 'unknown_reference', payload: params });
      return false;
    }
    await tx.update(payments).set({ callbackCount: sql`${payments.callbackCount} + 1` }).where(eq(payments.id, p.id));
    const approved = accepteParBanque(params);
    if (p.status === 'paid') {
      await logEvent(tx, { paymentId: p.id, reference, source: 'callback', hashValid, outcome: 'duplicate', payload: params });
      return memeCapture(p, params);
    }
    if (p.status !== 'created') {
      // Expiré / annulé / refusé : on ne capture pas (la pré-autorisation sera libérée par la banque)
      await logEvent(tx, { paymentId: p.id, reference, source: 'callback', hashValid, outcome: `late_${p.status}`, payload: params });
      return false;
    }
    const amount = amountToCents(params.amount);
    if (amount !== p.amountCents || (params.currency && params.currency !== '504')) {
      await tx.update(payments).set({ status: 'failed', failureReason: 'amount_mismatch', procReturnCode: params.ProcReturnCode ?? null }).where(eq(payments.id, p.id));
      await handlers.get(p.payableType)?.onFailed?.(tx, p.payableId, p, 'amount_mismatch');
      await logEvent(tx, { paymentId: p.id, reference, source: 'callback', hashValid, outcome: 'amount_mismatch', payload: params });
      failedNow = { payableType: p.payableType, motif: 'montant' };
      logger.error({ reference, expected: p.amountCents, received: params.amount }, 'Montant CMI incohérent');
      return false;
    }
    if (!approved) {
      const [failed] = await tx
        .update(payments)
        .set({ status: 'failed', failureReason: (params.ErrMsg ?? params.Response ?? 'declined').slice(0, 200), procReturnCode: params.ProcReturnCode ?? null })
        .where(eq(payments.id, p.id))
        .returning();
      await handlers.get(p.payableType)?.onFailed?.(tx, p.payableId, failed!, 'declined');
      await logEvent(tx, { paymentId: p.id, reference, source: 'callback', hashValid, outcome: 'declined', payload: params });
      failedNow = { payableType: p.payableType, motif: 'refuse' };
      return false;
    }
    const handler = handlers.get(p.payableType);
    if (!handler) throw new Error(`Aucun gestionnaire de paiement pour ${p.payableType}`);
    if (handler.canCapture && !(await handler.canCapture(tx, p.payableId, p))) {
      await tx.update(payments).set({ status: 'failed', failureReason: 'not_capturable', procReturnCode: params.ProcReturnCode ?? null }).where(eq(payments.id, p.id));
      await logEvent(tx, { paymentId: p.id, reference, source: 'callback', hashValid, outcome: 'not_capturable', payload: params });
      failedNow = { payableType: p.payableType, motif: 'non_capturable' };
      logger.warn({ reference, payableType: p.payableType }, 'Paiement refusé : l’objet ne peut plus être payé');
      return false;
    }
    const [paid] = await tx
      .update(payments)
      .set({ status: 'paid', paidAt: new Date(), providerTransId: params.TransId ?? null, procReturnCode: '00' })
      .where(eq(payments.id, p.id))
      .returning();
    await handler.onPaid(tx, p.payableId, paid!);
    await logEvent(tx, { paymentId: p.id, reference, source: 'callback', hashValid, outcome: 'paid', payload: params });
    paidNow = paid!;
    return true;
  }).catch(async (err: unknown) => {
    // Connexion coupée pendant la validation : elle a pu réussir. La base fait foi (le verrou attend la fin de l'autre transaction)
    const [p] = await db.select().from(payments).where(eq(payments.reference, reference)).for('update');
    if (!p || !memeCapture(p, params)) throw err;
    logger.warn({ err, reference }, 'Rappel CMI : réponse de la base perdue, paiement bien enregistré');
    return true;
  });
  const done = paidNow as Payment | null;
  // Mesure d'audience (après validation de la transaction) : conversion et revenu en MAD, ou échec et son motif technique
  const failed = failedNow as { payableType: string; motif: 'refuse' | 'montant' | 'non_capturable' } | null;
  if (done) trackServerEvent('paiement_reussi', { objet: done.payableType, revenue: done.amountCents / 100, currency: 'MAD' });
  else if (failed) trackServerEvent('paiement_echoue', { objet: failed.payableType, motif: failed.motif });
  if (done) await suitesDuPaiement(db, done);
  return ok;
}

/** Après la validation du paiement : messages et demande au CRM. Une erreur ici ne remet pas le paiement en cause. */
export async function suitesDuPaiement(db: Db, p: Pick<Payment, 'payableType' | 'payableId' | 'reference'>): Promise<void> {
  await handlers
    .get(p.payableType)
    ?.afterPaid?.(db, p.payableId)
    .catch((err: unknown) => logger.error({ err, reference: p.reference }, 'Suites du paiement'));
}

/**
 * Retour du navigateur depuis la banque (ok / échec). Ne rend jamais un paiement « payé » (seul le rappel signé le fait) ;
 * un retour d'échec signé marque le paiement comme refusé s'il était encore en attente.
 */
export async function handleReturn(db: Db, source: 'ok' | 'fail', params: Record<string, string>): Promise<{ reference: string; valid: boolean }> {
  const cfg = cmiConfig();
  const signed = verifyHash(params, cfg.storeKey);
  const valid = cfg.configured && signed;
  const reference = (params.oid ?? '').slice(0, 64);
  let failedType: string | null = null;
  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(payments).where(eq(payments.reference, reference)).for('update');
    await logEvent(tx, { paymentId: p?.id, reference, source: `return_${source}`, hashValid: signed, outcome: valid ? 'logged' : signed ? 'closed' : 'invalid_hash', payload: params });
    if (valid && p && source === 'fail' && p.status === 'created') {
      const [failed] = await tx.update(payments).set({ status: 'failed', failureReason: (params.ErrMsg ?? 'declined').slice(0, 200), procReturnCode: params.ProcReturnCode ?? null }).where(eq(payments.id, p.id)).returning();
      await handlers.get(p.payableType)?.onFailed?.(tx, p.payableId, failed!, 'declined');
      failedType = p.payableType;
    }
  });
  if (failedType) trackServerEvent('paiement_echoue', { objet: failedType, motif: 'refuse' });
  return { reference: /^[A-Z0-9]{6,64}$/.test(reference) ? reference : '', valid };
}

/** Accès au statut : titulaire connecté, ou email du payeur (commande sans compte). */
async function findForViewer(db: DbOrTx, reference: string, who: { userId?: string; email?: string }): Promise<Payment> {
  const [p] = await db.select().from(payments).where(eq(payments.reference, reference));
  const ok = p && ((who.userId && p.userId === who.userId) || (who.email && p.payerEmail === who.email.trim().toLowerCase()));
  if (!ok) throw AppError.notFound('Paiement introuvable.');
  return p;
}

export async function paymentStatus(db: Db, reference: string, who: { userId?: string; email?: string }) {
  const p = await findForViewer(db, reference, who);
  const details = (await handlers.get(p.payableType)?.describe?.(db, p.payableId)) ?? {};
  return {
    reference: p.reference,
    status: p.status === 'created' && p.expiresAt < new Date() ? 'expired' : p.status,
    amountCents: p.amountCents,
    payableType: p.payableType,
    paidAt: p.paidAt,
    failureReason: p.status === 'failed' ? textOf('api.paiement.refuse_banque') : null,
    ...details,
  };
}

/** Paiements abandonnés (onglet de la banque fermé…) : expirés, réservations rendues. Tâche récurrente du worker. */
export async function expireAbandonedPayments(db: Db): Promise<number> {
  const stale = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.status, 'created'), lt(payments.expiresAt, new Date()))).limit(200);
  let n = 0;
  for (const { id } of stale) {
    await db.transaction(async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.id, id)).for('update');
      if (!p || p.status !== 'created') return;
      const [expired] = await tx.update(payments).set({ status: 'expired', failureReason: 'abandoned' }).where(eq(payments.id, id)).returning();
      await handlers.get(p.payableType)?.onFailed?.(tx, p.payableId, expired!, 'expired');
      await logEvent(tx, { paymentId: id, reference: p.reference, source: 'expire', outcome: 'expired', payload: {} });
      n++;
    }).catch((err: unknown) => logger.error({ err, paymentId: id }, 'Expiration d’un paiement : reprise au prochain passage')); // les autres continuent
  }
  for (const [type, h] of handlers) await h.sweep?.(db, new Date()).catch((err: unknown) => logger.error({ err, payableType: type }, 'Réservations sans paiement en cours'));
  return n;
}

/** Remboursement effectué dans l'espace marchand CMI, puis constaté ici par l'équipe (jamais automatique). */
export async function markRefunded(db: Db, paymentId: string, actorId: string, note: string, ip?: string) {
  const { refunded, outcome } = await db.transaction(async (tx) => {
    const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
    if (!p) throw AppError.notFound('Paiement introuvable.');
    if (p.status !== 'paid') throw AppError.conflict('NOT_PAID', 'Seul un paiement encaissé peut être marqué remboursé.');
    const [r] = await tx.update(payments).set({ status: 'refunded', refundedAt: new Date(), refundNote: note, refundedById: actorId }).where(eq(payments.id, paymentId)).returning();
    const outcome = (await handlers.get(p.payableType)?.onRefunded?.(tx, p.payableId, r!)) || {};
    await logEvent(tx, { paymentId, reference: p.reference, source: 'refund', outcome: 'refunded', payload: { note } });
    await audit(tx, { actorId, action: 'payment.refund', targetType: 'payment', targetId: paymentId, meta: { reference: p.reference, amountCents: p.amountCents, note, ...outcome.details }, ip });
    return { refunded: r!, outcome };
  });
  const { afterCommit } = outcome;
  if (afterCommit) await apresValidation(db, (d) => afterCommit(d).catch((err: unknown) => logger.error({ err, paymentId }, 'Suites du remboursement')));
  return { ...refunded, ...(outcome.details ? { refundDetails: outcome.details } : {}) };
}

export type PaymentListQuery = { status?: Payment['status'] | undefined; payableType?: PayableType | undefined; q?: string | undefined; page: number; pageSize: number };

/** Liste paginée de l'admin : page demandée, nombre total et somme des montants pour les filtres choisis. */
export async function listPayments(db: Db, q: PaymentListQuery) {
  const conds: (SQL | undefined)[] = [q.status ? eq(payments.status, q.status) : undefined, q.payableType ? eq(payments.payableType, q.payableType) : undefined];
  if (q.q) {
    const like = `%${likeEscape(q.q)}%`;
    conds.push(or(ilike(payments.reference, like), ilike(payments.payerEmail, like)));
  }
  const where = and(...conds);
  const items = await db.select().from(payments).where(where).orderBy(desc(payments.createdAt), desc(payments.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
  const [agg] = await db.select({ total: count(), amountCents: sql<string>`coalesce(sum(${payments.amountCents}), 0)` }).from(payments).where(where);
  return { items, total: agg?.total ?? 0, amountCents: Number(agg?.amountCents ?? 0), page: q.page, pageSize: q.pageSize };
}

/** Paiements encore « en attente » d'un objet payable (hors `exceptId`) : la banque peut encore les valider. */
export async function hasLivePayment(db: DbOrTx, payableType: PayableType, payableId: string, exceptId?: string): Promise<boolean> {
  const rows = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.payableType, payableType), eq(payments.payableId, payableId), eq(payments.status, 'created'), exceptId ? ne(payments.id, exceptId) : undefined))
    .limit(1);
  return rows.length > 0;
}

/**
 * Annule les paiements en attente d'un objet (inscription annulée, place confirmée hors ligne…) : un rappel tardif
 * de la banque répondra « FAILURE » et la pré-autorisation ne sera pas capturée.
 *
 * Ordre des verrous, partout : paiement PUIS objet payé (comme le rappel de la banque). À appeler donc AVANT de
 * verrouiller l'objet. `skipLocked` : second passage une fois l'objet verrouillé, pour un paiement créé entre-temps ;
 * un paiement que la banque est en train de valider est laissé (il attend l'objet, puis `canCapture` le refuse).
 */
export async function cancelPendingPayments(tx: DbOrTx, payableType: PayableType, payableId: string, reason: string, opts: { skipLocked?: boolean } = {}): Promise<number> {
  const pending = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.payableType, payableType), eq(payments.payableId, payableId), eq(payments.status, 'created')))
    .orderBy(payments.id)
    .for('update', opts.skipLocked ? { skipLocked: true } : undefined);
  if (!pending.length) return 0;
  const rows = await tx
    .update(payments)
    .set({ status: 'cancelled', failureReason: reason.slice(0, 200) })
    .where(inArray(payments.id, pending.map((p) => p.id)))
    .returning({ id: payments.id, reference: payments.reference });
  if (rows.length) await tx.insert(paymentEvents).values(rows.map((r) => ({ paymentId: r.id, reference: r.reference, source: 'cancel', outcome: 'cancelled', payload: { reason: reason.slice(0, 200) } })));
  return rows.length;
}

/** Paiement payé d'un objet (pour l'afficher ou le rembourser). */
export async function paidPaymentsFor(db: DbOrTx, payableType: PayableType, payableIds: string[]) {
  if (!payableIds.length) return [];
  return db
    .select({ id: payments.id, payableId: payments.payableId, reference: payments.reference, amountCents: payments.amountCents, paidAt: payments.paidAt, status: payments.status })
    .from(payments)
    .where(and(eq(payments.payableType, payableType), inArray(payments.payableId, payableIds), inArray(payments.status, ['paid', 'refunded'])));
}

export async function paymentEventsFor(db: Db, paymentId: string) {
  return db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, paymentId)).orderBy(paymentEvents.createdAt);
}
