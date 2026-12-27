import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  pgView,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { reglesDe } from './durcissement.js';
import { geographyPoint } from './geo-types.js';
import { searchText, searchVector } from './search-types.js';
import { photoOrigine } from './origine.js';
import { taxonomyTerms } from './schema/taxonomy.js';
import { neighborhoods } from './schema/geo.js';
import { cabinetProjects } from './schema/projets.js';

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
  'designbuild_pro', // architecte / entreprise de travaux (Aménagement, Travaux) : profil pro créé après l'inscription
]);

export const verificationStatus = pgEnum('verification_status', ['pending', 'approved', 'rejected']);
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
    /** Double authentification (TOTP) : secret chiffré, activée pour l'équipe Wisal. */
    totpSecretEnc: text('totp_secret_enc'),
    totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true }),
    totpLastCounter: integer('totp_last_counter'),
    /** Praticien vérifié par l'équipe Wisal (numéro d'inscription à l'Ordre ou justificatif). */
    professionalVerification: verificationStatus('professional_verification'),
    professionalNumber: text('professional_number'),
    professionalVerifiedAt: timestamp('professional_verified_at', { withTimezone: true }),
    deletionRequestedAt: timestamp('deletion_requested_at', { withTimezone: true }),
    /** Identifiant Google (connexion « Continuer avec Google »). */
    googleSub: text('google_sub'),
    /** Acceptation des CGU et de la politique de confidentialité, enregistrée à la création du compte (mention sous le bouton). */
    termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
    /** Versions acceptées, ex. « conditions:v3;confidentialite:v2 » (« brouillon » tant que le texte n'est pas publié). */
    termsVersion: text('terms_version'),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('users_email_uq').on(sql`lower(${t.email})`),
    uniqueIndex('users_referral_code_uq').on(t.referralCode),
    uniqueIndex('users_google_sub_uq').on(t.googleSub).where(sql`${t.googleSub} is not null`),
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
    /** Double authentification validée pour cette session (exigée pour l'admin). */
    mfaVerifiedAt: timestamp('mfa_verified_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('sessions_refresh_hash_uq').on(t.refreshTokenHash),
    index('sessions_user_idx').on(t.userId),
    index('sessions_family_idx').on(t.familyId),
  ],
);

/** Appareils de confiance : pas de code email à la connexion depuis un appareil déjà validé. */
export const trustedDevices = pgTable(
  'trusted_devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex('trusted_devices_token_uq').on(t.tokenHash), index('trusted_devices_user_idx').on(t.userId)],
);

/** Codes de secours de la double authentification (hachés, usage unique). */
export const recoveryCodes = pgTable(
  'recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('recovery_codes_user_idx').on(t.userId)],
);

export const otpPurpose = pgEnum('otp_purpose', ['verify_email', 'reset_password', 'login', 'login_code']);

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
  'design_firm', // architecte / agence de conception (Wisal Design)
  'contractor', // entreprise de travaux (Wisal Build)
]);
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
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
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
  // La clé commence par la personne : sans cet index, lire les membres d'UNE structure parcourt toute la table
  (t) => [primaryKey({ columns: [t.userId, t.organizationId] }), index('memberships_organization_idx').on(t.organizationId)],
);

// ---------------------------------------------------------------- Crédits

export const creditReason = pgEnum('credit_reason', [
  'welcome',
  'referral_sponsor',
  'referral_referee',
  'purchase',
  'admin_adjustment',
  'spend',
  'refund',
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
    /** Canal de la demande quand l'équipe attribue des crédits (téléphone, email, chat, virement, geste commercial). */
    channel: text('channel'),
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
    /** Essais arrêtés par une panne (OpenFGA injoignable) : sans limite, jamais comptés dans `attempts`. */
    outages: integer('outages').notNull().default(0),
    /** Remis en attente par l'équipe : le retard se mesure depuis cette date. */
    requeuedAt: timestamp('requeued_at', { withTimezone: true }),
    /** Échec définitif : dernier signalement à l'équipe, puis acquittement (scripts/outbox.ts). */
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgedById: uuid('acknowledged_by_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('outbox_pending_idx').on(t.status, t.availableAt),
    // « Ce droit est-il changé par un message plus récent ? » (outbox.processor.ts) ; sans liste d'attente : elle serait relue à chaque message
    index('outbox_payload_gin').using('gin', t.payload.op('jsonb_path_ops')).with({ fastupdate: false }),
  ],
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
  /** Demandes liées au compte lui-même (crédits…) : pas une rubrique publique. */
  'account',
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
    /** Compte du demandeur ; vide pour un visiteur sans compte (rattaché à son inscription avec le même email). */
    requesterId: uuid('requester_id').references(() => users.id),
    /** Coordonnées saisies par un visiteur sans compte (ou par un utilisateur reconnu à son email). */
    guestName: text('guest_name'),
    guestEmail: text('guest_email'),
    guestPhone: text('guest_phone'),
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
    /**
     * Relance programmée d'un lead perdu (motif avec « Relancer après N jours ») : J+N à la perte, effacée à tout
     * changement d'étape. Le balayage `leads-recontact` rouvre le lead à l'échéance (décision du 22/12/2026).
     */
    recontactAt: timestamp('recontact_at', { withTimezone: true }),
    /** Rappel posé par l'équipe sur une demande ouverte (« rappeler jeudi ») : notifié une fois au responsable, puis `followUpNotifiedAt`. */
    followUpAt: timestamp('follow_up_at', { withTimezone: true }),
    followUpNote: text('follow_up_note'),
    followUpNotifiedAt: timestamp('follow_up_notified_at', { withTimezone: true }),
    /** Priorité choisie par l'équipe : 1 haute, 0 normale. */
    priority: integer('priority').notNull().default(0),
    /** Projet de cabinet auquel le demandeur a rattaché cette demande (jamais d'office : voir schema/projets.ts). */
    cabinetProjectId: uuid('cabinet_project_id').references((): AnyPgColumn => cabinetProjects.id, { onDelete: 'set null' }),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('leads_cabinet_project_idx').on(t.cabinetProjectId).where(sql`${t.cabinetProjectId} is not null`),
    index('leads_follow_up_idx').on(t.followUpAt).where(sql`${t.followUpAt} is not null`),
    index('leads_recontact_idx').on(t.recontactAt).where(sql`${t.recontactAt} is not null`),
    uniqueIndex('leads_reference_uq').on(t.reference),
    index('leads_stage_idx').on(t.stageId),
    index('leads_assignee_idx').on(t.assigneeId),
    index('leads_requester_idx').on(t.requesterId),
    index('leads_guest_email_idx').on(t.guestEmail),
    check('leads_requester_or_guest_ck', sql`${t.requesterId} is not null or ${t.guestEmail} is not null`),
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
  /** Relance d'un lead perdu arrivée à échéance : le lead revient à l'étape « Contacté ». */
  'recontact_due',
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
    // Heure de la ligne, pas celle de la transaction : sinon « créée » et ses notes sont à égalité et l'historique s'affiche dans le désordre
    createdAt: createdAt().$defaultFn(() => sql`clock_timestamp()`),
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

// ---------------------------------------------------------------- Annonces (toutes rubriques)

export const listingStatus = pgEnum('listing_status', ['draft', 'pending_review', 'published', 'rejected', 'expired', 'archived']);
export const contactMode = pgEnum('contact_mode', ['wisal', 'direct']);

/**
 * Annonce générique : Immo, Transfer, Equip (occasion), Career… Les champs propres à chaque
 * rubrique sont dans `details`, validés par le schéma Zod de la rubrique.
 */
export const listings = pgTable(
  'listings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rubric: rubric('rubric').notNull(),
    /** Type de transaction (location, vente, cession de bail, temps partiel…). */
    transaction: text('transaction').notNull(),
    /** Type de bien ou d'objet. */
    category: text('category').notNull(),
    status: listingStatus('status').notNull().default('draft'),
    title: text('title').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull(),
    city: text('city').notNull(),
    district: text('district'),
    /** Position approximative (arrondie) : l'adresse exacte n'est jamais publiée. */
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    /**
     * Colonnes générées par PostgreSQL depuis lat/lng (toujours synchronisées, jamais écrites par l'application) :
     * position exacte (affectation au quartier) et position arrondie à ~500 m (seule utilisée par les recherches publiques).
     */
    location: geographyPoint('location').generatedAlwaysAs(
      sql`CASE WHEN lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180 THEN (ST_SetSRID(ST_MakePoint(lng, lat), 4326))::geography END`,
    ),
    locationPublic: geographyPoint('location_public').generatedAlwaysAs(
      sql`CASE WHEN lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180 THEN (ST_SetSRID(ST_MakePoint(round(lng * 200) / 200, round(lat * 200) / 200), 4326))::geography END`,
    ),
    /** Qualité de la position : missing, invalid (hors bornes), outside_morocco, ok. */
    locationFlag: text('location_flag').generatedAlwaysAs(
      sql`CASE WHEN lat IS NULL OR lng IS NULL THEN 'missing' WHEN lat NOT BETWEEN -90 AND 90 OR lng NOT BETWEEN -180 AND 180 THEN 'invalid' WHEN lat NOT BETWEEN 20 AND 36.5 OR lng NOT BETWEEN -17.5 AND -0.9 THEN 'outside_morocco' ELSE 'ok' END`,
    ),
    /** Quartier calculé par la base (déclencheur + recalcul par lot). */
    neighborhoodId: uuid('neighborhood_id').references(() => neighborhoods.id, { onDelete: 'set null' }),
    /** Identifiant de lieu Google (seule donnée Google conservable selon ses conditions). */
    placeId: text('place_id'),
    /** Origine de la position : « pin_confirmed » = épingle posée et confirmée par l'annonceur. */
    locationSource: text('location_source'),
    addressPrivate: text('address_private'),
    price: bigint('price', { mode: 'number' }),
    priceUnit: text('price_unit'),
    surfaceM2: integer('surface_m2'),
    details: jsonb('details').notNull().default({}),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    organizationId: uuid('organization_id').references(() => organizations.id),
    /**
     * En attente d'une décision de l'équipe après le départ de son auteur (R3) : ni lui ni la structure n'y accèdent. La structure
     * d'origine est gardée à part, le temps de trancher.
     */
    heldAt: timestamp('held_at', { withTimezone: true }),
    heldOrganizationId: uuid('held_organization_id').references(() => organizations.id, { onDelete: 'set null' }),
    contactMode: contactMode('contact_mode').notNull().default('wisal'),
    featuredUntil: timestamp('featured_until', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    expiryReminderAt: timestamp('expiry_reminder_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    moderatedById: uuid('moderated_by_id'),
    viewsCount: integer('views_count').notNull().default(0),
    contactsCount: integer('contacts_count').notNull().default(0),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    /**
     * Recherche (L8) : document plein texte pondéré (titre A, quartier et ville B, description C), français sans accents,
     * et texte normalisé (titre, quartier, ville) pour les trigrammes (fautes de frappe, suggestions). Générés par la base.
     */
    searchVector: searchVector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('french', wisal_unaccent(title)), 'A') || setweight(to_tsvector('french', wisal_unaccent(coalesce(district, '') || ' ' || city)), 'B') || setweight(to_tsvector('french', wisal_unaccent(description)), 'C')`,
    ),
    searchText: searchText('search_text').generatedAlwaysAs(sql`wisal_unaccent(lower(title || ' ' || coalesce(district, '') || ' ' || city))`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('listings_slug_uq').on(t.slug),
    index('listings_search_vector_gin').using('gin', t.searchVector),
    index('listings_search_text_trgm').using('gin', t.searchText.op('gin_trgm_ops')),
    index('listings_search_idx').on(t.rubric, t.status, t.city),
    // Filtre par ville, le plus courant : la recherche compare lower(city)
    index('listings_ville_idx').on(t.rubric, sql`lower(${t.city})`, t.publishedAt.desc().nullsFirst(), t.id.desc().nullsFirst()).where(sql`${t.status} = 'published'`),
    index('listings_owner_idx').on(t.ownerId),
    index('listings_published_idx').on(t.publishedAt),
    index('listings_price_idx').on(t.price),
    index('listings_location_gist').using('gist', t.location),
    index('listings_location_public_gist').using('gist', t.locationPublic),
    index('listings_neighborhood_idx').on(t.neighborhoodId),
    ...reglesDe('listings'),
  ],
);

export const listingPhotos = pgTable(
  'listing_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    /** Clé de stockage sans suffixe : <clé>-lg.webp et <clé>-sm.webp (+ variantes, voir `variants`). */
    storageKey: text('storage_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    position: integer('position').notNull().default(0),
    /**
     * Variantes de largeur écrites (22/12/2026) : <clé>-w480.webp/.avif, -w960…, -lg.avif. Null : photo antérieure
     * (seulement -lg et -sm), complétée à la demande par scripts/images-variantes.ts.
     */
    variants: jsonb('variants').$type<{ widths: number[]; avif: boolean }>(),
    /** Origine de l'image : voir src/db/origine.ts. */
    origine: photoOrigine('origine').notNull().default('photo'),
    createdAt: createdAt(),
  },
  (t) => [index('listing_photos_listing_idx').on(t.listingId, t.position)],
);

export const favorites = pgTable(
  'favorites',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.listingId] })],
);

export const reportStatus = pgEnum('report_status', ['open', 'resolved', 'dismissed']);

/** Signalements (annonce frauduleuse, contenu inapproprié…), traités par les modérateurs. */
export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
    reason: text('reason').notNull(),
    details: text('details'),
    status: reportStatus('status').notNull().default('open'),
    resolvedById: uuid('resolved_by_id'),
    createdAt: createdAt(),
  },
  (t) => [index('reports_status_idx').on(t.status, t.createdAt)],
);

export type Listing = typeof listings.$inferSelect;

// ---------------------------------------------------------------- Transfer : accès aux dossiers et data room

export const accessRequestStatus = pgEnum('access_request_status', ['requested', 'prequalified', 'approved', 'declined']);

/** Demande d'accès au dossier d'une cession : NDA accepté, pré-qualification Wisal, validation du cédant. */
export const accessRequests = pgTable(
  'access_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    buyerId: uuid('buyer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: accessRequestStatus('status').notNull().default('requested'),
    message: text('message'),
    ndaVersion: text('nda_version').notNull(),
    ndaAcceptedAt: timestamp('nda_accepted_at', { withTimezone: true }).notNull(),
    ndaIp: text('nda_ip'),
    ndaUserAgent: text('nda_user_agent'),
    leadId: uuid('lead_id').references(() => leads.id),
    decidedById: uuid('decided_by_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    /** Pré-qualification par l'équipe ; `decidedAt` est écrasée ensuite. Vide pour une demande antérieure au 24/12/2026. */
    prequalifiedAt: timestamp('prequalified_at', { withTimezone: true }),
    /** Accès ouvert puis fermé : distingue une fermeture d'un refus, le statut restant « declined ». */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /**
     * Accord du repreneur pour que ce cédant voie son nom et son message : date, version du texte affiché, retrait.
     * Vide : demande antérieure au 27/12/2026 ou accord refusé, le cédant ne voit alors ni nom ni message.
     */
    shareConsentAt: timestamp('share_consent_at', { withTimezone: true }),
    shareConsentVersion: text('share_consent_version'),
    shareWithdrawnAt: timestamp('share_withdrawn_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('access_requests_listing_buyer_uq').on(t.listingId, t.buyerId), index('access_requests_status_idx').on(t.status)],
);

export const scanStatus = pgEnum('scan_status', ['pending', 'clean', 'infected', 'skipped']);

/** Document privé (data room, pièces de vérification, CV…). Jamais servi directement : lien signé après contrôle des droits. */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Contexte : data room d'une annonce, organisation, utilisateur. */
    contextType: text('context_type').notNull(),
    contextId: uuid('context_id').notNull(),
    storageKey: text('storage_key').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    /** Empreinte SHA-256 du fichier ENVOYÉ (avant optimisation) : sert au dédoublonnage d'un même fichier renvoyé. */
    sha256: text('sha256').notNull(),
    /** Poids sur disque (après optimisation ou compression) ; null pour les documents d'avant le stockage léger (= sizeBytes). */
    storedBytes: integer('stored_bytes'),
    /** Poids du fichier envoyé, avant optimisation (statistiques de gain). */
    originalBytes: integer('original_bytes'),
    /** Encodage sur disque : identity, ou br (empreintes 3D compressées sans perte, décompressées au téléchargement). */
    encoding: text('encoding').notNull().default('identity'),
    scanStatus: scanStatus('scan_status').notNull().default('pending'),
    uploadedById: uuid('uploaded_by_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('documents_context_idx').on(t.contextType, t.contextId), index('documents_sha256_idx').on(t.sha256), index('documents_storage_key_idx').on(t.storageKey), index('documents_uploader_idx').on(t.uploadedById, t.createdAt)],
);

/** Journal des consultations de documents (qui a téléchargé quoi, quand). */
export const documentAccessLogs = pgTable(
  'document_access_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [index('document_access_document_idx').on(t.documentId, t.createdAt)],
);

// ---------------------------------------------------------------- Equip : catalogue

/** Catégories et sous-catégories (arbre à deux niveaux), gérées par l'équipe Wisal. */
/**
 * Catégories du catalogue Équipement : depuis le 19/12/2026 (#50) des termes de la taxonomie commune
 * (schéma `equip.category`, écran « Catégories »), mêmes identifiants. Vue en lecture seule aux noms de colonnes d'origine ;
 * écritures : module taxonomy. Le coefficient de prix est dans `taxonomy_terms.extra`.
 */
export const equipCategories = pgView('equip_categories', {
  id: uuid('id').notNull(),
  parentId: uuid('parent_id'),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  position: integer('position').notNull(),
  coefficient: doublePrecision('coefficient'),
  active: boolean('active').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
}).existing();

export const productCondition = pgEnum('product_condition', ['new', 'demo', 'refurbished', 'used']);
export const priceMode = pgEnum('price_mode', ['shown', 'from', 'quote']);
export const productStatus = pgEnum('product_status', ['draft', 'pending_review', 'published', 'rejected', 'archived']);
export const sellerType = pgEnum('seller_type', ['wisal', 'practitioner']);
export const productSource = pgEnum('product_source', ['wisal', 'all_medical_dental']);

export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sku: text('sku'),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => taxonomyTerms.id),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    brand: text('brand'),
    model: text('model'),
    description: text('description').notNull().default(''),
    /** Caractéristiques comparables : { « Puissance » : « 1 200 W », … }. */
    specs: jsonb('specs').notNull().default({}),
    condition: productCondition('condition').notNull().default('new'),
    warrantyMonths: integer('warranty_months'),
    priceMode: priceMode('price_mode').notNull().default('quote'),
    /** Prix de base en MAD (avant coefficient). */
    basePrice: bigint('base_price', { mode: 'number' }),
    coefficient: doublePrecision('coefficient'),
    services: text('services').array().notNull().default(sql`'{}'::text[]`),
    status: productStatus('status').notNull().default('draft'),
    sellerType: sellerType('seller_type').notNull().default('wisal'),
    sellerId: uuid('seller_id').references(() => users.id),
    verifiedByWisal: boolean('verified_by_wisal').notNull().default(false),
    rejectionReason: text('rejection_reason'),
    source: productSource('source').notNull().default('wisal'),
    externalId: text('external_id'),
    featured: boolean('featured').notNull().default(false),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    /** Recherche (L8) : nom, marque, modèle et description en minuscules sans accents, indexés par trigrammes. */
    searchText: searchText('search_text').generatedAlwaysAs(
      sql`wisal_unaccent(lower(name || ' ' || coalesce(brand, '') || ' ' || coalesce(model, '') || ' ' || description))`,
    ),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('products_slug_uq').on(t.slug),
    index('products_search_text_trgm').using('gin', t.searchText.op('gin_trgm_ops')),
    uniqueIndex('products_sku_uq').on(t.sku).where(sql`${t.sku} is not null`),
    index('products_catalog_idx').on(t.status, t.categoryId),
    index('products_seller_idx').on(t.sellerId),
  ],
);

export const productPhotos = pgTable(
  'product_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    position: integer('position').notNull().default(0),
    /** Origine de l'image : voir src/db/origine.ts. */
    origine: photoOrigine('origine').notNull().default('photo'),
    createdAt: createdAt(),
  },
  (t) => [index('product_photos_product_idx').on(t.productId, t.position)],
);

export type Product = typeof products.$inferSelect;

// ---------------------------------------------------------------- CMS

export const cmsPageType = pgEnum('cms_page_type', ['page', 'article', 'guide', 'faq', 'city', 'legal']);
export const cmsStatus = pgEnum('cms_status', ['draft', 'scheduled', 'published', 'archived']);
/** Langue d'une page : français par défaut, arabe (pages légales d'abord), anglais prévu. Une traduction = même type + même adresse, autre langue. */
export const cmsLocale = pgEnum('cms_locale', ['fr', 'ar', 'en']);

/** Contenu éditable par l'équipe Wisal : pages par blocs, articles, guides, FAQ, pages ville, textes légaux. */
export const cmsPages = pgTable(
  'cms_pages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: cmsPageType('type').notNull(),
    slug: text('slug').notNull(),
    locale: cmsLocale('locale').notNull().default('fr'),
    title: text('title').notNull(),
    excerpt: text('excerpt'),
    coverKey: text('cover_key'),
    rubric: rubric('rubric'),
    city: text('city'),
    blocks: jsonb('blocks').notNull().default([]),
    seo: jsonb('seo').notNull().default({}),
    status: cmsStatus('status').notNull().default('draft'),
    publishAt: timestamp('publish_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    /** Brouillon enregistré sans toucher au site (« Enregistrer le brouillon ») ; appliqué par « Publier ». */
    draft: jsonb('draft'),
    draftUpdatedAt: timestamp('draft_updated_at', { withTimezone: true }),
    draftUpdatedById: uuid('draft_updated_by_id'),
    authorId: uuid('author_id'),
    updatedById: uuid('updated_by_id'),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    /**
     * Recherche des Actualités (L8) : document plein texte pondéré (titre A, chapô B, blocs D), français sans accents,
     * et titre normalisé pour les trigrammes (fautes de frappe). Générés par la base.
     */
    searchVector: searchVector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('french', wisal_unaccent(title)), 'A') || setweight(to_tsvector('french', wisal_unaccent(coalesce(excerpt, ''))), 'B') || setweight(to_tsvector('french', wisal_unaccent(blocks::text)), 'D')`,
    ),
    searchText: searchText('search_text').generatedAlwaysAs(sql`wisal_unaccent(lower(title))`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('cms_pages_type_slug_locale_uq').on(t.type, t.slug, t.locale),
    index('cms_pages_status_idx').on(t.status, t.publishAt),
    index('cms_pages_search_vector_gin').using('gin', t.searchVector),
    index('cms_pages_search_text_trgm').using('gin', t.searchText.op('gin_trgm_ops')),
  ],
);

/** Historique : les 30 dernières versions de chaque page, restaurables. */
export const cmsPageVersions = pgTable(
  'cms_page_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pageId: uuid('page_id')
      .notNull()
      .references(() => cmsPages.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').notNull(),
    /** `published` : version appliquée au site ; `draft` : brouillon enregistré (historique conservé). */
    kind: text('kind').notNull().default('published'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('cms_versions_page_version_uq').on(t.pageId, t.version), index('cms_versions_slug_idx').on(sql`(${t.snapshot}->>'slug')`)],
);

/** Menus (en-tête, pied de page) et emails automatiques modifiables. */
export const cmsMenus = pgTable('cms_menus', {
  key: text('key').primaryKey(),
  items: jsonb('items').notNull().default([]),
  /** Faux tant qu'un menu créé en brouillon n'a jamais été publié (le site garde alors son menu par défaut). */
  isPublished: boolean('is_published').notNull().default(true),
  /** Brouillon du menu (non visible sur le site) ; appliqué par « Publier ». */
  draft: jsonb('draft'),
  draftUpdatedAt: timestamp('draft_updated_at', { withTimezone: true }),
  draftUpdatedById: uuid('draft_updated_by_id'),
  updatedById: uuid('updated_by_id'),
  updatedAt: updatedAt(),
});

export const emailTemplates = pgTable('email_templates', {
  key: text('key').primaryKey(),
  subject: text('subject').notNull(),
  /** Texte d'aperçu (après l'objet dans la boîte de réception) ; null = déduit du corps. */
  preheader: text('preheader'),
  body: text('body').notNull(),
  /** Texte du bouton ; null = modèle enregistré avant le lot 3 (lien éventuel dans le corps, pas de bouton ajouté). */
  buttonLabel: text('button_label'),
  updatedById: uuid('updated_by_id'),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------- Rôles personnalisés de l'équipe

/** Rôle créé depuis l'admin (ex. « Commercial Casablanca ») : un ensemble de relations sur la plateforme. */
export const staffRoles = pgTable(
  'staff_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    relations: text('relations').array().notNull(),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('staff_roles_key_uq').on(t.key)],
);

export const staffRoleMembers = pgTable(
  'staff_role_members',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => staffRoles.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.userId] })],
);

/** Relations directes de chaque membre de l'équipe sur la plateforme (miroir en base des tuples OpenFGA). */
export const staffGrants = pgTable(
  'staff_grants',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    relation: text('relation').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.relation] })],
);

// ---------------------------------------------------------------- Chat utilisateur ↔ équipe Wisal

export const conversationStatus = pgEnum('conversation_status', ['open', 'closed']);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subject: text('subject').notNull(),
    status: conversationStatus('status').notNull().default('open'),
    assigneeId: uuid('assignee_id').references(() => users.id),
    leadId: uuid('lead_id').references(() => leads.id),
    userUnread: integer('user_unread').notNull().default(0),
    staffUnread: integer('staff_unread').notNull().default(0),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index('conversations_user_idx').on(t.userId, t.lastMessageAt), index('conversations_staff_idx').on(t.status, t.assigneeId, t.lastMessageAt)],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').notNull(),
    fromStaff: boolean('from_staff').notNull(),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('messages_conversation_idx').on(t.conversationId, t.createdAt)],
);

// ---------------------------------------------------------------- Alertes, newsletter, publicité

export const alertFrequency = pgEnum('alert_frequency', ['daily', 'weekly']);

/** Recherche enregistrée : alerte email quand de nouvelles annonces correspondent. */
export const savedSearches = pgTable(
  'saved_searches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rubric: rubric('rubric').notNull(),
    name: text('name').notNull(),
    filters: jsonb('filters').notNull().default({}),
    frequency: alertFrequency('frequency').notNull().default('daily'),
    active: boolean('active').notNull().default(true),
    lastNotifiedAt: timestamp('last_notified_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index('saved_searches_user_idx').on(t.userId)],
);

export const subscriberStatus = pgEnum('subscriber_status', ['pending', 'confirmed', 'unsubscribed']);

/** Newsletter en double opt-in. */
export const newsletterSubscribers = pgTable(
  'newsletter_subscribers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    status: subscriberStatus('status').notNull().default('pending'),
    confirmTokenHash: text('confirm_token_hash'),
    source: text('source'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    unsubscribedAt: timestamp('unsubscribed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('newsletter_email_uq').on(sql`lower(${t.email})`)],
);

// ---------------------------------------------------------------- Accords par partenaire (A06-1) et invitations (A07-7)

/** Texte montré au moment d'un accord ou d'une information. En ajout seul : les textes du site changent, la preuve non. */
export const consentTexts = pgTable(
  'consent_texts',
  {
    /** Empreinte SHA-256 du type, de la langue et du texte. */
    version: text('version').primaryKey(),
    kind: text('kind').notNull(),
    locale: text('locale').notNull().default('fr'),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [check('consent_texts_kind_ck', sql`${t.kind} in ('partner_share', 'academy_contact')`)],
);

/** Partenaire nommé à qui une demande peut être transmise : banque ou fournisseur sans compte, ou structure du site. */
export const partners = pgTable(
  'partners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Nom montré au client. Une autre entité (rachat) est un autre partenaire : nouvel accord. */
    name: text('name').notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
    /** Formulaires où il est proposé. Vide : jamais proposé d'avance (professionnel choisi après la demande). */
    rubrics: rubric('rubrics').array().notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  // Un seul partenaire ACTIF par structure : renommée, elle en ouvre un autre et l'ancien garde ses accords (24/12/2026)
  (t) => [uniqueIndex('partners_organization_active_uq').on(t.organizationId).where(sql`${t.active}`), uniqueIndex('partners_name_uq').on(sql`lower(${t.name})`)],
);

/** Accord d'un demandeur pour UN partenaire. Le retrait date la ligne ; un nouvel accord en ajoute une autre. */
export const leadConsents = pgTable(
  'lead_consents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    partnerId: uuid('partner_id')
      .notNull()
      .references(() => partners.id, { onDelete: 'restrict' }),
    /** Nom montré ce jour-là. */
    partnerName: text('partner_name').notNull(),
    textVersion: text('text_version')
      .notNull()
      .references(() => consentTexts.version, { onDelete: 'restrict' }),
    origin: text('origin').notNull(),
    /** Compte ; vide pour un visiteur (identifié par la demande). */
    grantedById: uuid('granted_by_id').references(() => users.id, { onDelete: 'set null' }),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('lead_consents_active_uq').on(t.leadId, t.partnerId).where(sql`${t.withdrawnAt} is null`),
    index('lead_consents_partner_idx').on(t.partnerId),
    check('lead_consents_origin_ck', sql`${t.origin} in ('form', 'space', 'email_link')`),
    check('lead_consents_dates_ck', sql`${t.withdrawnAt} >= ${t.grantedAt}`),
  ],
);

/** Invitation à rejoindre une structure : à accepter, 7 jours, liée à l'adresse invitée. Le jeton n'est jamais stocké en clair. */
export const organizationInvitations = pgTable(
  'organization_invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: memberRole('role').notNull(),
    tokenHash: text('token_hash').notNull(),
    invitedById: uuid('invited_by_id').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }).notNull().defaultNow(),
    sendCount: integer('send_count').notNull().default(1),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('organization_invitations_token_uq').on(t.tokenHash),
    // Une invitation ouverte par adresse et par structure ; expirée, elle est renouvelée sur la même ligne
    uniqueIndex('organization_invitations_open_uq').on(t.organizationId, t.email).where(sql`${t.acceptedAt} is null and ${t.cancelledAt} is null`),
    index('organization_invitations_email_idx').on(t.email, t.lastSentAt),
    check('organization_invitations_email_ck', sql`${t.email} = lower(${t.email})`),
    check('organization_invitations_role_ck', sql`${t.role} <> 'owner'`),
    check('organization_invitations_sends_ck', sql`${t.sendCount} >= 1`),
    check('organization_invitations_end_ck', sql`${t.acceptedAt} is null or ${t.cancelledAt} is null`),
  ],
);

export type Partner = typeof partners.$inferSelect;
export type LeadConsent = typeof leadConsents.$inferSelect;
export type OrganizationInvitation = typeof organizationInvitations.$inferSelect;

/** Campagne publicitaire gérée par l'équipe Wisal, diffusée sur un emplacement du site. */
export const adCampaigns = pgTable(
  'ad_campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    advertiserName: text('advertiser_name').notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id),
    placement: text('placement').notNull(),
    title: text('title').notNull(),
    text: text('text'),
    imageKey: text('image_key'),
    href: text('href').notNull(),
    rubric: rubric('rubric'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    priority: integer('priority').notNull().default(0),
    active: boolean('active').notNull().default(true),
    impressions: integer('impressions').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('ad_campaigns_serving_idx').on(t.placement, t.active, t.startsAt, t.endsAt)],
);
export * from './schema/notif.js';
export * from './schema/career.js';

export * from './schema/academy.js';
export * from './schema/media.js';
export * from './schema/lab.js';

export * from './schema/geo.js';

export * from './schema/designbuild.js';
export * from './schema/projets.js';
export * from './schema/payments.js';
export * from './schema/supply.js';

export * from './schema/maps.js';
export * from './schema/tags.js';
export * from './schema/taxonomy.js';

export * from './schema/admin-content.js';
export * from './schema/emails.js';
export * from './schema/contenu.js';
export * from './schema/automations.js';
export * from './schema/visuels.js';
export * from './schema/envois.js';
export * from './origine.js';
