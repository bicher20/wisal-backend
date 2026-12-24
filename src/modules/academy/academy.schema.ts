import { z } from 'zod';
import { termCode } from '../taxonomy/taxonomy.cache.js';
import { tagQueryParam, tagSlugsInput } from '../tags/tags.schema.js';
import { sourceSchema } from '../leads/leads.schema.js';
import { FORMATS, AUDIENCES, LEVELS, LANGUAGES } from './academy.constants.js';
// Constantes sans import (lues aussi par le dictionnaire : évite l'import circulaire content.registry ↔ schémas).
export { FORMATS, AUDIENCES, LEVELS, LANGUAGES } from './academy.constants.js';

/** Thèmes de formation (libellés affichés côté site). */
// @taxonomie academy.theme
export const THEMES = {
  implantologie: 'Implantologie',
  parodontologie: 'Parodontologie',
  endodontie: 'Endodontie',
  orthodontie: 'Orthodontie et aligneurs',
  prothese: 'Prothèse et CFAO',
  esthetique: 'Dentisterie esthétique',
  pedodontie: 'Pédodontie',
  chirurgie: 'Chirurgie orale',
  radiologie: 'Imagerie et radioprotection',
  hygiene: 'Hygiène et asepsie',
  urgences: 'Urgences au cabinet',
  gestion: 'Gestion du cabinet',
  assistanat: 'Assistanat dentaire',
  numerique: 'Numérique et logiciels',
} as const;

const keys = <T extends Record<string, string>>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((v) => v.startsWith('https://'), 'Le lien doit commencer par https://');

/** Champs modifiables d'une formation (sans valeurs par défaut : réutilisables en modification partielle). */
const courseFields = {
  title: text(5, 140),
  summary: text(20, 300),
  description: text(50, 8000),
  objectives: z.array(text(3, 200)).max(12),
  theme: termCode('academy.theme', THEMES),
  audiences: z.array(z.enum(keys(AUDIENCES))).min(1).max(4),
  level: z.enum(keys(LEVELS)),
  format: z.enum(keys(FORMATS)),
  language: z.enum(keys(LANGUAGES)),
  durationHours: z.number().int().min(1).max(500).nullable(),
  trainers: text(2, 300).nullable(),
  accreditation: text(2, 200).nullable(),
  elearningPrice: z.number().int().min(0).max(1_000_000).nullable(),
  elearningUrl: httpsUrl.nullable(),
  /** Tags communs (spécialités, thèmes, compétences) choisis dans la liste : slugs. */
  tags: tagSlugsInput,
};

export const createCourseSchema = z
  .strictObject({
    ...courseFields,
    /** Organisme de formation de l'auteur ; absent = formation Wisal (réservé à l'équipe). */
    organizationId: z.uuid().nullable().optional(),
    objectives: courseFields.objectives.optional(),
    level: courseFields.level.optional(),
    language: courseFields.language.optional(),
    durationHours: courseFields.durationHours.optional(),
    trainers: courseFields.trainers.optional(),
    accreditation: courseFields.accreditation.optional(),
    elearningPrice: courseFields.elearningPrice.optional(),
    elearningUrl: courseFields.elearningUrl.optional(),
    tags: courseFields.tags.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.format === 'elearning' && v.elearningPrice == null) ctx.addIssue({ code: 'custom', path: ['elearningPrice'], message: 'Indiquez le prix de l’e-learning (0 si gratuit).' });
  });

export const updateCourseSchema = z.strictObject(courseFields).partial();

const sessionFields = {
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  city: text(2, 80).nullable(),
  venue: text(2, 200).nullable(),
  onlineUrl: httpsUrl.nullable(),
  capacity: z.number().int().min(1).max(10_000).nullable(),
  price: z.number().int().min(0).max(1_000_000),
  registrationDeadline: z.coerce.date().nullable(),
};

export const createSessionSchema = z
  .strictObject({
    ...sessionFields,
    city: sessionFields.city.optional(),
    venue: sessionFields.venue.optional(),
    onlineUrl: sessionFields.onlineUrl.optional(),
    capacity: sessionFields.capacity.optional(),
    registrationDeadline: sessionFields.registrationDeadline.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.endsAt < v.startsAt) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'La fin doit être après le début.' });
    if (v.registrationDeadline && v.registrationDeadline > v.startsAt) ctx.addIssue({ code: 'custom', path: ['registrationDeadline'], message: 'La clôture des inscriptions doit précéder le début.' });
  });

export const updateSessionSchema = z.strictObject(sessionFields).partial();

export const cancelSessionSchema = z.strictObject({ reason: text(3, 500) });

export const registerSchema = z.strictObject({
  message: text(1, 1000).optional(),
  partnerConsent: z.boolean().default(false),
  /** Version du texte d'information lu avant de valider (`GET /academy/courses/:id/contact-notice`) : texte et nom de l'organisme gardés comme preuve. Absente : ancien site. */
  contactNoticeVersion: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  source: sourceSchema,
});

export const registrationStatusSchema = z.strictObject({
  status: z.enum(['confirmed', 'attended', 'no_show', 'cancelled']),
});

export const decisionSchema = z
  /** `updatedAt` : version lue par l'équipe ; formation changée depuis : 409 COURSE_CHANGED. Absente : ancien admin. */
  .strictObject({ decision: z.enum(['approve', 'reject']), reason: text(3, 500).optional(), updatedAt: z.coerce.date().optional() })
  .refine((v) => v.decision === 'approve' || !!v.reason, { path: ['reason'], message: 'Motif du refus obligatoire.' });

export const catalogQuery = z.object({
  q: z.string().trim().max(100).optional(),
  theme: termCode('academy.theme', THEMES).optional(),
  format: z.enum(keys(FORMATS)).optional(),
  audience: z.enum(keys(AUDIENCES)).optional(),
  city: z.string().trim().max(80).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  free: z.enum(['true', 'false']).optional(),
  tag: tagQueryParam,
  sort: z.enum(['date', 'price_asc', 'recent']).default('date'),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(1).max(50).default(20),
});
export type CatalogQuery = z.infer<typeof catalogQuery>;

export const adminCourseQuery = z.object({
  status: z.enum(['draft', 'pending_review', 'published', 'rejected', 'archived']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
