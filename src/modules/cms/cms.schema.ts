import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';
import { RUBRICS } from '../leads/leads.schema.js';

/** Texte riche saisi dans l'admin : nettoyé à l'enregistrement (liste blanche de balises, aucun script ni style). */
export function cleanHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ['p', 'br', 'strong', 'em', 'u', 's', 'a', 'ul', 'ol', 'li', 'h2', 'h3', 'h4', 'blockquote', 'code', 'pre', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
    allowedAttributes: { a: ['href', 'title', 'target', 'rel'] },
    allowedSchemes: ['https', 'http', 'mailto', 'tel'],
    transformTags: { a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }) },
  });
}

/** Adresses déjà prises par des pages du site sous /media. */
export const RESERVED_SLUGS = new Set(['guides', 'categorie', 'recherche', 'rss']);

const href = z.string().trim().max(500).refine((v) => v.startsWith('/') || /^https:\/\//.test(v) || /^mailto:|^tel:/.test(v), 'Lien interne (/…) ou https:// attendu.');
const text = (max: number) => z.string().trim().max(max);
const mediaKey = z.string().regex(/^cms\/[a-z0-9-]+$/);

/** Bibliothèque de blocs : l'équipe assemble des pages sans pouvoir casser le design. */
export const blockSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('hero'), title: text(120).min(3), subtitle: text(300).optional(), ctaLabel: text(40).optional(), ctaHref: href.optional(), image: mediaKey.optional(), withSearch: z.boolean().default(false) }),
  z.strictObject({ type: z.literal('rich_text'), html: z.string().max(60_000).transform(cleanHtml) }),
  z.strictObject({ type: z.literal('stats'), title: text(120).optional(), items: z.array(z.strictObject({ value: text(30).min(1), label: text(80).min(1), source: text(160).optional() })).min(1).max(6) }),
  z.strictObject({ type: z.literal('cards'), title: text(120).optional(), items: z.array(z.strictObject({ title: text(80).min(1), text: text(300).optional(), href: href.optional(), icon: text(40).optional() })).min(1).max(12) }),
  z.strictObject({ type: z.literal('faq'), title: text(120).optional(), items: z.array(z.strictObject({ question: text(200).min(3), answer: z.string().max(4000).transform(cleanHtml) })).min(1).max(40) }),
  z.strictObject({ type: z.literal('testimonials'), items: z.array(z.strictObject({ quote: text(600).min(10), author: text(80).min(2), role: text(80).optional() })).min(1).max(9) }),
  z.strictObject({ type: z.literal('cta'), title: text(120).min(3), text: text(300).optional(), ctaLabel: text(40).min(2), ctaHref: href }),
  z.strictObject({ type: z.literal('listings'), title: text(120).optional(), rubric: z.enum(['immo', 'transfer']), city: text(80).optional(), limit: z.number().int().min(3).max(12).default(6) }),
  z.strictObject({ type: z.literal('image'), image: mediaKey, alt: text(200).min(3), caption: text(200).optional() }),
  z.strictObject({ type: z.literal('partners'), title: text(120).optional(), items: z.array(z.strictObject({ name: text(80).min(1), logo: mediaKey.optional(), href: href.optional() })).min(1).max(24) }),
  z.strictObject({ type: z.literal('ad_slot'), placement: z.string().regex(/^[a-z0-9_]{3,40}$/) }),
]);

export const seoSchema = z
  .strictObject({
    title: text(70).optional(),
    description: text(170).optional(),
    ogImage: mediaKey.optional(),
    noindex: z.boolean().default(false),
    canonical: href.optional(),
  })
  .default({ noindex: false });

export const LOCALES = ['fr', 'ar', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

const pageFields = {
  type: z.enum(['page', 'article', 'guide', 'faq', 'city', 'legal']),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)?$/, 'Adresse en minuscules sans accents, mots séparés par des tirets.')
    .max(120)
    // Adresses réservées par les pages de Wisal Media (/media/guides, /media/categorie, /media/recherche)
    .refine((v) => !RESERVED_SLUGS.has(v), 'Cette adresse est réservée par le site.'),
  locale: z.enum(LOCALES),
  title: text(160).min(3),
  excerpt: text(300).nullable(),
  coverKey: mediaKey.nullable(),
  rubric: z.enum(RUBRICS).nullable(),
  city: text(80).nullable(),
  blocks: z.array(blockSchema).max(40),
  seo: seoSchema,
};

export const createPageSchema = z.strictObject({
  ...pageFields,
  locale: pageFields.locale.default('fr'),
  excerpt: pageFields.excerpt.default(null),
  coverKey: pageFields.coverKey.default(null),
  rubric: pageFields.rubric.default(null),
  city: pageFields.city.default(null),
  blocks: pageFields.blocks.default([]),
});
/** La langue et le type ne changent pas après création (créer une traduction = nouvelle page, même adresse). */
export const updatePageSchema = z.strictObject({ ...pageFields, seo: seoSchema }).omit({ type: true, locale: true }).partial();

export const publishSchema = z.strictObject({ action: z.enum(['publish', 'schedule', 'unpublish', 'archive']), publishAt: z.coerce.date().optional() }).refine((v) => v.action !== 'schedule' || (v.publishAt && v.publishAt > new Date()), { path: ['publishAt'], message: 'Date de publication future obligatoire.' });

export const menuSchema = z.strictObject({
  items: z.array(z.strictObject({ label: text(40).min(1), href, children: z.array(z.strictObject({ label: text(40).min(1), href })).max(12).default([]) })).max(12),
});

/** Emails automatiques modifiables : clés connues et variables disponibles. */
export const EMAIL_TEMPLATE_KEYS = {
  lead_ack: ['firstName', 'reference', 'rubric', 'link'],
  guest_lead_ack: ['name', 'reference', 'rubric', 'link'],
  listing_expiry: ['firstName', 'title', 'link'],
  verify_email: ['firstName', 'code'],
  login_otp: ['firstName', 'code'],
  login_code: ['firstName', 'code'],
  career_application_new: ['firstName', 'jobTitle', 'candidateName', 'link'],
  career_application_status: ['firstName', 'jobTitle', 'status', 'link'],
} as const;
export const emailTemplateSchema = z.strictObject({ subject: text(150).min(3), body: z.string().max(10_000).transform(cleanHtml) });
