import { z } from 'zod';
import { createImmoSchema, updateImmoSchema } from '../immo/immo.schema.js';
import { createTransferSchema, updateTransferSchema } from '../transfer/transfer.schema.js';
import { createJobSchema, EXPERIENCE_LEVELS, updateJobSchema } from '../career/career.schema.js';
import { createCourseSchema, updateCourseSchema } from '../academy/academy.schema.js';

/** Rubriques à annonces gérées ici (Campus = offres Career de stage / premier emploi). */
export const LISTING_RUBRICS = ['immo', 'transfer', 'career'] as const;
export type ListingRubric = (typeof LISTING_RUBRICS)[number];

/** Schémas de la rubrique (mêmes règles que pour l'annonceur) et comptes autorisés à publier. */
export const rubricSchemas: Record<ListingRubric, { create: z.ZodType; update: z.ZodType; ownerTypes: Set<string>; ownerTypesMessage: string }> = {
  immo: { create: createImmoSchema, update: updateImmoSchema, ownerTypes: new Set(['practitioner', 'agency', 'owner']), ownerTypesMessage: 'Une annonce Immobilier se publie au nom d’un praticien, d’une agence ou d’un propriétaire.' },
  transfer: { create: createTransferSchema, update: updateTransferSchema, ownerTypes: new Set(['practitioner', 'buyer']), ownerTypesMessage: 'Une annonce de cession se publie au nom d’un praticien (cession) ou d’un repreneur (recherche).' },
  career: { create: createJobSchema, update: updateJobSchema, ownerTypes: new Set(['practitioner', 'lab', 'supplier', 'training_org']), ownerTypesMessage: 'Une offre d’emploi se publie au nom d’une structure qui recrute (cabinet, laboratoire, fournisseur, organisme de formation).' },
};

const trash = z.enum(['exclude', 'only', 'include']).default('exclude');
const page = { limit: z.coerce.number().int().min(1).max(200).default(20), offset: z.coerce.number().int().min(0).max(100_000).default(0) };

export const listingQuery = z.object({
  rubric: z.enum(LISTING_RUBRICS).optional(),
  status: z.enum(['draft', 'pending_review', 'published', 'rejected', 'expired', 'archived']).optional(),
  transaction: z.string().trim().regex(/^[a-z_]{2,40}$/).optional(),
  category: z.string().trim().regex(/^[a-z_]{2,40}$/).optional(),
  /** Campus : premiers emplois (junior) et stages (student). */
  experienceLevel: z.enum(Object.keys(EXPERIENCE_LEVELS) as [string, ...string[]]).optional(),
  ownerId: z.uuid().optional(),
  city: z.string().trim().max(80).optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['updated', 'created', 'title']).default('updated'),
  /** Annonces en attente d'attribution après un départ (R3) : seulement celles-là, corbeille comprise, ou toutes les autres. */
  held: z.stringbool().optional(),
  trash,
  ...page,
});
export type ListingQuery = z.infer<typeof listingQuery>;

export const createListingBody = z.strictObject({
  rubric: z.enum(LISTING_RUBRICS),
  /** Compte au nom duquel l'annonce est publiée (il en devient propriétaire). */
  ownerId: z.uuid(),
  /** Structure du compte à laquelle rattacher l'annonce (par défaut : celle qu'il administre). */
  organizationId: z.uuid().nullable().optional(),
  /** Champs de la rubrique, validés par le schéma de la rubrique. */
  data: z.record(z.string(), z.unknown()),
});

export const updateListingBody = z.strictObject({
  organizationId: z.uuid().nullable().optional(),
  data: z.record(z.string(), z.unknown()),
});

const reason = z.string().trim().min(3).max(500);
export const statusBody = z
  .strictObject({ action: z.enum(['publish', 'unpublish', 'request_changes', 'archive']), reason: reason.optional() })
  .refine((v) => v.action !== 'request_changes' || !!v.reason, { path: ['reason'], message: 'Indiquez ce qui doit être corrigé.' });
/** Annonce en attente après un départ : à la structure ou à la personne. */
export const attributionBody = z.strictObject({ to: z.enum(['organization', 'person']) });
export const trashBody = z.strictObject({ reason: reason.optional() });

export const bulkBody = z.strictObject({
  ids: z.array(z.uuid()).min(1).max(100),
  action: z.enum(['publish', 'unpublish', 'archive', 'trash', 'restore']),
});

export const courseQuery = z.object({
  status: z.enum(['draft', 'pending_review', 'published', 'rejected', 'archived']).optional(),
  format: z.enum(['in_person', 'live_online', 'elearning']).optional(),
  theme: z.string().trim().regex(/^[a-z_]{2,40}$/).optional(),
  organizationId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  trash,
  ...page,
});
export type CourseQuery = z.infer<typeof courseQuery>;

/** Création par l'équipe : organisme obligatoire ou null (formation proposée par Wisal). */
export const staffCreateCourseBody = createCourseSchema;
export const staffUpdateCourseBody = updateCourseSchema.extend({ organizationId: z.uuid().nullable().optional() }).strict();

export const trashQuery = z.object({
  type: z.enum(['listing', 'academy_course', 'cms_page', 'pro_profile', 'product', 'supply_product', 'campus_event']).optional(),
  rubric: z.string().trim().max(40).optional(),
  q: z.string().trim().max(100).optional(),
  ...page,
});

export const historyQuery = z.object({
  targetType: z.enum(['listing', 'academy_course', 'academy_session', 'cms_page', 'organization', 'pro_profile', 'product', 'supply_product', 'campus_event']),
  targetId: z.uuid(),
});

export const ownersQuery = z.object({ q: z.string().trim().min(2).max(100) });
export const organizationsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(['cabinet', 'agency', 'supplier', 'lab', 'training_org', 'advertiser', 'design_firm', 'contractor']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
