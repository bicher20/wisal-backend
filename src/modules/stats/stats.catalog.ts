import { z } from 'zod';
import { RUBRICS } from '../leads/leads.schema.js';
import { KINDS, MARKS, STEPS } from '../projets/projets.constants.js';

/**
 * Plan de marquage de Wisal (docs/rubriques/statistiques.md) : SEULE liste des événements acceptés et de leurs
 * propriétés. Tout événement ou propriété absent de ce catalogue est ignoré (liste blanche) : ni e-mail, ni téléphone, ni identifiant
 * de compte, ni texte de formulaire n'atteint l'outil de mesure. Seul texte libre : le terme cherché, qui peut contenir un nom tapé par
 * erreur ; l'admin ne montre que les termes vus au moins 3 fois (`TERM_MIN`).
 *
 * - `client` : envoyé par le site (navigateur) via POST /api/stats/collect ;
 * - `server` : envoyé par l'API après une action réussie (conversion fiable : non bloquable, jamais en double).
 * Chaque événement peut être coupé dans l'admin (Statistiques → Réglages) sans déploiement.
 */

// ------------------------------------------------------------------ Types de propriétés (valeurs nettoyées)

const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{0,59}$/);
const bool = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);
const rubrique = z.enum(RUBRICS);
/** Chemin d'une page publique du site (fiche, catégorie) : jamais de paramètres. */
const path = z.string().trim().max(160).regex(/^\/[a-z0-9/_-]*$/);
const etape = z.enum(STEPS);
/** Étapes d'un projet de cabinet, séparées par des virgules. */
const etapes = z.string().max(100).refine((v) => v.split(',').every((s) => (STEPS as readonly string[]).includes(s)));
const count = z.coerce.number().int().min(0).max(1_000_000);

/**
 * Terme de recherche nettoyé : minuscules, espaces réduits, 60 caractères au plus ; une adresse e-mail ou un numéro
 * (4 chiffres ou plus à la suite, ex. téléphone) rend le terme inutilisable → il est remplacé par « [masqué] ».
 */
export function cleanSearchTerm(raw: string): string | null {
  const t = raw.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (/@/.test(t) || /\d[\d\s.-]{3,}\d/.test(t) || /\d{4,}/.test(t)) return '[masqué]';
  // Pas de caractère de formule de tableur en tête (exports CSV)
  return t.replace(/^[=+\-@\t\r]+/, '').slice(0, 60) || null;
}
const term = z.string().max(200).transform((v, ctx) => {
  const c = cleanSearchTerm(v);
  if (!c) {
    ctx.addIssue({ code: 'custom', message: 'terme vide' });
    return z.NEVER;
  }
  return c;
});
/** Liste de clés de filtres utilisés (jamais leurs valeurs libres), ex. « ville,categorie,prix_max ». */
const filterKeys = z.string().trim().toLowerCase().max(200).regex(/^[a-z_]{1,30}(,[a-z_]{1,30}){0,14}$/);

type PropType = z.ZodType<unknown>;
export type StatsEventDef = {
  label: string;
  source: 'client' | 'server';
  /** Étape d'entonnoir (vue → contact → lead → conversion) à laquelle l'événement contribue. */
  funnel?: 'vue' | 'contact' | 'lead' | 'conversion';
  description: string;
  props: Record<string, PropType>;
};

const common = { rubrique, categorie: slug, ville: slug };

export const STATS_EVENTS = {
  // ---------------------------------------------------------------- Site (navigateur)
  recherche: {
    label: 'Recherche',
    source: 'client',
    description: 'Recherche ou changement de filtres sur une liste (rubrique, termes nettoyés, clés des filtres, nombre de résultats).',
    props: { ...common, terme: term, filtres: filterKeys, resultats: count },
  },
  recherche_sans_resultat: {
    label: 'Recherche sans résultat',
    source: 'client',
    description: 'Recherche qui ne renvoie aucun résultat : opportunité de contenu ou de référencement.',
    props: { ...common, terme: term, filtres: filterKeys },
  },
  fiche_vue: {
    label: 'Fiche consultée',
    source: 'client',
    funnel: 'vue',
    description: 'Affichage d’une fiche (annonce, offre, formation, produit, professionnel, laboratoire, article).',
    props: { ...common, fiche: path, a_la_une: bool, type: slug },
  },
  favori: {
    label: 'Favori',
    source: 'client',
    description: 'Ajout ou retrait d’un favori / d’une liste d’envies.',
    props: { rubrique, action: z.enum(['ajout', 'retrait']) },
  },
  contact: {
    label: 'Contact',
    source: 'client',
    funnel: 'contact',
    description: 'Numéro affiché, clic sur « Appeler », WhatsApp ou e-mail, formulaire envoyé, conversation ouverte. Même visiteur, même page, même canal : compté une fois par demi-heure.',
    props: { ...common, canal: z.enum(['telephone', 'whatsapp', 'email', 'formulaire', 'messagerie']), fiche: path },
  },
  partage: {
    label: 'Partage',
    source: 'client',
    description: 'Partage d’une page (WhatsApp, Facebook, LinkedIn, e-mail, copie du lien, partage natif).',
    props: { rubrique, reseau: z.enum(['whatsapp', 'facebook', 'linkedin', 'x', 'email', 'copie', 'natif']), fiche: path },
  },
  ajout_panier: {
    label: 'Ajout au panier',
    source: 'client',
    description: 'Produit ajouté au panier Fournitures.',
    props: { rubrique, categorie: slug, quantite: count },
  },
  simulation: {
    label: 'Simulation',
    source: 'client',
    description: 'Simulation de financement ou estimation de cabinet calculée.',
    props: { rubrique, type: slug },
  },
  etape_suivante: {
    label: 'Étape suivante choisie',
    source: 'client',
    description: 'Clic sur une étape suivante proposée sur une fiche : rubrique de départ, étape choisie.',
    props: { rubrique, vers: slug },
  },
  formulaire_commence: {
    label: 'Formulaire commencé',
    source: 'client',
    description: 'Première saisie dans un formulaire, une fois par affichage (rubrique, formulaire) ; jamais ce qui est saisi.',
    props: { rubrique, formulaire: slug },
  },
  formulaire_abandonne: {
    label: 'Formulaire abandonné',
    source: 'client',
    description: 'Page quittée après une première saisie, sans envoi réussi (rubrique, formulaire, numéro de la dernière étape vue).',
    props: { rubrique, formulaire: slug, etape: count },
  },
  video_lue: {
    label: 'Vidéo regardée',
    source: 'client',
    description: 'Vidéo lancée avec le son par le visiteur : rubrique et origine (YouTube, Vimeo ou fichier de Wisal).',
    props: { rubrique, source: z.enum(['youtube', 'vimeo', 'fichier']) },
  },
  connexion: {
    label: 'Connexion',
    source: 'client',
    description: 'Connexion réussie à l’espace (méthode : mot de passe, code par e-mail, Google).',
    props: { methode: z.enum(['mot_de_passe', 'code', 'google']) },
  },
  // ---------------------------------------------------------------- API (conversions fiables)
  compte_cree: {
    label: 'Compte créé',
    source: 'server',
    description: 'Inscription envoyée (type de compte).',
    props: { type_compte: slug, methode: z.enum(['mot_de_passe', 'google']) },
  },
  demande_envoyee: {
    label: 'Demande envoyée (lead)',
    source: 'server',
    funnel: 'lead',
    description: 'Lead créé : demande de devis, de visite, de dossier, de financement, de contact… (type de demande).',
    props: { rubrique, type: slug, invite: bool },
  },
  dossier_financement: {
    label: 'Dossier de financement',
    source: 'server',
    funnel: 'lead',
    description: 'Demande de financement déposée.',
    props: { rubrique },
  },
  acces_dossier_cession: {
    label: 'Accès à un dossier de cession',
    source: 'server',
    funnel: 'lead',
    description: 'Demande d’accès à la data room d’une cession (accord de confidentialité).',
    props: { rubrique },
  },
  devis_demande: {
    label: 'Demande de devis',
    source: 'server',
    funnel: 'lead',
    description: 'Devis Fournitures ou projet Aménagement / travaux envoyé.',
    props: { rubrique },
  },
  candidature_envoyee: {
    label: 'Candidature',
    source: 'server',
    funnel: 'lead',
    description: 'Candidature envoyée à une offre d’emploi.',
    props: { rubrique },
  },
  inscription_formation: {
    label: 'Inscription à une formation',
    source: 'server',
    funnel: 'lead',
    description: 'Inscription à une session ou à une formation Academy.',
    props: { rubrique },
  },
  bon_de_travail: {
    label: 'Bon de travail Lab',
    source: 'server',
    funnel: 'lead',
    description: 'Bon de travail envoyé à un laboratoire.',
    props: { rubrique },
  },
  projet_cree: {
    label: 'Projet de cabinet créé',
    source: 'server',
    description: 'Projet de cabinet créé (type, étapes gardées : celles qui ne sont pas « pas concerné »).',
    props: { type: z.enum(KINDS), etapes },
  },
  projet_etape: {
    label: 'Projet de cabinet : étape marquée',
    source: 'server',
    description: 'Étape marquée par le praticien : en cours, bloquée (sans la raison), réglée, pas concernée, ou rouverte.',
    props: { etape, marque: z.enum([...MARKS, 'rouverte']) },
  },
  projet_demande_rattachee: {
    label: 'Projet de cabinet : demande rattachée',
    source: 'server',
    description: 'Demande ou commande rattachée à un projet, dès le formulaire ou ensuite (étape).',
    props: { etape },
  },
  commande_creee: {
    label: 'Commande',
    source: 'server',
    funnel: 'conversion',
    description: 'Commande Fournitures passée (mode de paiement).',
    props: { rubrique, paiement: slug },
  },
  paiement_reussi: {
    label: 'Paiement réussi',
    source: 'server',
    funnel: 'conversion',
    description: 'Paiement par carte (CMI) confirmé par la banque : objet payé et montant (revenu en MAD).',
    props: { objet: slug, revenue: z.number().min(0).max(10_000_000), currency: z.literal('MAD') },
  },
  paiement_echoue: {
    label: 'Paiement échoué',
    source: 'server',
    description: 'Paiement refusé par la banque ou incohérent (motif technique, jamais le message de la banque).',
    props: { objet: slug, motif: z.enum(['refuse', 'montant', 'non_capturable']) },
  },
  annonce_soumise: {
    label: 'Annonce soumise',
    source: 'server',
    description: 'Annonce, offre, formation ou fiche envoyée à la publication (avant modération).',
    props: { rubrique },
  },
  alerte_creee: {
    label: 'Alerte créée',
    source: 'server',
    description: 'Alerte de recherche enregistrée.',
    props: { rubrique },
  },
  newsletter: {
    label: 'Inscription à la newsletter',
    source: 'server',
    description: 'Inscription à la lettre d’information.',
    props: {},
  },
} as const satisfies Record<string, StatsEventDef>;

export type StatsEventName = keyof typeof STATS_EVENTS;
export const STATS_EVENT_NAMES = Object.keys(STATS_EVENTS) as StatsEventName[];
export const CLIENT_EVENTS = STATS_EVENT_NAMES.filter((k) => STATS_EVENTS[k].source === 'client');
export const SERVER_EVENTS = STATS_EVENT_NAMES.filter((k) => STATS_EVENTS[k].source === 'server');

/**
 * Propriétés d'un événement réduites à la liste blanche du catalogue : une clé inconnue ou une valeur invalide est
 * ABANDONNÉE (l'événement part quand même avec ses propriétés valides). Renvoie null pour un événement inconnu.
 */
export function sanitizeProps(name: string, raw: unknown): Record<string, string | number | boolean> | null {
  if (!Object.hasOwn(STATS_EVENTS, name)) return null;
  const def = STATS_EVENTS[name as StatsEventName] as StatsEventDef;
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, schema] of Object.entries(def.props)) {
    if (!Object.hasOwn(raw, k)) continue;
    const v = (raw as Record<string, unknown>)[k];
    if (v === null || v === undefined || v === '') continue;
    const parsed = schema.safeParse(v);
    if (parsed.success && (typeof parsed.data === 'string' || typeof parsed.data === 'number' || typeof parsed.data === 'boolean')) out[k] = parsed.data;
  }
  return out;
}

/** Paramètres d'adresse conservés (campagnes) ; tous les autres sont retirés avant l'envoi. */
const KEPT_QUERY = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ref']);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Adresse d'une page nettoyée : chemin sans fragment ni paramètre (hors campagnes), identifiants techniques remplacés
 * (UUID → `:id`, jeton ou référence de 16 caractères et plus mêlant chiffres et lettres → `:ref`, nombre de 6 chiffres et
 * plus → `:n`). Renvoie null si l'adresse est invalide.
 */
export function cleanPageUrl(raw: string, base = 'https://wisal.ma'): string | null {
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const segments = u.pathname
    .slice(0, 300)
    .split('/')
    .map((s) => {
      let seg = s;
      try {
        seg = decodeURIComponent(s);
      } catch {
        /* segment mal encodé : gardé tel quel */
      }
      if (UUID.test(seg)) return ':id';
      if (/@/.test(seg)) return ':masque';
      if (seg.length >= 16 && /\d/.test(seg) && /[a-z]/i.test(seg) && !/-/.test(seg)) return ':ref';
      if (/^\d{6,}$/.test(seg)) return ':n';
      return encodeURIComponent(seg).replace(/%2F/gi, '/');
    });
  const kept = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (KEPT_QUERY.has(k) && v.length <= 100 && !/@/.test(v)) kept.set(k, v);
  const qs = kept.toString();
  return segments.join('/') + (qs ? `?${qs}` : '');
}
