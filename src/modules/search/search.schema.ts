import { z } from 'zod';

/** Rubriques couvertes par les suggestions (annonces publiques). */
export const SUGGEST_RUBRICS = ['immo', 'transfer'] as const;

/** Suggestions pendant la saisie : 2 caractères minimum, quelques résultats seulement. */
export const suggestQuery = z.object({
  q: z.string().trim().min(2).max(60),
  rubric: z.enum(SUGGEST_RUBRICS).optional(),
  limit: z.coerce.number().int().min(1).max(10).default(6),
});
export type SuggestQuery = z.infer<typeof suggestQuery>;
