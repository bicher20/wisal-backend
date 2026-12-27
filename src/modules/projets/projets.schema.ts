import { z } from 'zod';
import { FINANCE_OBJECTS } from '../finance/finance.schema.js';
import { termCode } from '../taxonomy/taxonomy.cache.js';
import { BLOCK_MOTIVES, KINDS, MARKS, PROJECT_STATUSES, REF_KINDS, STEPS } from './projets.constants.js';

const step = z.enum(STEPS);
const mark = z.enum(MARKS).nullable();

const fields = {
  name: z.string().trim().max(120),
  city: z.string().trim().min(2).max(80),
  chairs: z.number().int().min(1).max(50),
  surfaceM2: z.number().int().min(10).max(5000),
  budgetMad: z.number().int().min(0).max(1_000_000_000),
  /** Jour, sans heure. */
  openingDate: z.iso.date(),
};

export const itemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(REF_KINDS), refId: z.uuid(), step: step.optional() }),
  z.strictObject({
    kind: z.literal('simulation'),
    data: z.strictObject({
      amountMad: z.number().int().min(10_000).max(100_000_000),
      months: z.number().int().min(6).max(300),
      purpose: termCode('finance.object', FINANCE_OBJECTS),
      mode: z.enum(['credit', 'leasing']),
      monthlyMad: z.number().min(0).max(100_000_000),
    }),
  }),
]);
export type ItemInput = z.infer<typeof itemSchema>;

export const createProjectSchema = z.strictObject({
  kind: z.enum(KINDS),
  ...z.strictObject(fields).partial().shape,
  steps: z.array(z.strictObject({ step, mark })).max(STEPS.length).refine((v) => new Set(v.map((s) => s.step)).size === v.length, 'Une étape ne peut être donnée qu’une fois.').default([]),
  items: z.array(itemSchema).max(20).default([]),
});
export type CreateProject = z.infer<typeof createProjectSchema>;

/** Modification : champ absent inchangé, `null` l'efface (nom effacé : composé de nouveau). */
export const patchProjectSchema = z.strictObject({
  kind: z.enum(KINDS).optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  name: fields.name.nullable().optional(),
  city: fields.city.nullable().optional(),
  chairs: fields.chairs.nullable().optional(),
  surfaceM2: fields.surfaceM2.nullable().optional(),
  budgetMad: fields.budgetMad.nullable().optional(),
  openingDate: fields.openingDate.nullable().optional(),
});
export type PatchProject = z.infer<typeof patchProjectSchema>;

export const stepSchema = z.strictObject({
  mark: mark.optional(),
  /** Seulement pour une étape bloquée ; effacés dès qu'elle ne l'est plus. */
  blockMotive: z.enum(BLOCK_MOTIVES).nullable().optional(),
  blockReason: z.string().trim().max(200).nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
  /** Montant que la personne prévoit pour cette étape. */
  plannedMad: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
});
export type StepInput = z.infer<typeof stepSchema>;
export const shareSchema = z.strictObject({ organizationId: z.uuid().nullable() });

const id = z.uuid();
export const idParams = z.object({ id });
export const stepParams = z.object({ id, step });
export const itemParams = z.object({ id, itemId: id });
export const leadParams = z.object({ id, leadId: id });
