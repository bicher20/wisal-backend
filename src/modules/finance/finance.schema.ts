import { z } from 'zod';
import { cabinetProjectField, partnerShareFields } from '../consents/consents.schema.js';
import { termCode } from '../taxonomy/taxonomy.cache.js';
import { SITUATIONS } from './finance.constants.js';
// Constantes sans import (lues aussi par le dictionnaire : évite l'import circulaire content.registry ↔ schémas).
export { FINANCE_TYPES, SITUATIONS } from './finance.constants.js';

// @taxonomie finance.object
export const FINANCE_OBJECTS = {
  premises: 'Achat du local',
  transfer: 'Reprise de cabinet',
  equipment: 'Équipement',
  works: 'Travaux d’aménagement',
  cash: 'Trésorerie d’installation',
} as const;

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
  ...partnerShareFields,
  ...cabinetProjectField,
  source: z.record(z.string(), z.string().max(500)).default({}),
});
