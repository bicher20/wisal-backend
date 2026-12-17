import 'dotenv/config';
import { z } from 'zod';

/**
 * Variables d'environnement validées au démarrage.
 * Une variable manquante ou invalide arrête le processus immédiatement.
 */
const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    WEB_URL: z.url(),
    ADMIN_URL: z.url(),
    COOKIE_DOMAIN: z.string().optional().transform((v) => (v ? v : undefined)),

    DATABASE_URL: z.string().startsWith('postgres'),
    REDIS_URL: z.string().startsWith('redis'),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET : 32 caractères minimum'),
    TOKEN_PEPPER: z.string().min(32, 'TOKEN_PEPPER : 32 caractères minimum'),

    RESEND_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
    EMAIL_FROM: z.string().default('Wisal <noreply@mail.wisal.ma>'),

    OPENFGA_API_URL: z.url(),
    OPENFGA_API_TOKEN: z.string().optional().transform((v) => (v ? v : undefined)),
    OPENFGA_STORE_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    OPENFGA_MODEL_ID: z.string().optional().transform((v) => (v ? v : undefined)),

    /** Antivirus ClamAV (démon clamd, port 3310). Obligatoire en production pour les documents privés. */
    CLAMAV_HOST: z.string().optional().transform((v) => (v ? v : undefined)),
    CLAMAV_PORT: z.coerce.number().int().default(3310),
    /** Connexion Google : identifiant client OAuth (public). Sans lui, le bouton Google est désactivé. */
    GOOGLE_CLIENT_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    GOOGLE_JWKS_URL: z.url().default('https://www.googleapis.com/oauth2/v3/certs'),
    STORAGE_DRIVER: z.enum(['local']).default('local'),
    STORAGE_LOCAL_ROOT: z.string().default('./storage'),
    MEDIA_PUBLIC_URL: z.url(),
    /** Géocodage (recherche d'adresse) : Photon auto-hébergé ; « maptiler » reste désactivé sans accord ; « none » coupe le service. */
    GEOCODER_PROVIDER: z.enum(['photon', 'maptiler', 'none']).default('photon'),
    /** URL interne de Photon (réseau Docker, jamais public). Vide = recherche d'adresse indisponible, placement manuel sur la carte. */
    PHOTON_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
    GEOCODER_TIMEOUT_MS: z.coerce.number().int().min(200).max(10_000).default(2500),
    GEOCODER_CACHE_TTL_S: z.coerce.number().int().min(0).default(7 * 24 * 3600),
    /** Langues importées dans la base Photon (les dumps officiels contiennent fr et en ; ar seulement si importé). */
    GEOCODER_LANGUAGES: z
      .string()
      .default('fr,en')
      .transform((v) => v.split(',').map((x) => x.trim()).filter((x): x is 'fr' | 'ar' | 'en' => x === 'fr' || x === 'ar' || x === 'en')),
    /**
     * Google Maps Platform (décision du 17/12/2026 : Google d'abord, bascule automatique sur notre système hébergé à 80 % du quota gratuit).
     * Clé navigateur : publique par nature, OBLIGATOIREMENT restreinte par référent HTTP (wisal.ma, *.wisal.ma, localhost) et aux API Maps JavaScript.
     * Clé serveur : jamais exposée, restreinte par adresse IP du serveur et aux API Places (New) (+ Geocoding si activé).
     * Sans clé : le site utilise automatiquement la carte hébergée et Photon.
     */
    GOOGLE_MAPS_BROWSER_KEY: z.string().trim().max(200).optional().or(z.literal('').transform(() => undefined)),
    GOOGLE_MAPS_MAP_ID: z.string().trim().max(100).optional().or(z.literal('').transform(() => undefined)),
    GOOGLE_PLACES_API_KEY: z.string().trim().max(200).optional().or(z.literal('').transform(() => undefined)),
    /** Recherche inverse via Google Geocoding (désactivée par défaut : Photon s'en charge, sans coût). */
    GOOGLE_GEOCODING_ENABLED: z.stringbool().default(false),
    /** Point d'entrée de l'API Places (New) — modifiable uniquement pour les tests. */
    GOOGLE_PLACES_BASE_URL: z.url().default('https://places.googleapis.com'),
    GOOGLE_GEOCODING_BASE_URL: z.url().default('https://maps.googleapis.com'),
    GOOGLE_TIMEOUT_MS: z.coerce.number().int().min(200).max(10_000).default(3000),
    /** Archive PMTiles de la carte hébergée (ex. https://tiles.wisal.ma/morocco/current.pmtiles) ; vide = pas de carte de secours. */
    TILES_PUBLIC_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
  })
  .superRefine((v, ctx) => {
    if (v.NODE_ENV === 'production' && !v.RESEND_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'obligatoire en production' });
    }
    if (v.NODE_ENV === 'production' && !v.CLAMAV_HOST) {
      ctx.addIssue({ code: 'custom', path: ['CLAMAV_HOST'], message: 'obligatoire en production (antivirus des documents)' });
    }
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Le logger dépend de cette config : sortie brute volontaire.
  process.stderr.write(`Configuration invalide :\n${z.prettifyError(parsed.error)}\n`);
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
