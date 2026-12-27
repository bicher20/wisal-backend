import { z } from 'zod';

/**
 * Schéma des variables d'environnement de l'API et du worker, SANS effet de bord (ni dotenv, ni arrêt du processus) :
 * importé par src/config/env.ts (validation au démarrage) et par scripts/env-schema.ts, qui en tire env.schema.json
 * (contrat lu par le dépôt wisal-deploy pour vérifier que le compose fournit chaque variable obligatoire).
 * Après tout ajout ou changement de variable : npx tsx scripts/env-schema.ts --write (test en CI).
 */
export const envObjet = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  /** Adresse d'écoute (ex. 127.0.0.1 sur un poste). Vide : toutes les interfaces, comme avant. */
  HOST: z.string().trim().optional().transform((v) => (v ? v : undefined)),
  WEB_URL: z.url(),
  ADMIN_URL: z.url(),
  COOKIE_DOMAIN: z.string().optional().transform((v) => (v ? v : undefined)),
  /**
   * Jeton partagé avec le serveur du site (rendu côté serveur) : ses requêtes portent l'en-tête
   * X-Wisal-Internal et échappent à la limite globale (elles viennent toutes de la même IP).
   */
  API_INTERNAL_TOKEN: z.string().min(32, 'API_INTERNAL_TOKEN : 32 caractères minimum').optional().or(z.literal('').transform(() => undefined)),
  /**
   * Nombre de proxys de confiance devant l'API (Express « trust proxy »). Production : 1 (Caddy).
   * L'IP du visiteur est lue dans X-Forwarded-For uniquement au-delà de ces proxys.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  /** Revalidation immédiate du site après publication d'un contenu (route /api/revalidate du site). */
  SITE_REVALIDATE_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
  REVALIDATE_TOKEN: z.string().min(32, 'REVALIDATE_TOKEN : 32 caractères minimum').optional().or(z.literal('').transform(() => undefined)),

  DATABASE_URL: z.string().startsWith('postgres'),
  /** API : délai maximal d'une connexion ou d'une requête à la base (millisecondes), ensuite 503. Sans effet sur le worker ni les migrations. */
  DATABASE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(10_000),
  REDIS_URL: z.string().startsWith('redis'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET : 32 caractères minimum'),
  TOKEN_PEPPER: z.string().min(32, 'TOKEN_PEPPER : 32 caractères minimum'),

  RESEND_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  EMAIL_FROM: z.string().default('Wisal <noreply@mail.wisal.ma>'),
  /** Adresse publique des images des e-mails (logo). Défaut : <API_PUBLIC_URL>/email-assets. Injoignable = logo joint en ligne (CID). */
  EMAIL_ASSETS_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
  /** Recette uniquement : tous les e-mails partent vers cette adresse (destinataire d'origine rappelé dans l'objet). Vide en production. */
  EMAIL_REDIRECT_TO: z.email().optional().or(z.literal('').transform(() => undefined)),
  /**
   * E-mails envoyés par seconde en moyenne au plus, toutes priorités réunies. Limite de Resend : 10 requêtes par seconde et par équipe,
   * clés réunies (resend.com/docs/api-reference/introduction, lu le 24/12/2026). Une pointe peut atteindre le double moins un (`cadenceEmails`) :
   * 9 pour 5, sous la limite ; à partir de 6, elle peut la dépasser. Un refus 429 est repris 2 à 10 secondes plus tard, sans perte.
   */
  EMAIL_RATE_PER_SECOND: z.coerce.number().int().min(1).max(10).or(z.literal('').transform(() => 5)).default(5),
  /** Secret de signature des webhooks Resend (whsec_…). Vide = webhook refusé. */
  RESEND_WEBHOOK_SECRET: z.string().optional().transform((v) => (v ? v : undefined)),

  OPENFGA_API_URL: z.url(),
  OPENFGA_API_TOKEN: z.string().optional().transform((v) => (v ? v : undefined)),
  OPENFGA_STORE_ID: z.string().optional().transform((v) => (v ? v : undefined)),
  OPENFGA_MODEL_ID: z.string().optional().transform((v) => (v ? v : undefined)),

  /** Antivirus ClamAV (démon clamd, port 3310). Obligatoire en production pour les documents privés. */
  CLAMAV_HOST: z.string().optional().transform((v) => (v ? v : undefined)),
  CLAMAV_PORT: z.coerce.number().int().default(3310),
  // Adresse publique de l API (rappels et retours de la banque CMI) — obligatoire pour activer le paiement par carte
  API_PUBLIC_URL: z.url().optional(),
  /** Paiement par carte (CMI) : interrupteur, coupé par défaut. Les identifiants seuls n'ouvrent rien. */
  CMI_ENABLED: z.stringbool().default(false),
  /**
   * Mode test du CMI avec NODE_ENV=production : refusé par défaut, une carte de test donnerait de vrais crédits et de vraies commandes.
   * « true » en RECETTE seulement (elle tourne aussi avec NODE_ENV=production), jamais sur le vrai site.
   */
  CMI_TEST_AUTORISE: z.stringbool().default(false),
  // Paiement CMI : identifiants fournis par le CMI au client (contrat). Sans eux, le paiement par carte est désactivé.
  CMI_CLIENT_ID: z.string().optional().transform((v) => (v ? v : undefined)),
  CMI_STORE_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  CMI_GATEWAY_URL: z.url().default('https://testpayment.cmi.co.ma/fim/est3Dgate'),
  CMI_TEST_MODE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  /** « POSTAUTH » (capture immédiate d'une pré-autorisation) ou « APPROVED » selon le contrat CMI. */
  CMI_CALLBACK_RESPONSE: z.enum(['POSTAUTH', 'APPROVED']).default('POSTAUTH'),
  /** Connexion Google : identifiant client OAuth (public). Sans lui, le bouton Google est désactivé. */
  GOOGLE_CLIENT_ID: z.string().optional().transform((v) => (v ? v : undefined)),
  GOOGLE_JWKS_URL: z.url().default('https://www.googleapis.com/oauth2/v3/certs'),
  STORAGE_DRIVER: z.enum(['local']).default('local'),
  STORAGE_LOCAL_ROOT: z.string().default('./storage'),
  /** Fichier témoin de la dernière sauvegarde réussie (secondes Unix), écrit par le service « sauvegarde » ; vide = contrôle désactivé. */
  BACKUP_STATUS_FILE: z.string().optional().transform((v) => (v ? v : undefined)),
  MEDIA_PUBLIC_URL: z.url(),
  /** Géocodage (recherche d'adresse) : Photon auto-hébergé ; « maptiler » reste désactivé sans accord ; « none » coupe le service. */
  GEOCODER_PROVIDER: z.enum(['photon', 'maptiler', 'none']).default('photon'),
  /** URL interne de Photon (réseau Docker, jamais public). Vide = recherche d'adresse indisponible, placement manuel sur la carte. */
  PHOTON_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
  GEOCODER_TIMEOUT_MS: z.coerce.number().int().min(200).max(10_000).default(2500),
  GEOCODER_CACHE_TTL_S: z.coerce.number().int().min(0).default(7 * 24 * 3600),
  /** Santé (/health, /health/ready) : délai maximal de chaque vérification (base, Redis, outbox), en millisecondes. */
  HEALTH_CHECK_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(1000),
  /** /health/ready : âge maximal (secondes) du plus ancien message d'outbox non traité avant de déclarer l'API « non prête ». */
  HEALTH_OUTBOX_MAX_LAG_S: z.coerce.number().int().min(10).max(86_400).default(300),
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
  /**
   * Studio visuel (génération d'images, docs/00-decisions.md du 22/12/2026) : « factice » (image sharp déterministe, défaut,
   * aucun appel réseau), « sdcpp » (serveur stable-diffusion.cpp séparé, appelé en HTTP) ou « openai » (API d'images).
   */
  VISUELS_FOURNISSEUR: z.enum(['factice', 'sdcpp', 'openai']).default('factice'),
  /**
   * « factice » en production (NODE_ENV=production, recette comprise) : refusé par défaut, le studio se déclare indisponible
   * (des images factices ne doivent jamais pouvoir être validées puis publiées). « true » seulement pour essayer le studio
   * en recette, en connaissance de cause. Sans effet hors production.
   */
  VISUELS_FACTICE_AUTORISE: z.stringbool().default(false),
  /** Délai maximal d'un appel au fournisseur (millisecondes) ; 2 essais au plus. */
  VISUELS_DELAI_MS: z.coerce.number().int().min(1000).max(600_000).default(120_000),
  /** URL du serveur stable-diffusion.cpp (réseau interne, jamais public) et sa clé facultative (en-tête Bearer). */
  SDCPP_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
  SDCPP_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  /** Nom du modèle stable-diffusion.cpp consigné avec l'image (traçabilité), ex. « flux1-schnell-q4 ». */
  SDCPP_MODELE: z.string().trim().max(100).optional().or(z.literal('').transform(() => undefined)),
  /** API d'images OpenAI : clé serveur (jamais journalisée ni renvoyée) et modèle, à vérifier sur la documentation officielle. */
  OPENAI_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  VISUELS_OPENAI_MODELE: z.string().trim().max(100).optional().or(z.literal('').transform(() => undefined)),
  OPENAI_BASE_URL: z.url().default('https://api.openai.com/v1'),
});

/** Variables facultatives en développement mais obligatoires en production (contrôlées au démarrage). */
export const REQUISES_EN_PRODUCTION = {
  RESEND_API_KEY: 'obligatoire en production',
  CLAMAV_HOST: 'obligatoire en production (antivirus des documents)',
} as const;

export const envSchema = envObjet.superRefine((v, ctx) => {
  if (v.NODE_ENV !== 'production') return;
  for (const [cle, message] of Object.entries(REQUISES_EN_PRODUCTION)) {
    if (!v[cle as keyof typeof REQUISES_EN_PRODUCTION]) ctx.addIssue({ code: 'custom', path: [cle], message });
  }
});
