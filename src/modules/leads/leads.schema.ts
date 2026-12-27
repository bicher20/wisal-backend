import { z } from 'zod';
import { cabinetProjectField, partnerShareFields } from '../consents/consents.schema.js';
import { listLabels, textOf } from '../content/content.service.js';
import { email, moroccanPhone } from '../auth/auth.schema.js';

// Constantes sans import (lues aussi par le dictionnaire : évite l'import circulaire content.registry ↔ schémas).
export { LEAD_TYPE_LABELS } from './leads.constants.js';

export const RUBRICS = [
  'immo', 'transfer', 'finance', 'equip', 'career', 'academy',
  'design', 'build', 'supply', 'campus', 'lab', 'media',
] as const;
export type Rubric = (typeof RUBRICS)[number];

/** Rubriques d'un lead : les rubriques publiques + « account » (demandes liées au compte, ex. crédits). */
export const LEAD_RUBRICS = [...RUBRICS, 'account'] as const;
export type LeadRubric = (typeof LEAD_RUBRICS)[number];

/** Libellés par défaut (identiques au menu du site) ; « Compte » n'est pas une rubrique du site. */
// @dictionnaire rubriques (« Compte » : espace.demandes.rubrique_compte)
const RUBRIC_LABELS_DEFAULT: Record<LeadRubric, string> = {
  account: 'Compte',
  immo: 'Immobilier', transfer: 'Cession de cabinets', finance: 'Financement', equip: 'Équipement', career: 'Emploi', academy: 'Formation',
  design: 'Aménagement', build: 'Travaux', supply: 'Fournitures', campus: 'Campus', lab: 'Laboratoires', media: 'Actualités',
};

/**
 * Nom des rubriques côté API (CRM, e-mails, notifications) : celui de la liste « rubriques » du dictionnaire
 * (Libellés et listes > Rubriques), lu à chaque accès ; valeur par défaut ci-dessus si la liste n'est pas modifiée.
 */
export const RUBRIC_LABELS: Readonly<Record<LeadRubric, string>> = new Proxy(RUBRIC_LABELS_DEFAULT, {
  get: (base, k) => (k === 'account' ? textOf('espace.demandes.rubrique_compte') : typeof k === 'string' && k in base ? listLabels('rubriques', base)[k as LeadRubric] : Reflect.get(base, k)),
  ownKeys: (base) => Reflect.ownKeys(base),
  getOwnPropertyDescriptor: (base, k) => (typeof k === 'string' && k in base ? { value: k === 'account' ? textOf('espace.demandes.rubrique_compte') : listLabels('rubriques', base)[k as LeadRubric], enumerable: true, configurable: true, writable: false } : undefined),
});

/** Provenance du lead (UTM, page d'arrivée, référent) : enregistrée sur chaque demande. */
export const sourceSchema = z
  .strictObject({
    utmSource: z.string().max(100).optional(),
    utmMedium: z.string().max(100).optional(),
    utmCampaign: z.string().max(150).optional(),
    utmContent: z.string().max(150).optional(),
    utmTerm: z.string().max(150).optional(),
    landingPage: z.string().max(500).optional(),
    referrer: z.string().max(500).optional(),
  })
  .default({});

export const createLeadSchema = z.strictObject({
  rubric: z.enum(RUBRICS),
  type: z.string().trim().regex(/^[a-z_]{3,40}$/),
  subjectType: z.string().trim().regex(/^[a-z_]{3,40}$/).optional(),
  subjectId: z.string().trim().max(100).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  message: z.string().trim().max(3000).optional(),
  data: z.record(z.string(), z.unknown()).default({}),
  source: sourceSchema,
  /** Consentement explicite au partage avec les partenaires de Wisal (horodaté). */
  partnerConsent: z.boolean().default(false),
  ...partnerShareFields,
  ...cabinetProjectField,
});
export type CreateLeadInput = z.infer<typeof createLeadSchema>;

/** Compte connecté qui cède son cabinet : `organizationId`, au nom de qui (une structure qu'il administre, ou `null` : en son nom). Absent : ancien site. */
export const accountLeadSchema = createLeadSchema
  .extend({ organizationId: z.uuid().nullable().optional() })
  .refine((v) => v.organizationId === undefined || v.type === 'cession_cabinet', { path: ['organizationId'], message: 'Ce champ ne concerne que la cession d’un cabinet.' });

/** Types de demande ouverts aux visiteurs sans compte via POST /api/leads (rubrique imposée). */
export const GUEST_LEAD_TYPES = { cession_cabinet: 'transfer' } as const satisfies Record<string, Rubric>;

/** Demande sans compte : coordonnées obligatoires ; `website` est un champ piège invisible (anti-robots). */
export const guestLeadSchema = createLeadSchema
  .extend({
    name: z.string().trim().min(2, 'Indiquez votre nom.').max(120),
    email,
    phone: moroccanPhone,
    website: z.string().max(200).optional(),
  })
  .refine((v) => (GUEST_LEAD_TYPES as Record<string, string>)[v.type] === v.rubric, { path: ['type'], message: 'Ce type de demande nécessite un compte.' });

/** Intitulés lisibles des demandes (espace personnel). */

export const adminListQuery = z.object({
  stage: z.string().max(40).optional(),
  rubric: z.enum(LEAD_RUBRICS).optional(),
  assignee: z.union([z.uuid(), z.literal('none'), z.literal('me')]).optional(),
  overdue: z.stringbool().optional(),
  q: z.string().trim().max(100).optional(),
  /** Étiquette interne du CRM. */
  label: z.uuid().optional(),
  /** Rappel daté d'une demande ouverte : échu ou à venir. */
  followUp: z.enum(['due', 'planned']).optional(),
  priority: z.coerce.number().int().min(0).max(1).optional(),
  /** Tri : création (défaut) ou délai de première réponse en heures ouvrées, leads sans réponse en dernier (22/12/2026). */
  sort: z.enum(['created_desc', 'first_response_asc', 'first_response_desc']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const stageChangeSchema = z.strictObject({
  stage: z.string().trim().max(40),
  /** Étape « Transmis au partenaire » : à qui. Facultatif si le client n'en a accepté qu'un. */
  partnerId: z.uuid().optional(),
  /** Étape affichée au moment du geste : 409 STAGE_CHANGED si elle a changé entre-temps. */
  seenStage: z.string().trim().max(40).optional(),
  lostReason: z.string().trim().max(40).optional(),
  note: z.string().trim().max(3000).optional(),
});

export const assignSchema = z.strictObject({
  assigneeId: z.uuid().nullable(),
  /** Responsable affiché au moment du geste : 409 ASSIGNEE_CHANGED s'il a changé entre-temps. Facultatif. */
  seenAssigneeId: z.uuid().nullable().optional(),
});

/** Rappel daté ; `at` nul le retire, note absente : inchangée. */
export const followUpSchema = z.strictObject({
  at: z.coerce.date().nullable(),
  note: z.string().trim().max(500).nullable().optional(),
  /** Rappel affiché au moment du geste (nul : aucun) : 409 FOLLOW_UP_CHANGED s'il a changé entre-temps. Facultatif. */
  seenAt: z.coerce.date().nullable().optional(),
});
/** Proposition retenue par un client sans compte ; `note` : comment il l'a dit (appel, e-mail…). */
export const projectChoiceSchema = z.strictObject({ forwardId: z.uuid(), note: z.string().trim().min(3, 'Précisez comment le client a donné son choix.').max(1000) });
export const prioritySchema = z.strictObject({ priority: z.union([z.literal(0), z.literal(1)]) });

export const activitySchema = z.strictObject({
  type: z.enum(['note', 'call', 'email', 'whatsapp', 'transferred_to_partner']),
  body: z.string().trim().min(1).max(5000),
  /** Transmission : à quel partenaire. Facultatif si le client n'en a accepté qu'un. */
  partnerId: z.uuid().optional(),
});

/** Période des statistiques (défaut : 30 derniers jours). */
export const statsQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export const stageUpsertSchema = z.strictObject({
  key: z.string().trim().regex(/^[a-z_]{2,40}$/),
  label: z.string().trim().min(2).max(60),
  position: z.number().int().min(0).max(1000),
  kind: z.enum(['open', 'won', 'lost']).default('open'),
  countsAsContact: z.boolean().default(false),
  active: z.boolean().default(true),
});

export type StageInput = z.infer<typeof stageUpsertSchema>;

export const lostReasonUpsertSchema = z.strictObject({
  key: z.string().trim().regex(/^[a-z_]{2,40}$/),
  label: z.string().trim().min(2).max(80),
  excludeFromConversion: z.boolean().default(false),
  recontactAfterDays: z.number().int().min(1).max(730).nullable().default(null),
  active: z.boolean().default(true),
});

const routingFields = {
  rubric: z.enum(LEAD_RUBRICS),
  city: z.string().trim().min(2).max(80).nullable(),
  assigneeIds: z.array(z.uuid()).min(1).max(50),
  priority: z.number().int().min(0).max(1000),
  active: z.boolean(),
};
export const routingRuleSchema = z.strictObject({
  ...routingFields,
  city: routingFields.city.default(null),
  priority: routingFields.priority.default(100),
  active: routingFields.active.default(true),
});
/** Modification partielle : aucun champ absent n'est réinitialisé. */
export const routingRulePatchSchema = z.strictObject(routingFields).partial();
