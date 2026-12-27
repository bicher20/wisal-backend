import { z } from 'zod';
import { structureName } from '../../shared/validation/noms.js';
import { cabinetProjectField, partnerShareFields, professionalConsentSchema } from '../consents/consents.schema.js';
import { isActiveCode, termCode } from '../taxonomy/taxonomy.cache.js';
import { staffTagsInput, tagQueryParam } from '../tags/tags.schema.js';
import { email, moroccanPhone } from '../auth/auth.schema.js';
import { TIMELINES, PREMISES_STATUS, PRICE_UNITS, SIZE_RULES } from './designbuild.constants.js';
// Constantes sans import (lues aussi par le dictionnaire : évite l'import circulaire content.registry ↔ schémas).
export { TIMELINES, PREMISES_STATUS, PRICE_UNITS } from './designbuild.constants.js';

/** Services de conception (Wisal Design). */
// @taxonomie design.service
export const DESIGN_SERVICES = {
  space_planning: 'Plan d’aménagement et circulation',
  interior_design: 'Architecture intérieure',
  sterilization_room: 'Conception de la salle de stérilisation',
  radiology_room: 'Conception de la salle de radiologie',
  furniture: 'Mobilier sur mesure',
  lighting: 'Éclairage',
  signage: 'Signalétique et identité du cabinet',
  permits: 'Dossiers administratifs et autorisations',
  project_management: 'Suivi de chantier',
  '3d_rendering': 'Rendus 3D',
} as const;

/** Corps de métier (Wisal Build). */
// @taxonomie build.trade
export const BUILD_TRADES = {
  dental_plumbing: 'Plomberie dentaire (arrivées, évacuations, aspiration)',
  electricity: 'Électricité et courants faibles',
  radiation_protection: 'Radioprotection (blindage des salles)',
  hvac: 'Climatisation et ventilation',
  joinery: 'Menuiserie et agencement',
  flooring: 'Sols et revêtements',
  painting: 'Peinture et finitions',
  partitions: 'Cloisons et faux plafonds',
  compressed_air: 'Air comprimé et compresseur',
  turnkey: 'Travaux clé en main (tous corps d’état)',
} as const;

/** Prestation d'aménagement ou corps de métier actif (taxonomie gérée dans l'admin). */
const serviceKey = z
  .string()
  .trim()
  .max(60)
  .refine((v) => isActiveCode('design.service', v, DESIGN_SERVICES) || isActiveCode('build.trade', v, BUILD_TRADES), 'Service inconnu : choisissez dans la liste.');
const rubric = z.enum(['design', 'build']);
const city = z.string().trim().min(2).max(80);

const source = z
  .strictObject({
    utmSource: z.string().max(100).optional(),
    utmMedium: z.string().max(100).optional(),
    utmCampaign: z.string().max(150).optional(),
    landingPage: z.string().max(500).optional(),
    referrer: z.string().max(500).optional(),
  })
  .default({});

// ---------------------------------------------------------------- Demandes de projet

/** Mesures obligatoires quand le local est choisi, facultatives tant qu'il est cherché (`SIZE_RULES`). */
const sizeOf = (rubric: keyof typeof SIZE_RULES.required) => (v: { premises: string; surfaceM2?: number | undefined; chairs?: number | undefined }, ctx: z.RefinementCtx) => {
  if ((SIZE_RULES.unknownPremises as readonly string[]).includes(v.premises)) return;
  const missing = (field: 'surfaceM2' | 'chairs') => (SIZE_RULES.required[rubric] as readonly string[]).includes(field) && v[field] === undefined;
  if (missing('surfaceM2')) ctx.addIssue({ code: 'custom', path: ['surfaceM2'], message: 'Indiquez la surface de votre local.' });
  if (missing('chairs')) ctx.addIssue({ code: 'custom', path: ['chairs'], message: 'Indiquez le nombre de fauteuils.' });
};
const size = { surfaceM2: z.number().int().min(10).max(5000).optional(), chairs: z.number().int().min(1).max(50).optional() };

/** Brief de conception (Design). */
export const designDetailsSchema = z.strictObject({
  ...size,
  budgetMad: z.number().int().min(0).max(100_000_000).optional(),
  timeline: z.enum(Object.keys(TIMELINES) as [keyof typeof TIMELINES]),
  premises: z.enum(Object.keys(PREMISES_STATUS) as [keyof typeof PREMISES_STATUS]),
  services: z.array(termCode('design.service', DESIGN_SERVICES)).max(10).default([]),
  needsRadiology: z.boolean().default(false),
}).superRefine(sizeOf('design'));

/** Demande de devis travaux (Build). */
export const buildDetailsSchema = z.strictObject({
  ...size,
  budgetMad: z.number().int().min(0).max(100_000_000).optional(),
  timeline: z.enum(Object.keys(TIMELINES) as [keyof typeof TIMELINES]),
  premises: z.enum(Object.keys(PREMISES_STATUS) as [keyof typeof PREMISES_STATUS]),
  trades: z.array(termCode('build.trade', BUILD_TRADES)).min(1, 'Choisissez au moins un corps de métier.').max(10),
  hasPlans: z.boolean().default(false),
}).superRefine(sizeOf('build'));

const projectCore = {
  message: z.string().trim().max(3000).optional(),
  city,
  listingId: z.uuid().optional(),
  wishedProfileIds: z.array(z.uuid()).max(3).default([]),
  /** Parmi les professionnels souhaités : ceux à qui le praticien accepte de transmettre ses coordonnées, son message et ses pièces. */
  professionalConsents: z.array(professionalConsentSchema).max(3).optional(),
  partnerConsent: z.boolean().default(false),
  ...partnerShareFields,
  ...cabinetProjectField,
  source,
};

export const createProjectSchema = z.discriminatedUnion('rubric', [
  z.strictObject({ rubric: z.literal('design'), details: designDetailsSchema, ...projectCore }),
  z.strictObject({ rubric: z.literal('build'), details: buildDetailsSchema, ...projectCore }),
]);

const guestFields = {
  name: z.string().trim().min(2, 'Indiquez votre nom.').max(120),
  email,
  phone: moroccanPhone,
  /** Champ piège invisible (anti-robots). */
  website: z.string().max(200).optional(),
};

/** Visiteur sans compte : coordonnées obligatoires, pas de pièces jointes (compte requis pour déposer des fichiers). */
export const guestCreateProjectSchema = z.discriminatedUnion('rubric', [
  z.strictObject({ rubric: z.literal('design'), details: designDetailsSchema, ...projectCore, ...guestFields }),
  z.strictObject({ rubric: z.literal('build'), details: buildDetailsSchema, ...projectCore, ...guestFields }),
]);
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

// ---------------------------------------------------------------- Fiches professionnelles

const profileFields = {
  rubrics: z.array(rubric).min(1).max(2),
  headline: z.string().trim().min(10).max(160),
  description: z.string().trim().max(5000).default(''),
  services: z.array(serviceKey).max(20).default([]),
  cities: z.array(city).min(1, 'Indiquez au moins une ville desservie.').max(30),
  priceMinMad: z.number().int().min(0).max(100_000_000).optional(),
  priceMaxMad: z.number().int().min(0).max(100_000_000).optional(),
  priceUnit: z.enum(Object.keys(PRICE_UNITS) as [keyof typeof PRICE_UNITS]).optional(),
  yearsExperience: z.number().int().min(0).max(80).optional(),
  dentalProjectsCount: z.number().int().min(0).max(10_000).optional(),
  website: z.url({ protocol: /^https?$/ }).max(300).optional(),
};

function priceRefine(v: { priceMinMad?: number | undefined; priceMaxMad?: number | undefined; priceUnit?: string | undefined }, ctx: z.RefinementCtx) {
  if (v.priceMinMad !== undefined && v.priceMaxMad !== undefined && v.priceMinMad > v.priceMaxMad) {
    ctx.addIssue({ code: 'custom', path: ['priceMaxMad'], message: 'Le prix maximum doit être supérieur au minimum.' });
  }
  if ((v.priceMinMad !== undefined || v.priceMaxMad !== undefined) && !v.priceUnit) {
    ctx.addIssue({ code: 'custom', path: ['priceUnit'], message: 'Précisez l’unité du prix.' });
  }
}

/** Création : nouvelle structure (nom) ou structure existante dont on est administrateur. */
export const createProfileSchema = z
  .strictObject({
    organizationId: z.uuid().optional(),
    organizationName: structureName.optional(),
    ...profileFields,
  })
  .superRefine((v, ctx) => {
    if (!v.organizationId && !v.organizationName) ctx.addIssue({ code: 'custom', path: ['organizationName'], message: 'Nom de la structure obligatoire.' });
    priceRefine(v, ctx);
  });

/** Mise à jour : champs indépendants, sans valeurs par défaut (une mise à jour partielle ne doit rien écraser). */
export const updateProfileSchema = z
  .strictObject({
    rubrics: profileFields.rubrics,
    headline: profileFields.headline,
    description: z.string().trim().max(5000),
    services: z.array(serviceKey).max(20),
    cities: profileFields.cities,
    priceMinMad: z.number().int().min(0).max(100_000_000).nullable(),
    priceMaxMad: z.number().int().min(0).max(100_000_000).nullable(),
    priceUnit: z.enum(Object.keys(PRICE_UNITS) as [keyof typeof PRICE_UNITS]).nullable(),
    yearsExperience: z.number().int().min(0).max(80).nullable(),
    dentalProjectsCount: z.number().int().min(0).max(10_000).nullable(),
    website: z.url({ protocol: /^https?$/ }).max(300).nullable(),
  })
  .partial();

export const searchProsQuery = z.object({
  rubric: rubric.optional(),
  city: z.string().trim().max(80).optional(),
  service: serviceKey.optional(),
  verified: z.enum(['true']).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(200).default(1),
  perPage: z.coerce.number().int().min(1).max(48).default(24),
});

// ---------------------------------------------------------------- Professionnels : réponses

export const quoteSchema = z.object({
  amountMad: z.coerce.number().int().min(0).max(100_000_000).optional(),
  delayWeeks: z.coerce.number().int().min(1).max(260).optional(),
  message: z.string().trim().min(10).max(3000),
  validUntil: z.coerce.date().optional(),
});
export const declineSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });

/** Praticien : proposition retenue (transmission dont le devis est reçu). */
export const chooseSchema = z.strictObject({ forwardId: z.uuid() });

// ---------------------------------------------------------------- Équipe Wisal

export const forwardSchema = z.strictObject({
  profileIds: z.array(z.uuid()).min(1).max(10),
  noteToPro: z.string().trim().max(1000).optional(),
});
export const projectStatusSchema = z.strictObject({
  status: z.enum(['in_progress', 'completed', 'cancelled']),
  /** Lue par le praticien dans sa frise. */
  note: z.string().trim().max(1000).optional(),
  /** Motif de perte du CRM (clé), obligatoire pour `cancelled` : 400 LOST_REASON_REQUIRED. Réservé à l'équipe. */
  lostReason: z.string().trim().max(40).optional(),
});
export const moderateProfileSchema = z
  /** `updatedAt` : version de la fiche affichée au modérateur ; fiche ou photos changées depuis : 409 PROFILE_CHANGED. Absente : ancien admin. */
  .strictObject({ decision: z.enum(['approve', 'reject', 'suspend']), reason: z.string().trim().max(500).optional(), updatedAt: z.coerce.date().optional() })
  .refine((v) => v.decision === 'approve' || !!v.reason, { path: ['reason'], message: 'Motif obligatoire.' });

export const inspirationSchema = z.strictObject({
  rubric,
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(3000).default(''),
  /** Tags communs : slug existant ou nouveau libellé (facette « Espace du cabinet »). */
  tags: staffTagsInput.default([]),
  profileId: z.uuid().optional(),
  position: z.number().int().min(0).max(10_000).default(0),
});
export const updateInspirationSchema = z
  .strictObject({
    rubric,
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().max(3000),
    tags: staffTagsInput,
    profileId: z.uuid().nullable(),
    position: z.number().int().min(0).max(10_000),
    status: z.enum(['draft', 'published']),
  })
  .partial();
export const listInspirationsQuery = z.object({
  rubric: rubric.optional(),
  tag: tagQueryParam,
  page: z.coerce.number().int().min(1).max(200).default(1),
  perPage: z.coerce.number().int().min(1).max(48).default(24),
});
