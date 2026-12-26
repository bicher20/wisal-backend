import { z } from 'zod';
import { personName, structureName } from '../../shared/validation/noms.js';

export const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Adresse email invalide.' }));

export const password = z
  .string()
  .min(10, 'Le mot de passe doit contenir au moins 10 caractères.')
  .max(128, 'Le mot de passe ne doit pas dépasser 128 caractères.')
  .refine((v) => /[A-Za-zÀ-ÿ]/.test(v) && /\d/.test(v), 'Le mot de passe doit contenir au moins une lettre et un chiffre.');

/** Téléphone marocain, normalisé au format +212XXXXXXXXX. Accepte 06…, 07…, 05…, +212…, 00212…. */
export const moroccanPhone = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s.\-()]/g, ''))
  .transform((v) => v.replace(/^00212/, '+212').replace(/^0(?=[5-7]\d{8}$)/, '+212'))
  .refine((v) => /^\+212[5-7]\d{8}$/.test(v), 'Numéro de téléphone marocain invalide.');

/**
 * Ancienne case « J'accepte les CGU » (décision du 18/12/2026 : remplacée par une mention sous le bouton).
 * Champ facultatif conservé pour les anciens clients ; l'acceptation est enregistrée à la création du compte.
 * Une valeur `false` explicite reste refusée : le client a dit ne pas accepter.
 */
const acceptTermsCompat = z.literal(true, { message: 'La création d’un compte vaut acceptation des conditions d’utilisation.' }).optional();

const otpCode = z.string().trim().regex(/^\d{6}$/, 'Le code contient 6 chiffres.');

/** Types de comptes ouverts à l'inscription publique (l'équipe Wisal est créée depuis l'admin). */
export const PUBLIC_ACCOUNT_TYPES = [
  'practitioner',
  'agency',
  'owner',
  'buyer',
  'supplier',
  'lab',
  'training_org',
  'advertiser',
  'candidate',
  'student',
  'designbuild_pro',
] as const;

/** Types qui créent une organisation (cabinet, agence…) dont l'utilisateur est propriétaire. */
export const ORG_FOR_ACCOUNT = {
  practitioner: 'cabinet',
  agency: 'agency',
  supplier: 'supplier',
  lab: 'lab',
  training_org: 'training_org',
  advertiser: 'advertiser',
} as const;

/** Un praticien peut ne pas avoir encore de cabinet : il vient souvent en créer un. Il nommera sa structure plus tard, dans son espace. */
const organizationRequired = (type: string) => type !== 'practitioner' && type in ORG_FOR_ACCOUNT;

export const registerSchema = z
  .strictObject({
    email,
    password,
    firstName: personName,
    lastName: personName,
    phone: moroccanPhone,
    accountType: z.enum(PUBLIC_ACCOUNT_TYPES),
    organizationName: structureName.optional(),
    city: z.string().trim().min(2).max(80).optional(),
    referralCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/).optional(),
    acceptTerms: acceptTermsCompat,
  })
  .superRefine((v, ctx) => {
    if (organizationRequired(v.accountType) && !v.organizationName) {
      ctx.addIssue({ code: 'custom', path: ['organizationName'], message: 'Nom de la structure obligatoire.' });
    }
  });

export const verifyEmailSchema = z.strictObject({ email, code: otpCode });
export const resendSchema = z.strictObject({ email });
export const loginSchema = z.strictObject({ email, password: z.string().min(1).max(128) });
export const loginCodeRequestSchema = z.strictObject({ email });
export const loginCodeVerifySchema = z.strictObject({ email, code: otpCode });
export const forgotSchema = z.strictObject({ email });
export const resetSchema = z.strictObject({ email, code: otpCode, password });

export type RegisterInput = z.infer<typeof registerSchema>;

export const secondStepSchema = z.strictObject({ code: z.string().trim().min(6).max(20) });

export const googleSchema = z.strictObject({ credential: z.string().min(20).max(5000) });
export const googleCompleteSchema = z
  .strictObject({
    token: z.string().min(20).max(2000),
    firstName: personName.optional(),
    lastName: personName.optional(),
    phone: moroccanPhone,
    accountType: z.enum(PUBLIC_ACCOUNT_TYPES),
    organizationName: structureName.optional(),
    city: z.string().trim().min(2).max(80).optional(),
    referralCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/).optional(),
    acceptTerms: acceptTermsCompat,
  })
  .superRefine((v, ctx) => {
    if (organizationRequired(v.accountType) && !v.organizationName) ctx.addIssue({ code: 'custom', path: ['organizationName'], message: 'Nom de la structure obligatoire.' });
  });

/** `reprise` : ajouté par l'API elle-même quand elle fait recommencer un renouvellement croisé (307). */
export const refreshQuery = z.object({ reprise: z.string().max(10).optional() });
