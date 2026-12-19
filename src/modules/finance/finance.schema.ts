import { z } from 'zod';
import { termCode } from '../taxonomy/taxonomy.cache.js';

// @taxonomie finance.object
export const FINANCE_OBJECTS = {
  premises: 'Achat du local',
  transfer: 'Reprise de cabinet',
  equipment: 'Équipement',
  works: 'Travaux d’aménagement',
  cash: 'Trésorerie d’installation',
} as const;
// @dictionnaire option.type_financement
export const FINANCE_TYPES = { credit: 'Crédit bancaire', leasing: 'Leasing (crédit-bail)' } as const;
// @dictionnaire option.situation_financement
export const SITUATIONS = { installed: 'Déjà installé', installing: 'En cours d’installation', student: 'Étudiant / jeune diplômé' } as const;

export const simulateSchema = z
  .strictObject({
    type: z.enum(['credit', 'leasing']),
    amount: z.number().min(10_000).max(100_000_000),
    durationMonths: z.number().int().min(6).max(300),
    annualRate: z.number().min(0).max(30).optional(),
    downPayment: z.number().min(0).max(100_000_000).default(0),
    /** Leasing : valeur résiduelle en % du montant financé. */
    residualPercent: z.number().min(0).max(30).default(0),
  })
  .refine((v) => v.downPayment < v.amount, { path: ['downPayment'], message: 'L’apport doit être inférieur au montant.' })
  .refine((v) => v.type === 'leasing' || v.residualPercent === 0, { path: ['residualPercent'], message: 'Valeur résiduelle réservée au leasing.' });

export const capacitySchema = z.strictObject({
  monthlyIncome: z.number().min(0).max(10_000_000),
  monthlyCharges: z.number().min(0).max(10_000_000).default(0),
  durationMonths: z.number().int().min(6).max(300),
  annualRate: z.number().min(0).max(30).optional(),
});

export const financeRequestSchema = z.strictObject({
  object: termCode('finance.object', FINANCE_OBJECTS),
  type: z.enum(['credit', 'leasing', 'unknown']).default('unknown'),
  amount: z.number().int().min(10_000).max(100_000_000),
  durationMonths: z.number().int().min(6).max(300).optional(),
  personalContribution: z.number().int().min(0).max(100_000_000).optional(),
  situation: z.enum(Object.keys(SITUATIONS) as [keyof typeof SITUATIONS]),
  city: z.string().trim().min(2).max(80).optional(),
  message: z.string().trim().max(3000).optional(),
  partnerConsent: z.boolean().default(false),
  source: z.record(z.string(), z.string().max(500)).default({}),
});
