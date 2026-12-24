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

/**
 * Corps d'un e-mail saisi dans l'admin : mêmes règles que les textes du CMS, plus le grand titre (h1) et la note discrète
 * (`<p class="note">`, rendue en petit texte gris par l'enveloppe commune).
 */
export function cleanEmailHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ['h1', 'p', 'br', 'strong', 'em', 'u', 's', 'a', 'ul', 'ol', 'li', 'h2', 'h3', 'blockquote', 'hr'],
    allowedAttributes: { a: ['href', 'title'], p: ['class'] },
    allowedClasses: { p: ['note'] },
    allowedSchemes: ['https', 'http', 'mailto', 'tel'],
  });
}

/** Adresses déjà prises par des pages du site sous /media. */
export const RESERVED_SLUGS = new Set(['guides', 'categorie', 'recherche', 'rss']);

const href = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v.startsWith('/') || /^https:\/\//.test(v) || /^mailto:|^tel:/.test(v) || /^#[a-z0-9-]{1,40}$/.test(v), 'Lien interne (/…), ancre (#…) ou https:// attendu.');
const text = (max: number) => z.string().trim().max(max);
const mediaKey = z.string().regex(/^cms\/[a-z0-9-]+$/);
/** Liens vidéo acceptés (l'identifiant est extrait par le site) */
export const YOUTUBE_URL = /^https:\/\/(www\.|m\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)[A-Za-z0-9_-]{11}([?&#].*)?$/;
export const VIMEO_URL = /^https:\/\/(www\.|player\.)?vimeo\.com\/(video\/)?\d{6,12}([/?#].*)?$/;

/** Bibliothèque de blocs : l'équipe assemble des pages sans pouvoir casser le design. */
export const blockSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hero'),
    eyebrow: text(80).optional(),
    title: text(120).min(3),
    subtitle: text(300).optional(),
    ctaLabel: text(40).optional(),
    ctaHref: href.optional(),
    /** Second bouton (contour), ex. « Voir les professionnels » vers l'annuaire de la page */
    secondaryLabel: text(40).optional(),
    secondaryHref: href.optional(),
    image: mediaKey.optional(),
    /** Vidéo courte hébergée en fond (muette, en boucle ; remplacée par son affiche si « réduire les animations ») */
    video: mediaKey.optional(),
    withSearch: z.boolean().default(false),
    /** Recherche par ville : libellé pour les lecteurs d'écran et exemple affiché dans le champ */
    searchLabel: text(40).optional(),
    searchPlaceholder: text(80).optional(),
    /** Arguments courts sous la recherche (« Annonceurs vérifiés »…) */
    bullets: z.array(text(60).min(2)).max(5).default([]),
    /**
     * Rubriques du bandeau (nom et description suivent la liste « Rubriques » du dictionnaire). Avec la recherche : choix
     * de « Je cherche » (rubriques filtrables par ville) ; sans recherche : tuiles à droite du titre.
     */
    tiles: z.array(z.enum(RUBRICS)).max(4).default([]),
    /** Raccourcis en pastilles sous la recherche (« Cabinets à reprendre »…), refonte du 20/12/2026 */
    links: z.array(z.strictObject({ label: text(40).min(2), href })).max(6).default([]),
  }),
  z.strictObject({ type: z.literal('rich_text'), html: z.string().max(60_000).transform(cleanHtml) }),
  z.strictObject({ type: z.literal('stats'), title: text(120).optional(), items: z.array(z.strictObject({ value: text(30).min(1), label: text(80).min(1), source: text(160).optional() })).min(1).max(6) }),
  z.strictObject({ type: z.literal('cards'), title: text(120).optional(), items: z.array(z.strictObject({ title: text(80).min(1), text: text(300).optional(), href: href.optional(), icon: text(40).optional() })).min(1).max(12) }),
  z.strictObject({ type: z.literal('faq'), title: text(120).optional(), items: z.array(z.strictObject({ question: text(200).min(3), answer: z.string().max(4000).transform(cleanHtml) })).min(1).max(40) }),
  z.strictObject({ type: z.literal('testimonials'), items: z.array(z.strictObject({ quote: text(600).min(10), author: text(80).min(2), role: text(80).optional() })).min(1).max(9) }),
  /** Bandeau d'appel à l'action : sarcelle clair, ou marine avec une image (médiathèque ; illustration par défaut sinon) */
  z.strictObject({ type: z.literal('cta'), title: text(120).min(3), text: text(300).optional(), ctaLabel: text(60).min(2), ctaHref: href, image: mediaKey.optional(), tone: z.enum(['soft', 'navy']).default('soft') }),
  z.strictObject({
    type: z.literal('listings'),
    title: text(120).optional(),
    /** Phrase d'accroche sous le titre */
    text: text(200).optional(),
    rubric: z.enum(['immo', 'transfer']),
    city: text(80).optional(),
    limit: z.number().int().min(3).max(12).default(6),
    moreLabel: text(40).optional(),
    moreHref: href.optional(),
    emptyText: text(200).optional(),
    /** « À la une » : seulement les annonces mises en avant, en grandes photos (bloc masqué s'il n'y en a aucune) */
    featured: z.boolean().default(false),
  }),
  z.strictObject({ type: z.literal('image'), image: mediaKey, alt: text(200).min(3), caption: text(200).optional() }),
  z.strictObject({ type: z.literal('partners'), title: text(120).optional(), items: z.array(z.strictObject({ name: text(80).min(1), logo: mediaKey.optional(), href: href.optional() })).min(1).max(24) }),
  z.strictObject({ type: z.literal('ad_slot'), placement: z.string().regex(/^[a-z0-9_]{3,40}$/) }),
  /** Grille de rubriques (nom et description depuis le dictionnaire), badge facultatif par rubrique (« Bientôt »…) */
  z.strictObject({ type: z.literal('rubric_grid'), title: text(120).optional(), text: text(200).optional(), items: z.array(z.strictObject({ rubric: z.enum(RUBRICS), badge: text(20).optional() })).min(1).max(12) }),
  /** Étapes « Comment ça marche » */
  z.strictObject({ type: z.literal('steps'), title: text(120).optional(), numbering: z.enum(['badge', 'label']).default('badge'), items: z.array(z.strictObject({ title: text(80).min(2), text: text(300).optional() })).min(1).max(8) }),
  /** Introduction d'une page de rubrique : petite étiquette, titre principal (h1), texte */
  z.strictObject({ type: z.literal('intro'), eyebrow: text(80).optional(), title: text(160).min(3), text: text(400).optional() }),
  /** Encadré de mention (mention légale, avertissement) */
  z.strictObject({ type: z.literal('notice'), label: text(60).optional(), text: text(1000).min(3) }),
  /**
   * Vidéo : YouTube (lue via youtube-nocookie.com) ou Vimeo (dnt), chargée seulement au clic (façade légère),
   * ou vidéo courte hébergée par Wisal (médiathèque : MP4 compressé + affiche, sous-titres WebVTT facultatifs),
   * lue par le lecteur natif du navigateur. `autoplayMuted` (vidéo de la médiathèque seulement) : lecture muette en
   * boucle tant que la vidéo est visible, jamais si le visiteur a demandé de réduire les animations ; sinon, lecture
   * au clic. Jamais de lecture automatique avec le son.
   */
  z
    .strictObject({
      type: z.literal('video'),
      source: z.enum(['youtube', 'vimeo', 'file']),
      url: z.string().trim().max(300).optional(),
      media: mediaKey.optional(),
      title: text(120).min(3),
      caption: text(200).optional(),
      autoplayMuted: z.boolean().default(false),
    })
    .refine((v) => (v.source === 'file' ? Boolean(v.media) : Boolean(v.url && (v.source === 'youtube' ? YOUTUBE_URL : VIMEO_URL).test(v.url))), {
      path: ['url'],
      message: 'Lien YouTube ou Vimeo invalide (ou vidéo de la médiathèque manquante).',
    })
    .refine((v) => !v.autoplayMuted || v.source === 'file', { path: ['autoplayMuted'], message: 'La lecture automatique muette concerne seulement les vidéos de la médiathèque.' }),
  /** Emplacement du contenu propre à la rubrique (simulateur, annuaire, résultats) : déplaçable, jamais supprimé */
  z.strictObject({ type: z.literal('main') }),
]);

/** Pages d'accueil de rubrique (blocs autour du contenu fonctionnel) : adresse « rubrique-<clé> ». */
export const RUBRIC_PAGE_PREFIX = 'rubrique-';

const seoFields = z.strictObject({
  title: text(70).optional(),
  description: text(170).optional(),
  ogImage: mediaKey.optional(),
  noindex: z.boolean().default(false),
  canonical: href.optional(),
});
export const seoSchema = seoFields.default({ noindex: false });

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
const basePageSchema = z.strictObject({ version: z.number().int().min(1), draftUpdatedAt: z.coerce.date().nullable() });
/** État de la page lu à l'ouverture de l'éditeur (facultatif) : l'enregistrement est refusé (409) s'il a changé. */
export type BasePage = z.output<typeof basePageSchema>;
/** `seo` sans valeur par défaut : absent, le référencement enregistré reste inchangé (A04-10). */
export const updatePageSchema = z.strictObject({ ...pageFields, seo: seoFields, base: basePageSchema }).omit({ type: true, locale: true }).partial();
/** Même état, en paramètres d'adresse (« Abandonner le brouillon » : DELETE sans corps). `draftUpdatedAt` absent : pas de brouillon. */
export const baseQuerySchema = z
  .strictObject({ version: z.coerce.number().int().min(1).optional(), draftUpdatedAt: z.coerce.date().optional() })
  .refine((q) => q.version !== undefined || q.draftUpdatedAt === undefined, { path: ['version'], message: 'Version de la page obligatoire avec la date du brouillon.' })
  .transform((q): BasePage | undefined => (q.version === undefined ? undefined : { version: q.version, draftUpdatedAt: q.draftUpdatedAt ?? null }));
/** Corps facultatif de « Publier le brouillon » et de « Restaurer une version ». */
export const publishDraftSchema = z.strictObject({ base: basePageSchema.optional() }).default({});

export const publishSchema = z.strictObject({ action: z.enum(['publish', 'schedule', 'unpublish', 'archive']), publishAt: z.coerce.date().optional() }).refine((v) => v.action !== 'schedule' || (v.publishAt && v.publishAt > new Date()), { path: ['publishAt'], message: 'Date de publication future obligatoire.' });

/** Menus du site : en-tête (rubriques principales, « Plus », boutons), pied de page (colonnes de liens). */
export const MENU_KEYS = ['header', 'header_more', 'header_actions', 'footer'] as const;
/**
 * Lien de menu : soit une rubrique (nom, description et adresse suivent le dictionnaire ; libellé facultatif pour un nom court),
 * soit un libellé + une adresse. `title` = infobulle ; `description` = ligne sous le libellé (menu « Plus », menu mobile).
 */
const menuLink = {
  rubric: z.enum(RUBRICS).optional(),
  label: text(40).min(1).optional(),
  href: href.optional(),
  title: text(80).optional(),
  description: text(120).optional(),
};
const linkOk = (v: { rubric?: string | undefined; label?: string | undefined; href?: string | undefined }) => Boolean(v.rubric || (v.label && v.href));
const menuChild = z.strictObject(menuLink).refine(linkOk, 'Choisissez une rubrique, ou saisissez un libellé et un lien.');
export const menuSchema = z.strictObject({
  items: z
    .array(
      z
        .strictObject({ ...menuLink, children: z.array(menuChild).max(12).default([]) })
        // Colonne du pied de page : un titre suffit si elle contient des liens
        .refine((v) => linkOk(v) || Boolean(v.label && v.children.length), 'Choisissez une rubrique, ou saisissez un libellé et un lien.'),
    )
    .max(12),
});


export const emailTemplateSchema = z.strictObject({ subject: text(150).min(3), body: z.string().max(10_000).transform(cleanHtml) });
/** Modèle d'e-mail saisi dans Contenus → E-mails automatiques (corps nettoyé par le service, selon le modèle). */
export const emailTemplateInputSchema = z.strictObject({ subject: text(150).min(3), preheader: text(150).optional(), body: z.string().max(10_000), buttonLabel: text(60).optional() });
