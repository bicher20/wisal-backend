import { z } from 'zod';
import { auMoinsUnChamp } from '../../shared/validation/au-moins-un-champ.js';
import { cabinetProjectField, partnerShareFields } from '../consents/consents.schema.js';
import { email, moroccanPhone } from '../auth/auth.schema.js';
import { CONDITIONS, PRICE_MODES, SERVICES } from './equip.constants.js';
// Constantes sans import (lues aussi par le dictionnaire : évite l'import circulaire content.registry ↔ schémas).
export { CONDITIONS, PRICE_MODES, SERVICES } from './equip.constants.js';

const specs = z.record(z.string().trim().min(1).max(60), z.string().trim().min(1).max(200)).refine((v) => Object.keys(v).length <= 40, 'Maximum 40 caractéristiques.');
const serviceKeys = z.array(z.enum(Object.keys(SERVICES) as [keyof typeof SERVICES])).max(5);

/** Champs sans valeurs par défaut : une modification partielle ne doit jamais réinitialiser un champ absent. */
const productFields = {
  sku: z.string().trim().regex(/^[A-Za-z0-9._-]{2,60}$/),
  categoryId: z.uuid(),
  name: z.string().trim().min(3).max(160),
  brand: z.string().trim().max(80),
  model: z.string().trim().max(80),
  description: z.string().trim().max(8000),
  specs,
  condition: z.enum(Object.keys(CONDITIONS) as [keyof typeof CONDITIONS]),
  warrantyMonths: z.number().int().min(0).max(120),
  priceMode: z.enum(Object.keys(PRICE_MODES) as [keyof typeof PRICE_MODES]),
  basePrice: z.number().int().min(0).max(100_000_000),
  coefficient: z.number().min(0.1).max(10).nullable(),
  services: serviceKeys,
  featured: z.boolean(),
};

export const productInput = z.strictObject({
  ...productFields,
  sku: productFields.sku.optional(),
  brand: productFields.brand.optional(),
  model: productFields.model.optional(),
  description: productFields.description.default(''),
  specs: specs.default({}),
  condition: productFields.condition.default('new'),
  warrantyMonths: productFields.warrantyMonths.optional(),
  priceMode: productFields.priceMode.default('quote'),
  basePrice: productFields.basePrice.optional(),
  coefficient: productFields.coefficient.optional(),
  services: serviceKeys.default([]),
  featured: productFields.featured.default(false),
});

export const createProductSchema = productInput.refine((v) => v.priceMode === 'quote' || v.basePrice !== undefined, { path: ['basePrice'], message: 'Indiquez un prix de base ou choisissez « sur devis ».' });
export const updateProductSchema = auMoinsUnChamp(z.strictObject(productFields).partial());

/** Revente par un praticien : occasion ou reconditionné uniquement, prix affiché. */
export const resaleSchema = z.strictObject({
  categoryId: z.uuid(),
  name: z.string().trim().min(3).max(160),
  brand: z.string().trim().max(80).optional(),
  model: z.string().trim().max(80).optional(),
  description: z.string().trim().min(30).max(5000),
  specs: specs.default({}),
  condition: z.enum(['used', 'refurbished']),
  basePrice: z.number().int().min(100).max(50_000_000),
  yearOfPurchase: z.number().int().min(1990, 'Année d’achat : 1990 au plus tôt.').max(2100, 'Année d’achat invalide.').optional(),
});

/** Modification : `yearOfPurchase: null` efface l'année ; les autres champs sont indispensables ou se vident par un texte vide. */
export const updateResaleSchema = resaleSchema.partial().extend({ yearOfPurchase: resaleSchema.shape.yearOfPurchase.unwrap().nullable().optional() });

export const categoryInput = z.strictObject({
  parentId: z.uuid().nullable().default(null),
  slug: z.string().trim().regex(/^[a-z0-9-]{2,80}$/),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(1000).optional(),
  position: z.number().int().min(0).max(1000).default(0),
  coefficient: z.number().min(0.1).max(10).nullable().default(null),
  active: z.boolean().default(true),
});

export const catalogQuery = z.object({
  category: z.string().trim().max(80).optional(),
  brand: z.string().trim().max(80).optional(),
  condition: z.enum(Object.keys(CONDITIONS) as [keyof typeof CONDITIONS]).optional(),
  seller: z.enum(['wisal', 'practitioner']).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['featured', 'price_asc', 'price_desc', 'recent']).default('featured'),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(1).max(60).default(24),
});

export const compareSchema = z.strictObject({ ids: z.array(z.uuid()).min(2).max(4) });

export const quoteSchema = z.strictObject({
  productIds: z.array(z.uuid()).min(1).max(10),
  action: z.enum(['quote', 'demo', 'callback']),
  message: z.string().trim().max(3000).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  preferredSlots: z.array(z.string().trim().max(60)).max(6).default([]),
  wantsFinancing: z.boolean().default(false),
  partnerConsent: z.boolean().default(false),
  ...partnerShareFields,
  ...cabinetProjectField,
  source: z.record(z.string(), z.string().max(500)).default({}),
});

/** Devis sans compte : coordonnées obligatoires ; `website` est un champ piège invisible (anti-robots). */
export const guestQuoteSchema = quoteSchema.extend({
  name: z.string().trim().min(2, 'Indiquez votre nom.').max(120),
  email,
  phone: moroccanPhone,
  website: z.string().max(200).optional(),
});
