/**
 * Notifications de l'équipe Wisal (centre de notifications, journal des emails)
 * et mises en avant « À la une » des annonces (promotions, expositions).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { listings, users } from '../schema.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------- Notifications de l'équipe

/** Catégories de notifications de l'équipe, réglables indépendamment dans l'admin. */
export const teamNotificationCategory = pgEnum('team_notification_category', ['new_lead', 'overdue_callback', 'chat_message', 'daily_summary', 'map_quota', 'email_quota', 'weekly_report', 'backup_alert', 'moderation_queue', 'system_alert', 'payment_refund']);

/** Sort de l'email associé à un événement (l'événement est toujours conservé dans le centre de notifications). */
export const teamEmailOutcome = pgEnum('team_email_outcome', ['sent', 'skipped_disabled', 'skipped_no_recipients']);

/** Centre de notifications de l'équipe : chaque événement est conservé, même sans email envoyé. */
export const staffNotifications = pgTable(
  'staff_notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    category: teamNotificationCategory('category').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    /** Lien interne à l'admin (ex. /crm/leads/<id>). */
    link: text('link'),
    payload: jsonb('payload').notNull().default({}),
    emailOutcome: teamEmailOutcome('email_outcome').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('staff_notifications_created_idx').on(t.createdAt), index('staff_notifications_category_idx').on(t.category, t.createdAt)],
);

/** État de lecture par membre de l'équipe (un membre arrivé plus tard voit aussi l'historique). */
export const staffNotificationReads = pgTable(
  'staff_notification_reads',
  {
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => staffNotifications.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.notificationId, t.userId] })],
);

/**
 * queued : en file · deferred : reporté (plafond Resend, priorité) · sent : accepté par Resend ·
 * delivered / bounced / complained / delivery_failed : retour du webhook Resend · failed : échec définitif · suppressed : adresse en liste de suppression.
 */
export const emailDeliveryStatus = pgEnum('email_delivery_status', ['queued', 'sent', 'failed', 'deferred', 'delivered', 'bounced', 'complained', 'delivery_failed', 'suppressed']);

/**
 * Journal de TOUS les e-mails envoyés par la plateforme (décision #48) : chaque tentative met à jour la ligne.
 * Contenu conservé 30 jours pour le renvoi depuis l'admin, sauf pour les codes à usage unique (jamais stockés).
 */
export const emailDeliveries = pgTable(
  'email_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    category: teamNotificationCategory('category'),
    /** Type d'email (lead_alert, lead_sla, chat_team, daily_digest, team_test…). */
    template: text('template').notNull(),
    recipients: text('recipients').array().notNull(),
    subject: text('subject').notNull(),
    status: emailDeliveryStatus('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(1),
    providerId: text('provider_id'),
    lastError: text('last_error'),
    isTest: boolean('is_test').notNull().default(false),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    /** critical | business | engagement | marketing (src/shared/email/policy.ts). */
    priority: text('priority').notNull().default('business'),
    /** user | team : pied de page, désinscription, journal de l'équipe. */
    audience: text('audience').notNull().default('team'),
    deferredUntil: timestamp('deferred_until', { withTimezone: true }),
    /** Dernier événement du webhook Resend (email.delivered, email.bounced…). */
    lastEvent: text('last_event'),
    lastEventAt: timestamp('last_event_at', { withTimezone: true }),
    /** Contenu pour le renvoi ({ subject, html, text, headers }) ; nul pour les codes, purgé après 30 jours. */
    payload: jsonb('payload').$type<{ subject: string; html: string; text: string; headers?: Record<string, string> } | null>(),
    /** Ligne d'origine quand l'e-mail est un renvoi depuis l'admin. */
    resentFromId: uuid('resent_from_id'),
    /** Compte destinataire. Nul : visiteur, adresse de l'équipe ou invité ; ligne d'avant la migration 0061 : inconnu. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('email_deliveries_provider_idx').on(t.providerId), index('email_deliveries_created_idx').on(t.createdAt), index('email_deliveries_status_idx').on(t.status, t.createdAt), index('email_deliveries_category_idx').on(t.category, t.createdAt), index('email_deliveries_user_idx').on(t.userId)],
);

// ---------------------------------------------------------------- Mises en avant « À la une »

/** Sponsorisé (payant) ou Sélection Wisal (éditorial). */
export const promotionKind = pgEnum('promotion_kind', ['sponsored', 'editorial']);
export const promotionStatus = pgEnum('promotion_status', ['active', 'paused', 'ended']);

export const listingPromotions = pgTable(
  'listing_promotions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    kind: promotionKind('kind').notNull(),
    /** Poids dans la rotation (1 à 10). */
    priority: integer('priority').notNull().default(5),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull().defaultNow(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    status: promotionStatus('status').notNull().default('active'),
    /** Raison de la fin automatique (expiree, annonce_indisponible) ou manuelle. */
    endedReason: text('ended_reason'),
    note: text('note'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('listing_promotions_listing_idx').on(t.listingId),
    index('listing_promotions_live_idx').on(t.status, t.endsAt),
    check('listing_promotions_priority_check', sql`${t.priority} between 1 and 10`),
    check('listing_promotions_dates_check', sql`${t.endsAt} > ${t.startsAt}`),
  ],
);

/** Expositions agrégées par jour (aucune donnée sur les visiteurs). */
export const promotionExposures = pgTable(
  'promotion_exposures',
  {
    promotionId: uuid('promotion_id')
      .notNull()
      .references(() => listingPromotions.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    impressions: integer('impressions').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.promotionId, t.day] })],
);


/**
 * Achat en ligne d'une mise en avant « À la une » par l'annonceur (objet payable « promotion »).
 * Le paiement validé crée une promotion « Sponsorisée » ; la formule (durée, prix, priorité) est figée à la commande.
 */
export const promotionOrders = pgTable(
  'promotion_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    offerKey: text('offer_key').notNull(),
    label: text('label').notNull(),
    days: integer('days').notNull(),
    priority: integer('priority').notNull(),
    priceCents: integer('price_cents').notNull(),
    status: text('status').notNull().default('pending'), // pending | paid | cancelled
    promotionId: uuid('promotion_id').references(() => listingPromotions.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('promotion_orders_user_idx').on(t.userId, t.createdAt),
    index('promotion_orders_listing_idx').on(t.listingId),
    check('promotion_orders_price_pos', sql`${t.priceCents} > 0`),
    check('promotion_orders_days_pos', sql`${t.days} between 1 and 365`),
  ],
);
