import { z } from 'zod';
import { auMoinsUnChamp } from '../../shared/validation/au-moins-un-champ.js';
import { tagSlug } from './tags.normalize.js';
import { TAG_FACETS } from './tags.constants.js';
// Constantes sans import (lues aussi par le dictionnaire : évite l'import circulaire content.registry ↔ schémas).
export { TAG_FACETS } from './tags.constants.js';

export type TagFacet = keyof typeof TAG_FACETS;
export const FACET_KEYS = Object.keys(TAG_FACETS) as [TagFacet, ...TagFacet[]];

export const TAG_TARGETS = ['listing', 'candidate', 'course', 'page', 'product', 'inspiration'] as const;
export type TagTarget = (typeof TAG_TARGETS)[number];
/** Types de contenus publics (les profils candidats ne sont jamais servis par les routes publiques de tags). */
export const PUBLIC_TARGETS = ['listing', 'course', 'page', 'product', 'inspiration'] as const;
export type PublicTarget = (typeof PUBLIC_TARGETS)[number];

/** Facettes autorisées par type de contenu (benchmark : docs/rubriques/tags.md). */
export const FACETS_BY_TARGET: Record<TagTarget, readonly TagFacet[]> = {
  listing: ['specialty', 'skill'],
  candidate: ['specialty', 'skill'],
  course: ['specialty', 'theme', 'skill'],
  page: ['specialty', 'theme', 'clinical_use', 'space', 'skill'],
  product: ['clinical_use', 'specialty', 'space'],
  inspiration: ['space', 'theme', 'specialty'],
};

/** Nombre maximal de tags choisis par contenu (LinkedIn : 10 compétences par offre ; Medium : 5 par article). */
export const MAX_TAGS = 10;
/** Seuil d'indexation d'une page tag (comme les pages villes). */
export const TAG_PAGE_MIN_CONTENT = 3;

export const tagSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Tag inconnu.')
  .max(80);

/** Tags choisis dans la liste par un utilisateur : slugs existants uniquement. */
export const tagSlugsInput = z
  .array(tagSlugSchema)
  .max(MAX_TAGS, `${MAX_TAGS} tags au maximum.`)
  .transform((t) => [...new Set(t)]);

/** Tags saisis par l'équipe : slug existant ou nouveau libellé (créé dans la facette par défaut du contenu). */
export const staffTagsInput = z
  .array(
    z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N} '’-]*$/u, 'Tag : lettres, chiffres, espaces et tirets.'),
  )
  .max(MAX_TAGS, `${MAX_TAGS} tags au maximum.`);

/** Paramètre `?tag=` : un ou plusieurs slugs (`?tag=a&tag=b`) ; un libellé (ancien lien « stérilisation ») est converti en slug. */
const tagParamValue = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .transform((v) => tagSlug(v))
  .pipe(tagSlugSchema);
export const tagQueryParam = z
  .union([tagParamValue, z.array(tagParamValue).max(5)])
  .transform((v) => (Array.isArray(v) ? [...new Set(v)] : [v]))
  .optional();

const facetList = z
  .union([z.enum(FACET_KEYS), z.array(z.enum(FACET_KEYS)).max(5)])
  .transform((v) => (Array.isArray(v) ? v : [v]))
  .optional();

export const autocompleteQuery = z.object({
  q: z.string().trim().max(60).optional(),
  facet: facetList,
  /** Facettes du type de contenu (sélecteur d'un formulaire). */
  target: z.enum(TAG_TARGETS).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(15),
});

export const relatedQuery = z.object({
  target: z.enum(PUBLIC_TARGETS),
  id: z.uuid(),
  want: z
    .union([z.enum(PUBLIC_TARGETS), z.array(z.enum(PUBLIC_TARGETS)).max(5)])
    .transform((v) => (Array.isArray(v) ? v : [v])),
  limit: z.coerce.number().int().min(1).max(6).default(3),
});

export const tagPageQuery = z.object({ perType: z.coerce.number().int().min(1).max(24).default(6) });

// ------------------------------------------------------------ Admin
const label = z.string().trim().min(2, 'Libellé trop court.').max(60);
const synonyms = z.array(z.string().trim().min(2).max(60)).max(20);

export const adminListQuery = z.object({
  facet: z.enum(FACET_KEYS).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  q: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const createTagInput = z.strictObject({
  labelFr: label,
  facet: z.enum(FACET_KEYS),
  labelAr: z.string().trim().min(2).max(60).nullable().optional(),
  description: z.string().trim().max(300).nullable().optional(),
  synonyms: synonyms.optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  slug: tagSlugSchema.optional(),
});

export const updateTagInput = z
  .strictObject({
    labelFr: label,
    labelAr: z.string().trim().min(2).max(60).nullable(),
    description: z.string().trim().max(300).nullable(),
    synonyms,
    sortOrder: z.number().int().min(0).max(1000),
    facet: z.enum(FACET_KEYS),
    slug: tagSlugSchema,
  })
  .partial();

export const mergeInput = z.strictObject({ targetId: z.uuid() });
export const reorderInput = z.strictObject({ ids: z.array(z.uuid()).min(1).max(200) });

// ------------------------------------------------------------ Étiquettes CRM
export const CRM_COLORS = ['blue', 'green', 'orange', 'red', 'purple', 'gray'] as const;
export const crmLabelInput = z.strictObject({ name: z.string().trim().min(2).max(40), color: z.enum(CRM_COLORS).default('blue') });
export const crmLabelUpdate = auMoinsUnChamp(z.strictObject({ name: z.string().trim().min(2).max(40), color: z.enum(CRM_COLORS), archived: z.boolean(), sortOrder: z.number().int().min(0).max(1000) }).partial());
export const crmAssignInput = z.strictObject({ labelIds: z.array(z.uuid()).max(10).transform((t) => [...new Set(t)]) });
