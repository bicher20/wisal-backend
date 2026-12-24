/**
 * Paiements en ligne (module commun) : un paiement porte sur un « objet payable » (commande Supply, pack de crédits,
 * mise en avant, inscription Academy…). Les montants sont en centimes de dirham (MAD) : jamais de nombres à virgule.
 * Seul le rappel serveur à serveur du prestataire (callback signé) peut faire passer un paiement à « payé ».
 */
import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { reglesDe } from '../durcissement.js';
import { users } from '../schema.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const paymentProvider = pgEnum('payment_provider', ['cmi']);
export const payableType = pgEnum('payable_type', ['supply_order', 'credit_pack', 'promotion', 'academy_registration']);
/**
 * created : formulaire préparé, client pas encore parti chez la banque ;
 * paid : rappel signé reçu avec un code de retour 00 et le bon montant ;
 * failed : refus de la banque ; expired : abandonné (nettoyage) ; refunded : remboursement constaté par l'équipe.
 */
export const paymentStatus = pgEnum('payment_status', ['created', 'paid', 'failed', 'expired', 'cancelled', 'refunded']);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Référence envoyée à la banque (champ « oid ») : aléatoire, non devinable, unique. */
    reference: text('reference').notNull(),
    provider: paymentProvider('provider').notNull().default('cmi'),
    payableType: payableType('payable_type').notNull(),
    payableId: text('payable_id').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Email du payeur (compte ou invité) : sert à vérifier l'accès au statut sans compte. */
    payerEmail: text('payer_email').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('MAD'),
    status: paymentStatus('status').notNull().default('created'),
    providerTransId: text('provider_trans_id'),
    procReturnCode: text('proc_return_code'),
    failureReason: text('failure_reason'),
    callbackCount: integer('callback_count').notNull().default(0),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    refundNote: text('refund_note'),
    refundedById: uuid('refunded_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('payments_reference_uq').on(t.reference),
    index('payments_payable_idx').on(t.payableType, t.payableId),
    index('payments_status_expires_idx').on(t.status, t.expiresAt),
    check('payments_amount_positive', sql`${t.amountCents} > 0`),
    ...reglesDe('payments'),
  ],
);

/** Journal de tout ce que la banque envoie (rappels, retours navigateur), sans le hash ni aucun secret. */
export const paymentEvents = pgTable(
  'payment_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'cascade' }),
    reference: text('reference'),
    source: text('source').notNull(), // init | callback | return_ok | return_fail | expire | refund
    hashValid: boolean('hash_valid'),
    outcome: text('outcome').notNull(),
    payload: jsonb('payload').$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('payment_events_payment_idx').on(t.paymentId, t.createdAt)],
);

/** Achat d'un pack de crédits payé en ligne (objet payable « credit_pack »). */
export const creditPackOrders = pgTable(
  'credit_pack_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    packKey: text('pack_key').notNull(),
    label: text('label').notNull(),
    credits: integer('credits').notNull(),
    priceCents: integer('price_cents').notNull(),
    status: text('status').notNull().default('pending'), // pending | paid | cancelled | refunded
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('credit_pack_orders_user_idx').on(t.userId, t.createdAt), ...reglesDe('credit_pack_orders')],
);
