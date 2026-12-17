import { z } from 'zod';

export const RUBRICS = [
  'immo', 'transfer', 'finance', 'equip', 'career', 'academy',
  'design', 'build', 'supply', 'campus', 'lab', 'media',
] as const;
export type Rubric = (typeof RUBRICS)[number];

export const RUBRIC_LABELS: Record<Rubric, string> = {
  immo: 'Immo', transfer: 'Transfer', finance: 'Finance', equip: 'Equip', career: 'Career', academy: 'Academy',
  design: 'Design', build: 'Build', supply: 'Supply', campus: 'Campus', lab: 'Lab', media: 'Media',
};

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
});
export type CreateLeadInput = z.infer<typeof createLeadSchema>;

export const adminListQuery = z.object({
  stage: z.string().max(40).optional(),
  rubric: z.enum(RUBRICS).optional(),
  assignee: z.union([z.uuid(), z.literal('none'), z.literal('me')]).optional(),
  overdue: z.coerce.boolean().optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const stageChangeSchema = z.strictObject({
  stage: z.string().trim().max(40),
  lostReason: z.string().trim().max(40).optional(),
  note: z.string().trim().max(3000).optional(),
});

export const assignSchema = z.strictObject({ assigneeId: z.uuid().nullable() });

export const activitySchema = z.strictObject({
  type: z.enum(['note', 'call', 'email', 'whatsapp', 'transferred_to_partner']),
  body: z.string().trim().min(1).max(5000),
});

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

export const lostReasonUpsertSchema = z.strictObject({
  key: z.string().trim().regex(/^[a-z_]{2,40}$/),
  label: z.string().trim().min(2).max(80),
  excludeFromConversion: z.boolean().default(false),
  recontactAfterDays: z.number().int().min(1).max(730).nullable().default(null),
  active: z.boolean().default(true),
});

const routingFields = {
  rubric: z.enum(RUBRICS),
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
