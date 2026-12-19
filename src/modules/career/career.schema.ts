import { z } from 'zod';
import { termCode } from '../taxonomy/taxonomy.cache.js';
import { tagQueryParam, tagSlugsInput } from '../tags/tags.schema.js';

/**
 * Rubrique Career — inspirée d'Indeed, Welcome to the Jungle, LinkedIn Jobs, ReKrute et Emploi.ma
 * (voir docs/rubriques/career.md). Les offres sont des annonces `listings` (rubrique career) :
 * transaction = type de contrat, category = métier, price = salaire minimum.
 */
// @taxonomie career.contract
export const CONTRACT_TYPES = {
  cdi: 'CDI',
  cdd: 'CDD',
  replacement: 'Remplacement',
  shift: 'Vacations / temps partiel',
  collaboration: 'Collaboration libérale',
  internship: 'Stage',
} as const;

// @taxonomie career.profession
export const PROFESSIONS = {
  dentist: 'Chirurgien-dentiste',
  orthodontist: 'Orthodontiste',
  oral_surgeon: 'Chirurgien oral / implantologue',
  pediatric_dentist: 'Pédodontiste',
  dental_assistant: 'Assistant(e) dentaire',
  secretary: 'Secrétaire / accueil',
  prosthetist: 'Prothésiste dentaire',
  radiology_tech: 'Manipulateur(trice) radio',
  sales: 'Commercial(e) / délégué(e) dentaire',
  practice_manager: 'Responsable de cabinet ou de centre',
  other: 'Autre métier',
} as const;

// @dictionnaire option.experience
export const EXPERIENCE_LEVELS = {
  student: 'Étudiant(e) / stage',
  junior: 'Débutant(e) (0 à 2 ans)',
  experienced: 'Confirmé(e) (3 à 7 ans)',
  senior: 'Expert(e) (8 ans et plus)',
} as const;

// @dictionnaire option.horaires
export const SCHEDULES = { full_time: 'Temps plein', part_time: 'Temps partiel' } as const;

// @dictionnaire option.periode_salaire
export const SALARY_PERIODS = { month: 'par mois', day: 'par jour', percent: '% des honoraires (rétrocession)' } as const;

// @dictionnaire option.specialites
export const SPECIALTIES = {
  general: 'Omnipratique',
  orthodontics: 'Orthodontie',
  implantology: 'Implantologie',
  endodontics: 'Endodontie',
  periodontics: 'Parodontologie',
  pediatric: 'Pédodontie',
  prosthodontics: 'Prothèse',
  aesthetics: 'Esthétique',
  surgery: 'Chirurgie orale',
} as const;

// @dictionnaire option.langues
export const LANGUAGES = { fr: 'Français', ar: 'Arabe', amz: 'Amazigh', en: 'Anglais', es: 'Espagnol' } as const;

// @dictionnaire option.avantages
export const BENEFITS = {
  health_insurance: 'Mutuelle / assurance maladie',
  transport: 'Prime de transport',
  bonus: 'Primes / intéressement',
  training: 'Formation continue prise en charge',
  equipment: 'Plateau technique récent',
  flexible_hours: 'Horaires aménageables',
} as const;

// @dictionnaire statut.candidature
export const APPLICATION_STATUSES = {
  submitted: 'Envoyée',
  viewed: 'Vue par le recruteur',
  shortlisted: 'Présélectionnée',
  interview: 'Entretien',
  offer: 'Proposition',
  hired: 'Recrutée',
  rejected: 'Non retenue',
  withdrawn: 'Retirée',
} as const;

// @taxonomie campus.event_kind
export const CAMPUS_EVENT_KINDS = { fair: 'Salon / forum', open_day: 'Journée portes ouvertes', congress: 'Congrès / journée scientifique', workshop: 'Atelier', other: 'Autre' } as const;

const keys = <T extends Record<string, string>>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date au format AAAA-MM-JJ.');
const month = z.string().regex(/^\d{4}-\d{2}$/, 'Mois au format AAAA-MM.');
const shortText = (max: number) => z.string().trim().min(1).max(max);

export const jobDetailsSchema = z.strictObject({
  experienceLevel: z.enum(keys(EXPERIENCE_LEVELS)),
  schedule: z.enum(keys(SCHEDULES)),
  salaryMax: z.number().int().min(0).max(10_000_000).optional(),
  salaryPeriod: z.enum(keys(SALARY_PERIODS)).default('month'),
  salaryVisible: z.boolean().default(true),
  startDate: day.optional(),
  endDate: day.optional(),
  daysPerWeek: z.number().int().min(1).max(7).optional(),
  specialties: z.array(z.enum(keys(SPECIALTIES))).max(9).default([]),
  languages: z.array(z.enum(keys(LANGUAGES))).max(5).default([]),
  benefits: z.array(z.enum(keys(BENEFITS))).max(6).default([]),
  positions: z.number().int().min(1).max(50).default(1),
  urgent: z.boolean().default(false),
});

const jobCore = {
  transaction: termCode('career.contract', CONTRACT_TYPES),
  category: termCode('career.profession', PROFESSIONS),
  title: z.string().trim().min(10, 'Le titre doit contenir au moins 10 caractères.').max(120),
  description: z.string().trim().min(80, 'Décrivez le poste en au moins 80 caractères (missions, profil, cabinet).').max(8000),
  city: z.string().trim().min(2).max(80),
  district: z.string().trim().min(2).max(80).optional(),
  /** Salaire minimum (ou montant unique) dans l'unité `details.salaryPeriod`. */
  price: z.number().int().min(0).max(10_000_000).optional(),
  /** Tags communs (spécialités et compétences) choisis dans la liste : slugs. */
  tags: tagSlugsInput.optional(),
};

function checkJob(v: { price?: number | undefined; details?: { salaryMax?: number | undefined; startDate?: string | undefined; endDate?: string | undefined; salaryPeriod?: string | undefined } | undefined }, ctx: z.RefinementCtx) {
  const d = v.details;
  if (d?.salaryMax !== undefined && v.price !== undefined && d.salaryMax < v.price) ctx.addIssue({ code: 'custom', path: ['details', 'salaryMax'], message: 'Le salaire maximum doit être supérieur au minimum.' });
  if (d?.startDate && d.endDate && d.endDate < d.startDate) ctx.addIssue({ code: 'custom', path: ['details', 'endDate'], message: 'La date de fin doit suivre la date de début.' });
  if (d?.salaryPeriod === 'percent' && v.price !== undefined && v.price > 100) ctx.addIssue({ code: 'custom', path: ['price'], message: 'Un pourcentage ne dépasse pas 100.' });
}

export const createJobSchema = z
  .strictObject({ ...jobCore, details: jobDetailsSchema })
  .superRefine(checkJob)
  .transform((v) => ({ ...v, priceUnit: v.details.salaryPeriod }));

/** Champs de détails sans valeur par défaut : une mise à jour partielle ne réécrit pas les champs absents. */
const jobDetailsPatch = z.strictObject({
  experienceLevel: z.enum(keys(EXPERIENCE_LEVELS)).optional(),
  schedule: z.enum(keys(SCHEDULES)).optional(),
  salaryMax: z.number().int().min(0).max(10_000_000).optional(),
  salaryPeriod: z.enum(keys(SALARY_PERIODS)).optional(),
  salaryVisible: z.boolean().optional(),
  startDate: day.optional(),
  endDate: day.optional(),
  daysPerWeek: z.number().int().min(1).max(7).optional(),
  specialties: z.array(z.enum(keys(SPECIALTIES))).max(9).optional(),
  languages: z.array(z.enum(keys(LANGUAGES))).max(5).optional(),
  benefits: z.array(z.enum(keys(BENEFITS))).max(6).optional(),
  positions: z.number().int().min(1).max(50).optional(),
  urgent: z.boolean().optional(),
});

export const updateJobSchema = z
  .strictObject({ ...jobCore, details: jobDetailsPatch })
  .partial()
  .superRefine(checkJob)
  .transform((v) => ({ ...v, ...(v.details?.salaryPeriod ? { priceUnit: v.details.salaryPeriod } : {}) }));

export const searchJobsQuery = z.object({
  city: z.string().trim().max(80).optional(),
  transaction: termCode('career.contract', CONTRACT_TYPES).optional(),
  category: termCode('career.profession', PROFESSIONS).optional(),
  experienceLevel: z.enum(keys(EXPERIENCE_LEVELS)).optional(),
  schedule: z.enum(keys(SCHEDULES)).optional(),
  q: z.string().trim().max(100).optional(),
  /** Tags communs (`?tag=a&tag=b`) : OU dans une facette, ET entre facettes. */
  tag: tagQueryParam,
  sort: z.enum(['recent', 'salary_desc']).default('recent'),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(1).max(48).default(20),
});

export const profileSchema = z.strictObject({
  headline: z.string().trim().min(5, 'Titre trop court.').max(120),
  profession: termCode('career.profession', PROFESSIONS),
  specialties: z.array(z.enum(keys(SPECIALTIES))).max(9).default([]),
  experienceLevel: z.enum(keys(EXPERIENCE_LEVELS)),
  yearsExperience: z.number().int().min(0).max(60).default(0),
  city: z.string().trim().min(2).max(80),
  mobilityCities: z.array(shortText(80)).max(10).default([]),
  contractTypes: z.array(termCode('career.contract', CONTRACT_TYPES)).max(6).default([]),
  availableFrom: day.nullable().optional(),
  summary: z.string().trim().max(2000).nullable().optional(),
  skills: z.array(shortText(50)).max(30).default([]),
  languages: z.array(z.enum(keys(LANGUAGES))).max(5).default([]),
  experiences: z
    .array(z.strictObject({ title: shortText(120), employer: shortText(120), city: shortText(80).optional(), from: month, to: month.optional() }))
    .max(20)
    .default([]),
  education: z.array(z.strictObject({ diploma: shortText(160), school: shortText(160), year: z.number().int().min(1960).max(2040).optional() })).max(10).default([]),
  isStudent: z.boolean().default(false),
  school: z.string().trim().max(160).nullable().optional(),
  graduationYear: z.number().int().min(1960).max(2040).nullable().optional(),
  visibility: z.enum(['applications_only', 'searchable', 'hidden']).default('applications_only'),
  /** Tags communs (spécialités et compétences) choisis dans la liste ; les compétences remplacent alors `skills`. */
  tags: tagSlugsInput.optional(),
});
export type ProfileInput = z.infer<typeof profileSchema>;

export const applySchema = z.strictObject({ coverLetter: z.string().trim().max(4000).optional() });

/** Statuts que le recruteur peut appliquer (« envoyée » et « retirée » appartiennent au candidat). */
export const RECRUITER_STATUSES = ['viewed', 'shortlisted', 'interview', 'offer', 'hired', 'rejected'] as const;
export const applicationStatusSchema = z.strictObject({
  status: z.enum(RECRUITER_STATUSES),
  note: z.string().trim().max(2000).optional(),
});

export const searchCandidatesQuery = z.object({
  profession: termCode('career.profession', PROFESSIONS).optional(),
  city: z.string().trim().max(80).optional(),
  experienceLevel: z.enum(keys(EXPERIENCE_LEVELS)).optional(),
  contractType: termCode('career.contract', CONTRACT_TYPES).optional(),
  specialty: z.enum(keys(SPECIALTIES)).optional(),
  student: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(100).optional(),
  tag: tagQueryParam,
  page: z.coerce.number().int().min(1).max(200).default(1),
  perPage: z.coerce.number().int().min(1).max(24).default(12),
});

export const recruiterGrantSchema = z.strictObject({ userId: z.uuid() });

export const assistSchema = z.strictObject({
  message: z.string().trim().min(10, 'Décrivez votre besoin en quelques mots.').max(3000),
  jobId: z.uuid().optional(),
});

export const campusEventBase = z.strictObject({
    title: z.string().trim().min(5).max(160),
    kind: termCode('campus.event_kind', CAMPUS_EVENT_KINDS),
    description: z.string().trim().min(20).max(6000),
    city: z.string().trim().min(2).max(80),
    venue: z.string().trim().max(160).optional(),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date().optional(),
    organizer: z.string().trim().max(160).optional(),
    externalUrl: z.url({ protocol: /^https?$/ }).max(500).optional(),
    status: z.enum(['draft', 'published', 'archived']).default('draft'),
  });
/**
 * Modification partielle : aucun champ par défaut réappliqué. Avec `campusEventBase.partial()`, le statut par défaut
 * (« draft ») était réécrit à chaque modification : changer le titre dépubliait l'événement (trouvé par l'e2e CRUD).
 */
export const campusEventPatch = campusEventBase.extend({ status: z.enum(['draft', 'published', 'archived']) }).partial();
export const campusEventSchema = campusEventBase.superRefine((v, ctx) => {
    if (v.endsAt && v.endsAt < v.startsAt) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'La fin doit suivre le début.' });
  });
