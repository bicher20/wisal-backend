import { z } from 'zod';
import { cabinetProjectField, partnerShareFields } from '../consents/consents.schema.js';
import { effacable } from '../../shared/validation/effacable.js';
import { termCode } from '../taxonomy/taxonomy.cache.js';
import { email, moroccanPhone } from '../auth/auth.schema.js';
import { geoSearchQuery, normalizeGeoAliases, refineGeo } from '../geo/geo.schema.js';
import { PRICE_UNITS } from './immo.constants.js';
// Constantes sans import (lues aussi par le dictionnaire : évite l'import circulaire content.registry ↔ schémas).
export { PRICE_UNITS } from './immo.constants.js';

/**
 * Rubrique Immo — champs inspirés des leaders (Mubawab, Avito Immobilier, LoopNet) et adaptés
 * aux besoins d'un cabinet dentaire (arrivées d'eau, puissance électrique, nombre de salles…).
 */
// @taxonomie immo.transaction
export const IMMO_TRANSACTIONS = {
  rent: 'Location',
  sale: 'Vente',
  lease_transfer: 'Cession de droit au bail',
  part_time: 'Location à temps partiel / partage de cabinet',
} as const;

// @taxonomie immo.category
export const IMMO_CATEGORIES = {
  bare_premises: 'Local nu',
  medical_floor: 'Plateau médical',
  equipped_cabinet: 'Cabinet déjà équipé',
  medical_center_unit: 'Local dans un centre médical',
  professional_apartment: 'Appartement à usage professionnel',
  villa: 'Villa à usage professionnel',
} as const;

export const immoDetailsSchema = z.strictObject({
  floor: z.number().int().min(-2).max(60).optional(),
  elevator: z.boolean().optional(),
  roomsPossible: z.number().int().min(1).max(30).optional(),
  waterAndDrainage: z.boolean().optional(),
  electricalPowerKva: z.number().min(1).max(500).optional(),
  parking: z.boolean().optional(),
  accessibility: z.boolean().optional(),
  airConditioning: z.boolean().optional(),
  streetVisibility: z.boolean().optional(),
  professionalUseAllowed: z.boolean().optional(),
  availableFrom: z.iso.date().optional(),
  monthlyCharges: z.number().int().min(0).max(1_000_000).optional(),
  depositMonths: z.number().int().min(0).max(24).optional(),
  equipmentIncluded: z.array(z.string().trim().min(2).max(80)).max(30).optional(),
  slotsAvailable: z.array(z.string().trim().max(40)).max(14).optional(),
  dentalSuitable: z.boolean().default(true),
});

const listingCore = {
  transaction: termCode('immo.transaction', IMMO_TRANSACTIONS),
  category: termCode('immo.category', IMMO_CATEGORIES),
  title: z.string().trim().min(10, 'Titre trop court (10 caractères min.).').max(120),
  description: z.string().trim().min(50, 'Décrivez le bien en 50 caractères minimum.').max(6000),
  city: z.string().trim().min(2).max(80),
  district: z.string().trim().min(2).max(80).optional(),
  addressPrivate: z.string().trim().max(300).optional(),
  lat: z.number().min(20).max(36.5).optional(),
  lng: z.number().min(-17.5).max(-0.9).optional(),
  /** Identifiant Google du lieu choisi (seule donnée Places conservable selon les conditions Google). */
  placeId: z.string().regex(/^[A-Za-z0-9_-]{10,300}$/).optional(),
  /** Obligatoire dès que lat/lng sont envoyés : l'annonceur a confirmé l'épingle sur la carte. */
  locationConfirmed: z.boolean().optional(),
  price: z.number().int().min(0).max(10_000_000_000).optional(),
  priceUnit: z.enum(Object.keys(PRICE_UNITS) as [keyof typeof PRICE_UNITS]).optional(),
  surfaceM2: z.number().int().min(5).max(100_000),
  details: immoDetailsSchema,
};

/** Structure au nom de laquelle publier (null : en son nom). Absente : voir publishingOrganization. */
const organizationId = z.uuid().nullable().optional();

export const createImmoSchema = z.strictObject({ ...listingCore, organizationId, details: immoDetailsSchema.default({ dentalSuitable: true }) }).superRefine((v, ctx) => {
  if (v.price !== undefined && !v.priceUnit) ctx.addIssue({ code: 'custom', path: ['priceUnit'], message: 'Précisez l’unité du prix.' });
  if (v.transaction === 'sale' && v.priceUnit && v.priceUnit !== 'total') ctx.addIssue({ code: 'custom', path: ['priceUnit'], message: 'Une vente s’affiche en prix total.' });
});
export const updateImmoSchema = z
  .strictObject({
    ...effacable(listingCore),
    placeId: listingCore.placeId,
    locationConfirmed: listingCore.locationConfirmed,
    details: z.strictObject({ ...effacable(immoDetailsSchema.shape), dentalSuitable: z.boolean().optional() }),
  })
  .partial()
  // Unité absente : l'annonce en a peut-être déjà une, contrôlé avec elle (`assertPriceUnit`)
  .refine((v) => typeof v.price !== 'number' || v.priceUnit !== null, { path: ['priceUnit'], message: 'Précisez l’unité du prix.' });
export type CreateImmoInput = z.infer<typeof createImmoSchema>;

/** Champs de recherche Immo (forme longue) sans contrôle croisé : base réutilisée par les alertes (Zod 4 interdit .omit après un raffinement). */
export const searchImmoFields = z.object({
  city: z.string().trim().max(80).optional(),
  district: z.string().trim().max(80).optional(),
  transaction: termCode('immo.transaction', IMMO_TRANSACTIONS).optional(),
  category: termCode('immo.category', IMMO_CATEGORIES).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  minSurface: z.coerce.number().int().min(0).optional(),
  maxSurface: z.coerce.number().int().min(0).optional(),
  elevator: z.enum(['true']).optional(),
  parking: z.enum(['true']).optional(),
  q: z.string().trim().max(100).optional(),
  /** Absent : pertinence si `q` est fourni, sinon les plus récentes (recherche L8). */
  sort: z.enum(['relevance', 'recent', 'price_asc', 'price_desc', 'surface_desc', 'distance']).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(1).max(48).default(24),
  /** « false » : pas d'encart « À la une » ; toutes les annonces visibles sont dans `items` (pages ville, métier, type). */
  featured: z.enum(['true', 'false']).optional(),
  /** Graine de rotation de l'encart « À la une » (par défaut : change chaque minute). */
  seed: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  // Recherche géographique (PostGIS) : rayon, quartier, zone de la carte, polygone dessiné
  ...geoSearchQuery,
});

/** Filtres de recherche Immo avec contrôles de cohérence géographique. */
export const searchImmoFilters = searchImmoFields.superRefine(refineGeo);

/** Requête de recherche : accepte aussi les alias courts `near=lat,lng` et `radius=`. */
export const searchImmoQuery = z.preprocess(normalizeGeoAliases, searchImmoFilters);

export const contactListingSchema = z.strictObject({
  message: z.string().trim().min(10).max(3000),
  partnerConsent: z.boolean().default(false),
  ...partnerShareFields,
  ...cabinetProjectField,
  source: z
    .strictObject({
      utmSource: z.string().max(100).optional(),
      utmMedium: z.string().max(100).optional(),
      utmCampaign: z.string().max(150).optional(),
      landingPage: z.string().max(500).optional(),
      referrer: z.string().max(500).optional(),
    })
    .default({}),
});

/** Contact sans compte : coordonnées obligatoires ; `website` est un champ piège invisible (anti-robots). */
export const guestContactListingSchema = contactListingSchema.extend({
  name: z.string().trim().min(2, 'Indiquez votre nom.').max(120),
  email,
  phone: moroccanPhone,
  website: z.string().max(200).optional(),
});

export const reportSchema = z.strictObject({
  reason: z.enum(['fraud', 'wrong_info', 'already_rented', 'inappropriate', 'duplicate', 'other']),
  details: z.string().trim().max(1000).optional(),
});
