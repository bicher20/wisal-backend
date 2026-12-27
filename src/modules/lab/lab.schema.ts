import { z } from 'zod';
import { ALL_TEETH, MATERIALS, SHADE_SYSTEMS, WORK_TYPES } from './lab.constants.js';

/** « Fatima Zahra » ou « Bennani Karim » : deux mots alphabétiques ou plus → probablement un nom complet. */
export function looksLikeFullName(v: string): boolean {
  return v.split(/[\s,]+/).filter((w) => /^\p{L}{3,}$/u.test(w)).length >= 2;
}

const workTypeKey = z.string().refine((v) => v in WORK_TYPES, 'Type de travail inconnu.');
const materialKey = z.string().refine((v) => v in MATERIALS, 'Matériau inconnu.');

/** Fiche laboratoire (champs modifiables par le laboratoire). */
export const labProfileSchema = z.strictObject({
  description: z.string().trim().max(4000).default(''),
  workTypes: z.array(workTypeKey).max(40).default([]),
  materials: z.array(materialKey).max(30).default([]),
  citiesServed: z.array(z.string().trim().min(2).max(60)).max(30).default([]),
  turnaroundDays: z.number().int().min(1).max(60).nullable().default(null),
  acceptsDigital: z.boolean().default(true),
  phone: z.string().trim().max(30).nullable().default(null),
  website: z.url({ protocol: /^https?$/ }).max(200).nullable().default(null),
  published: z.boolean().default(false),
});

export const directoryQuery = z.object({
  city: z.string().trim().max(60).optional(),
  workType: workTypeKey.optional(),
  material: materialKey.optional(),
  digital: z.enum(['true']).optional(),
  verified: z.enum(['true']).optional(),
  /** Laboratoires à qui un bon de travail peut être envoyé (structure validée, exemples de démonstration compris). */
  acceptsOrders: z.enum(['true']).optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(200).default(1),
});

const shadeSystem = z.enum(Object.keys(SHADE_SYSTEMS) as [keyof typeof SHADE_SYSTEMS, ...(keyof typeof SHADE_SYSTEMS)[]]);

/**
 * Bon de travail. Le patient n'est désigné que par une référence pseudonyme choisie par le cabinet
 * (ex. « AB-0142 ») : jamais de nom complet (loi 09-08, minimisation des données de santé).
 */
export const createOrderSchema = z
  .strictObject({
    labOrganizationId: z.uuid(),
    patientRef: z
      .string()
      .trim()
      .min(2)
      .max(40)
      .refine((v) => !looksLikeFullName(v), 'Utilisez une référence (ex. AB-0142), pas le nom du patient.'),
    workType: workTypeKey,
    teeth: z
      .array(z.number().int().refine((n) => ALL_TEETH.has(n), 'Numéro de dent invalide (numérotation FDI).'))
      .max(32)
      .default([]),
    material: materialKey.nullable().default(null),
    shadeSystem: shadeSystem.nullable().default(null),
    shade: z.string().trim().max(10).nullable().default(null),
    dueDate: z.iso.date().nullable().default(null),
    notes: z.string().trim().max(3000).default(''),
    details: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean()])).default({}),
  })
  .superRefine((b, ctx) => {
    const wt = WORK_TYPES[b.workType];
    if (wt?.teeth === 'required' && b.teeth.length === 0) ctx.addIssue({ code: 'custom', path: ['teeth'], message: 'Sélectionnez au moins une dent sur le schéma.' });
    if (b.shade && !b.shadeSystem) ctx.addIssue({ code: 'custom', path: ['shadeSystem'], message: 'Indiquez le teintier utilisé.' });
    if (b.shade && b.shadeSystem && !(SHADE_SYSTEMS[b.shadeSystem].values as readonly string[]).includes(b.shade)) {
      ctx.addIssue({ code: 'custom', path: ['shade'], message: 'Teinte inconnue pour ce teintier.' });
    }
    if (b.dueDate) {
      const today = new Date().toISOString().slice(0, 10);
      if (b.dueDate < today) ctx.addIssue({ code: 'custom', path: ['dueDate'], message: 'La date souhaitée est déjà passée.' });
    }
    if (Object.keys(b.details).length > 15) ctx.addIssue({ code: 'custom', path: ['details'], message: 'Trop de précisions.' });
  });

export const statusSchema = z.strictObject({
  status: z.enum(['received', 'in_production', 'try_in', 'shipped', 'delivered', 'cancelled']),
  note: z.string().trim().max(1000).optional(),
});

export const cancelSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });

export const messageSchema = z.strictObject({ body: z.string().trim().min(1).max(4000) });

export const ordersQuery = z.object({
  as: z.enum(['dentist', 'lab']).default('dentist'),
  labOrganizationId: z.uuid().optional(),
  status: z.enum(['sent', 'received', 'in_production', 'try_in', 'shipped', 'delivered', 'cancelled', 'open']).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
});

