import { z } from 'zod';
import { auMoinsUnChamp } from '../../shared/validation/au-moins-un-champ.js';
import { staffTagsInput, tagQueryParam } from '../tags/tags.schema.js';
import { cabinetProjectField } from '../consents/consents.schema.js';
import { moroccanPhone } from '../auth/auth.schema.js';

const slug = z.string().regex(/^[a-z0-9-]{2,120}$/);
const cents = z.number().int().min(1).max(100_000_000);

export const SORTS = ['pertinence', 'prix_croissant', 'prix_decroissant', 'nouveautes', 'mieux_notes'] as const;

export const catalogQuery = z.object({
  q: z.string().trim().max(100).optional(),
  categorie: slug.optional(),
  marque: z.string().trim().max(80).optional(),
  prixMin: z.coerce.number().int().min(0).optional(), // dirhams
  prixMax: z.coerce.number().int().min(0).optional(),
  enStock: z.enum(['1']).optional(),
  promo: z.enum(['1']).optional(),
  /** Tags communs (usages cliniques, spécialités) : `?tag=a&tag=b`. */
  tag: tagQueryParam,
  tri: z.enum(SORTS).default('pertinence'),
  page: z.coerce.number().int().min(1).max(500).default(1),
});

export const cartItemSchema = z.strictObject({ variantId: z.uuid(), qty: z.number().int().min(0).max(999) });
export const mergeSchema = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/) });

const contact = {
  firstName: z.string().trim().min(2).max(60),
  lastName: z.string().trim().min(2).max(60),
  email: z.email().max(200),
  phone: moroccanPhone,
  address: z.string().trim().min(5).max(300),
  city: z.string().trim().min(2).max(80),
  postalCode: z.string().trim().max(10).optional(),
};

export const quoteTotalsSchema = z.strictObject({ city: z.string().trim().min(2).max(80), promoCode: z.string().trim().max(40).optional() });

export const checkoutSchema = z.strictObject({
  ...contact,
  paymentMethod: z.enum(['cod', 'cmi']),
  promoCode: z.string().trim().max(40).optional(),
  note: z.string().trim().max(500).optional(),
  acceptTerms: z.literal(true, { error: 'Veuillez accepter les conditions générales de vente.' }),
  ...cabinetProjectField,
});

export const orderAccessQuery = z.object({ email: z.email().max(200).optional() });
export const cancelSchema = z.strictObject({ email: z.email().max(200).optional(), reason: z.string().trim().max(300).optional() });
export const payAgainSchema = z.strictObject({ email: z.email().max(200).optional() });

export const reviewSchema = z.strictObject({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(1000).optional() });

// ------------------------------------------------------------ Administration
export const categoryInput = z.strictObject({ name: z.string().trim().min(2).max(80), slug: slug.optional(), parentId: z.uuid().nullable().optional(), position: z.number().int().min(0).max(1000).optional() });

const tier = z.strictObject({ minQty: z.number().int().min(2).max(10_000), unitPriceCents: cents });
export const variantInput = z.strictObject({
  sku: z.string().trim().regex(/^[A-Za-z0-9._-]{2,40}$/),
  label: z.string().trim().min(1).max(80),
  priceCents: cents,
  compareAtCents: cents.nullable().optional(),
  stock: z.number().int().min(0).max(1_000_000),
  active: z.boolean().optional(),
  tiers: z.array(tier).max(6).optional(),
});

/** Taux de TVA marocains autorisés (points de base) : 0, 7, 10, 14 ou 20 %. */
const vatRateBp = z.union([z.literal(0), z.literal(700), z.literal(1000), z.literal(1400), z.literal(2000)], { message: 'Taux de TVA invalide (0, 7, 10, 14 ou 20 %).' });

export const productInput = z.strictObject({
  name: z.string().trim().min(3).max(160),
  brand: z.string().trim().max(80).nullable().optional(),
  description: z.string().max(20_000).optional(),
  categoryId: z.uuid().nullable().optional(),
  status: z.enum(['draft', 'active', 'archived']).optional(),
  featured: z.boolean().optional(),
  /** Absent : taux par défaut des réglages (supply.vat). */
  vatRateBp: vatRateBp.optional(),
  /** Tags communs : slug existant ou nouveau libellé (facette « Usage clinique »). */
  tags: staffTagsInput.optional(),
  variants: z.array(variantInput).min(1).max(30),
});
// Mise à jour : champs indépendants, sans valeurs par défaut réappliquées
export const productUpdate = auMoinsUnChamp(z.strictObject({
  name: z.string().trim().min(3).max(160).optional(),
  brand: z.string().trim().max(80).nullable().optional(),
  description: z.string().max(20_000).optional(),
  categoryId: z.uuid().nullable().optional(),
  status: z.enum(['draft', 'active', 'archived']).optional(),
  featured: z.boolean().optional(),
  vatRateBp: vatRateBp.optional(),
  tags: staffTagsInput.optional(),
}));
/** `expectedStock` : stock affiché à l'ouverture. S'il a changé depuis (commande, retour) : 409 STOCK_CHANGED, rien n'est enregistré (A02-7). */
export const variantUpdate = variantInput.partial().extend({ expectedStock: z.number().int().min(0).max(1_000_000).optional() });

export const promoInput = z.strictObject({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,40}$/),
  kind: z.enum(['percent', 'fixed']),
  value: z.number().int().min(1).max(100_000_000),
  minSubtotalCents: z.number().int().min(0).optional(),
  maxUses: z.number().int().min(1).nullable().optional(),
  oncePerCustomer: z.boolean().optional(),
  startsAt: z.coerce.date().nullable().optional(),
  expiresAt: z.coerce.date().nullable().optional(),
  active: z.boolean().optional(),
});

/** `revision` : version lue par la personne. Changée depuis : 409, rien n'est enregistré. Absente : pas de contrôle (ancien admin). */
const revision = { revision: z.number().int().min(1).optional() };
export const promoUpdate = promoInput.extend(revision);

export const flashInput = z.strictObject({
  name: z.string().trim().min(2).max(120),
  discountPercent: z.number().int().min(1).max(90),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  active: z.boolean().optional(),
  productIds: z.array(z.uuid()).min(1).max(500),
});

export const flashUpdate = flashInput.extend(revision);

export const shippingCityInput = z.strictObject({ city: z.string().trim().min(2).max(80), feeCents: z.number().int().min(0).max(1_000_000), active: z.boolean().optional() });

export const ORDER_TRANSITIONS = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
} as const;

export const restockInput = z.strictObject({ note: z.string().trim().max(500).optional() });

export const orderStatusInput = z.strictObject({
  status: z.enum(['confirmed', 'shipped', 'delivered', 'cancelled']),
  note: z.string().trim().max(500).optional(),
  trackingNumber: z.string().trim().max(80).optional(),
});

export const adminOrdersQuery = z.object({
  status: z.enum(['pending', 'confirmed', 'shipped', 'delivered', 'cancelled']).optional(),
  paiement: z.enum(['cod', 'cmi']).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
