import { z } from 'zod';
import { cabinetProjectField, partnerShareFields } from '../consents/consents.schema.js';
import { effacable } from '../../shared/validation/effacable.js';
import { termCode } from '../taxonomy/taxonomy.cache.js';
import { REVENUE_RANGES } from './transfer.constants.js';
// Constantes sans import (lues aussi par le dictionnaire : évite l'import circulaire content.registry ↔ schémas).
export { REVENUE_RANGES } from './transfer.constants.js';

/** Rubrique Transfer — inspirée de BizBuySell / BizQuest (annonce anonyme, NDA, dossier) et des cessions de cabinets. */
// @taxonomie transfer.transaction
export const TRANSFER_TRANSACTIONS = {
  full_sale: 'Cession totale',
  progressive_sale: 'Cession progressive',
  collaboration: 'Collaboration en vue de cession',
  association: 'Association (entrée au capital)',
  wanted: 'Recherche de cabinet (repreneur)',
} as const;

// @taxonomie transfer.practice
export const PRACTICE_TYPES = {
  general: 'Omnipratique',
  orthodontics: 'Orthodontie',
  implantology: 'Implantologie',
  pediatric: 'Pédodontie',
  periodontics: 'Parodontologie',
  multi: 'Cabinet de groupe / centre',
} as const;

const range = z.enum(Object.keys(REVENUE_RANGES) as [keyof typeof REVENUE_RANGES]);

export const transferDetailsSchema = z.strictObject({
  revenueRange: range.optional(),
  profitRange: range.optional(),
  chairs: z.number().int().min(1).max(50).optional(),
  staffCount: z.number().int().min(0).max(200).optional(),
  yearsActive: z.number().int().min(0).max(80).optional(),
  premises: z.enum(['lease', 'owned']).optional(),
  activePatientsRange: z.enum(['lt_500', '500_1500', '1500_3000', 'gt_3000']).optional(),
  equipmentSummary: z.string().trim().max(1000).optional(),
  reason: z.enum(['retirement', 'relocation', 'career_change', 'health', 'other']).optional(),
  timeline: z.enum(['immediate', 'lt_6_months', '6_12_months', 'gt_12_months']).optional(),
  accompanimentMonths: z.number().int().min(0).max(36).optional(),
  priceVisible: z.boolean().default(false),
  /** Annonce de recherche : budget et apport du repreneur. */
  budgetMax: z.number().int().min(0).max(1_000_000_000).optional(),
});

const core = {
  transaction: termCode('transfer.transaction', TRANSFER_TRANSACTIONS),
  category: termCode('transfer.practice', PRACTICE_TYPES),
  title: z.string().trim().min(10).max(120),
  description: z.string().trim().min(50).max(6000),
  city: z.string().trim().min(2).max(80),
  district: z.string().trim().min(2).max(80).optional(),
  price: z.number().int().min(0).max(1_000_000_000).optional(),
  details: transferDetailsSchema,
};

/** `organizationId` : structure au nom de laquelle publier (null : en son nom). Absente : voir publishingOrganization. */
export const createTransferSchema = z.strictObject({ ...core, organizationId: z.uuid().nullable().optional(), details: transferDetailsSchema.default({ priceVisible: false }) }).transform((v) => ({ ...v, priceUnit: v.price !== undefined ? 'total' : undefined }));
export const updateTransferSchema = z.strictObject({ ...effacable(core), details: z.strictObject({ ...effacable(transferDetailsSchema.shape), priceVisible: z.boolean().optional() }) }).partial();

export const searchTransferQuery = z.object({
  city: z.string().trim().max(80).optional(),
  transaction: termCode('transfer.transaction', TRANSFER_TRANSACTIONS).optional(),
  category: termCode('transfer.practice', PRACTICE_TYPES).optional(),
  q: z.string().trim().max(100).optional(),
  revenueRange: z.enum(Object.keys(REVENUE_RANGES) as [keyof typeof REVENUE_RANGES]).optional(),
  minChairs: z.coerce.number().int().min(1).max(100).optional(),
  maxPrice: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
  /** Absent : pertinence si `q` est fourni, sinon les plus récentes (recherche L8). */
  sort: z.enum(['relevance', 'recent', 'price_asc', 'price_desc']).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(1).max(48).default(24),
  /** « false » : pas d'encart « À la une » ; toutes les annonces visibles sont dans `items` (pages ville, métier, type). */
  featured: z.enum(['true', 'false']).optional(),
});

export const accessRequestSchema = z.strictObject({
  message: z.string().trim().min(20, 'Présentez votre projet en quelques lignes.').max(3000),
  acceptNda: z.literal(true, { message: 'Vous devez accepter l’engagement de confidentialité.' }),
  ndaVersion: z.string().max(40),
  ...cabinetProjectField,
  /** Accord facultatif pour que le cédant lise le nom et le message : version du texte lu (`GET /transfer/share-consent`). Absent : demande anonyme. */
  shareConsentVersion: z.string().max(100).optional(),
});

export const shareConsentSchema = z.strictObject({ consentVersion: z.string().max(100) });

export const valuationSchema = z.strictObject({
  annualRevenue: z.number().int().min(50_000).max(100_000_000),
  annualProfit: z.number().int().min(-10_000_000).max(100_000_000).optional(),
  chairs: z.number().int().min(1).max(50),
  yearsActive: z.number().int().min(0).max(80),
  premisesOwned: z.boolean().default(false),
  equipmentValue: z.number().int().min(0).max(50_000_000).optional(),
});

export const financeDealSchema = z.strictObject({
  personalContribution: z.number().int().min(0).max(1_000_000_000).optional(),
  message: z.string().trim().max(2000).optional(),
  partnerConsent: z.boolean().default(false),
  ...partnerShareFields,
  ...cabinetProjectField,
});
