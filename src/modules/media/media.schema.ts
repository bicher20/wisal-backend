import { z } from 'zod';

export const ARTICLE_TYPES = ['article', 'guide'] as const;
export type ArticleType = (typeof ARTICLE_TYPES)[number];

const slug = z
  .string()
  .trim()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Adresse en minuscules sans accents, mots séparés par des tirets.')
  .max(80);

export const listArticlesQuery = z.object({
  type: z.enum([...ARTICLE_TYPES, 'all']).default('all'),
  category: slug.optional(),
  tag: z.string().trim().toLowerCase().max(40).optional(),
  q: z.string().trim().max(100).optional(),
  featured: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(1).max(50).default(12),
});

export const categoryInput = z.strictObject({
  slug,
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).nullable().default(null),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});
export const categoryUpdate = z.strictObject({
  slug: slug.optional(),
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});

const tag = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(40)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} '’-]*$/u, 'Mot-clé : lettres, chiffres, espaces et tirets.');

export const metaInput = z.strictObject({
  categoryId: z.uuid().nullable(),
  tags: z
    .array(tag)
    .max(12)
    .transform((t) => [...new Set(t)]),
  sources: z.array(z.strictObject({ label: z.string().trim().min(2).max(160), url: z.url({ protocol: /^https$/ }).max(500) })).max(20),
  featured: z.boolean(),
});
