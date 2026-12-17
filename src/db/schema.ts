import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------- Comptes

export const accountType = pgEnum('account_type', [
  'practitioner', // praticien / cabinet
  'agency', // agence immobilière
  'owner', // propriétaire d'un local
  'buyer', // repreneur
  'supplier', // fournisseur
  'lab', // laboratoire de prothèse
  'training_org', // organisme de formation
  'advertiser', // annonceur
  'candidate', // candidat (Career)
  'student', // étudiant (Campus)
]);

export const userKind = pgEnum('user_kind', ['customer', 'staff']);
export const userStatus = pgEnum('user_status', ['pending_email', 'active', 'disabled']);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    phone: text('phone').notNull(),
    kind: userKind('kind').notNull().default('customer'),
    accountType: accountType('account_type').notNull(),
    status: userStatus('status').notNull().default('pending_email'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    referralCode: text('referral_code').notNull(),
    referredById: uuid('referred_by_id'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('users_email_uq').on(sql`lower(${t.email})`),
    uniqueIndex('users_referral_code_uq').on(t.referralCode),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    refreshTokenHash: text('refresh_token_hash').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    replacedById: uuid('replaced_by_id'),
  },
  (t) => [
    uniqueIndex('sessions_refresh_hash_uq').on(t.refreshTokenHash),
    index('sessions_user_idx').on(t.userId),
    index('sessions_family_idx').on(t.familyId),
  ],
);

export const otpPurpose = pgEnum('otp_purpose', ['verify_email', 'reset_password']);

export const otpCodes = pgTable(
  'otp_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: otpPurpose('purpose').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('otp_user_purpose_idx').on(t.userId, t.purpose)],
);

// ---------------------------------------------------------------- Organisations

export const organizationType = pgEnum('organization_type', [
  'cabinet',
  'agency',
  'supplier',
  'lab',
  'training_org',
  'advertiser',
]);
export const verificationStatus = pgEnum('verification_status', ['pending', 'approved', 'rejected']);
export const memberRole = pgEnum('member_role', ['owner', 'admin', 'member']);

export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: organizationType('type').notNull(),
    name: text('name').notNull(),
    city: text('city'),
    verificationStatus: verificationStatus('verification_status').notNull().default('pending'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedById: uuid('verified_by_id'),
    rejectionReason: text('rejection_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('organizations_verification_idx').on(t.verificationStatus)],
);

export const memberships = pgTable(
  'memberships',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    role: memberRole('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.organizationId] })],
);

// ---------------------------------------------------------------- Crédits

export const creditReason = pgEnum('credit_reason', [
  'welcome',
  'referral_sponsor',
  'referral_referee',
  'purchase',
  'admin_adjustment',
  'spend',
]);

/** Grand livre des crédits : le solde est la somme des montants. Jamais de mise à jour, seulement des ajouts. */
export const creditTransactions = pgTable(
  'credit_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    amount: integer('amount').notNull(),
    reason: creditReason('reason').notNull(),
    referenceId: text('reference_id'),
    note: text('note'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('credit_tx_user_idx').on(t.userId),
    // Idempotence : un même événement ne crédite jamais deux fois
    uniqueIndex('credit_tx_idempotency_uq')
      .on(t.userId, t.reason, t.referenceId)
      .where(sql`${t.referenceId} is not null`),
  ],
);

// ---------------------------------------------------------------- Réglages, audit, outbox

/** Réglages modifiables par l'équipe Wisal depuis l'admin (crédits offerts, gratuité, modes de contact…). */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedById: uuid('updated_by_id'),
  updatedAt: updatedAt(),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorId: uuid('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    meta: jsonb('meta'),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_actor_idx').on(t.actorId),
    index('audit_target_idx').on(t.targetType, t.targetId),
    index('audit_created_idx').on(t.createdAt),
  ],
);

export const outboxStatus = pgEnum('outbox_status', ['pending', 'done', 'failed']);

/** Outbox transactionnelle : écrite dans la même transaction que l'objet métier, traitée par le worker. */
export const outbox = pgTable(
  'outbox',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    topic: text('topic').notNull(),
    payload: jsonb('payload').notNull(),
    status: outboxStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error'),
    createdAt: createdAt(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [index('outbox_pending_idx').on(t.status, t.availableAt)],
);

export type User = typeof users.$inferSelect;
export type Organization = typeof organizations.$inferSelect;

// ---------------------------------------------------------------- Leads et CRM

export const rubric = pgEnum('rubric', [
  'immo',
  'transfer',
  'finance',
  'equip',
  'career',
  'academy',
  'design',
  'build',
  'supply',
  'campus',
  'lab',
  'media',
]);

export const stageKind = pgEnum('stage_kind', ['open', 'won', 'lost']);

/** Étapes du pipeline : celles du système + celles ajoutées par l'équipe Wisal. */
export const leadStages = pgTable(
  'lead_stages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    position: integer('position').notNull(),
    kind: stageKind('kind').notNull().default('open'),
    /** Étape qui compte comme « premier contact effectué » (arrête le chrono SLA). */
    countsAsContact: boolean('counts_as_contact').notNull().default(false),
    isSystem: boolean('is_system').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('lead_stages_key_uq').on(t.key)],
);

/** Motifs de perte, avec leur impact défini par l'admin. */
export const leadLostReasons = pgTable(
  'lead_lost_reasons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    /** Exclu du taux de conversion (ex. doublon, spam). */
    excludeFromConversion: boolean('exclude_from_conversion').notNull().default(false),
    /** Relance automatique proposée après N jours (null = jamais). */
    recontactAfterDays: integer('recontact_after_days'),
    isSystem: boolean('is_system').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('lead_lost_reasons_key_uq').on(t.key)],
);

/** Règles d'attribution : par rubrique (et ville facultative), tour de rôle entre les commerciaux listés. */
export const leadRoutingRules = pgTable('lead_routing_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  rubric: rubric('rubric').notNull(),
  city: text('city'),
  assigneeIds: uuid('assignee_ids').array().notNull(),
  cursor: integer('cursor').notNull().default(0),
  priority: integer('priority').notNull().default(100),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reference: text('reference').notNull(),
    rubric: rubric('rubric').notNull(),
    /** Type de demande dans la rubrique (contact_annonce, demande_financement, devis…). */
    type: text('type').notNull(),
    requesterId: uuid('requester_id')
      .notNull()
      .references(() => users.id),
    subjectType: text('subject_type'),
    subjectId: text('subject_id'),
    city: text('city'),
    message: text('message'),
    data: jsonb('data').notNull().default({}),
    stageId: uuid('stage_id')
      .notNull()
      .references(() => leadStages.id),
    lostReasonId: uuid('lost_reason_id').references(() => leadLostReasons.id),
    assigneeId: uuid('assignee_id').references(() => users.id),
    source: jsonb('source').notNull().default({}),
    partnerConsentAt: timestamp('partner_consent_at', { withTimezone: true }),
    slaDueAt: timestamp('sla_due_at', { withTimezone: true }).notNull(),
    firstContactAt: timestamp('first_contact_at', { withTimezone: true }),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    invoicedAt: timestamp('invoiced_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('leads_reference_uq').on(t.reference),
    index('leads_stage_idx').on(t.stageId),
    index('leads_assignee_idx').on(t.assigneeId),
    index('leads_requester_idx').on(t.requesterId),
    index('leads_rubric_created_idx').on(t.rubric, t.createdAt),
    index('leads_sla_idx').on(t.slaDueAt),
  ],
);

export const leadEventType = pgEnum('lead_event_type', [
  'created',
  'stage_changed',
  'assigned',
  'note',
  'call',
  'email',
  'whatsapp',
  'transferred_to_partner',
  'sla_escalated',
  'invoiced',
]);

/** Historique d'un lead (timeline du CRM). */
export const leadEvents = pgTable(
  'lead_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    type: leadEventType('type').notNull(),
    actorId: uuid('actor_id'),
    body: text('body'),
    meta: jsonb('meta'),
    createdAt: createdAt(),
  },
  (t) => [index('lead_events_lead_idx').on(t.leadId, t.createdAt)],
);

// ---------------------------------------------------------------- Notifications dans l'application

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    link: text('link'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.createdAt)],
);

export type Lead = typeof leads.$inferSelect;
