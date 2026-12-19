/**
 * Automatisations (#55) : règles réglables par l'équipe Wisal, journal des déclenchements (idempotence, plafonds,
 * statistiques), préférences de notification des utilisateurs, pré-tri des annonces et brouillons de newsletter.
 * Le catalogue des règles (logique, valeurs par défaut) est dans src/modules/automations/automations.catalog.ts :
 * une ligne de `automation_rules` n'existe que si l'équipe a modifié la règle.
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { listings, users } from '../schema.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Réglages d'une règle modifiés par l'équipe (sinon valeurs par défaut du catalogue). */
export const automationRules = pgTable(
  'automation_rules',
  {
    key: text('key').primaryKey(),
    enabled: boolean('enabled').notNull(),
    /** email | bell | both | none (action seule, ex. répartition des leads). */
    channel: text('channel').notNull(),
    /** Délais, seuils et cibles propres à la règle (validés par le schéma du catalogue). */
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    /** Texte de la notification dans l'espace (cloche) ; null = texte par défaut. Variables {{nom}}. */
    bellTitle: text('bell_title'),
    bellBody: text('bell_body'),
    updatedById: uuid('updated_by_id').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updatedAt(),
  },
  (t) => [check('automation_rules_channel_chk', sql`${t.channel} in ('email', 'bell', 'both', 'none')`)],
);

/**
 * Un déclenchement d'une règle pour un « sujet » (lead, panier, annonce, paiement…).
 * Unicité (règle, sujet) : jamais deux relances pour le même sujet, même si le worker redémarre en pleine tâche.
 * status : sent (au moins un canal parti), action (règle sans message, ex. attribution), skipped_pref (préférences),
 * skipped_cap (plafond hebdomadaire), skipped_channel (aucun canal possible : e-mail réservé au mode Pro, etc.).
 */
export const automationSends = pgTable(
  'automation_sends',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleKey: text('rule_key').notNull(),
    subjectKey: text('subject_key').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status').notNull(),
    emailed: boolean('emailed').notNull().default(false),
    belled: boolean('belled').notNull().default(false),
    /** Compte dans le plafond hebdomadaire par utilisateur. */
    capped: boolean('capped').notNull().default(false),
    emailDeliveryId: uuid('email_delivery_id'),
    /** Action attendue réalisée ensuite (lead traité, commande passée, annonce renouvelée…). */
    convertedAt: timestamp('converted_at', { withTimezone: true }),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('automation_sends_rule_subject_uq').on(t.ruleKey, t.subjectKey),
    index('automation_sends_rule_created_idx').on(t.ruleKey, t.createdAt),
    index('automation_sends_user_created_idx').on(t.userId, t.createdAt),
    check('automation_sends_status_chk', sql`${t.status} in ('sent', 'action', 'skipped_pref', 'skipped_cap', 'skipped_channel')`),
  ],
);

/** Réglages globaux des automatisations (garde-fous, mots interdits…) : une ligne par clé. */
export const automationSettings = pgTable('automation_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedById: uuid('updated_by_id').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: updatedAt(),
});

/**
 * Préférences de notification d'un utilisateur, par catégorie et par canal (seuls les choix différents du défaut
 * sont stockés). Les messages liés au compte (codes, commandes, reçus) ne sont pas réglables.
 */
export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    email: boolean('email').notNull(),
    inApp: boolean('in_app').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.category] })],
);

/** Pré-tri automatique d'une annonce soumise : score (plus haut = à regarder en premier) et motifs. */
export const listingPrescreens = pgTable(
  'listing_prescreens',
  {
    listingId: uuid('listing_id')
      .primaryKey()
      .references(() => listings.id, { onDelete: 'cascade' }),
    score: integer('score').notNull(),
    /** [{ code: 'duplicate' | 'contact_in_text' | 'banned_word', detail }] */
    flags: jsonb('flags').$type<{ code: string; detail: string }[]>().notNull().default([]),
    /** Date de modification de l'annonce analysée : une annonce modifiée est analysée à nouveau. */
    listingUpdatedAt: timestamp('listing_updated_at', { withTimezone: true }).notNull(),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('listing_prescreens_score_idx').on(t.score)],
);

/** Newsletter mensuelle : brouillon préparé automatiquement, relu et validé par l'équipe avant envoi. */
export const newsletterDrafts = pgTable(
  'newsletter_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Mois couvert (AAAA-MM) : un seul brouillon automatique par mois. */
    period: text('period').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    /** draft → approved (validé, part dès que le mode Pro le permet) → sent ; ou discarded. */
    status: text('status').notNull().default('draft'),
    approvedById: uuid('approved_by_id').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    recipients: integer('recipients').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('newsletter_drafts_period_uq').on(t.period), check('newsletter_drafts_status_chk', sql`${t.status} in ('draft', 'approved', 'sent', 'discarded')`)],
);
