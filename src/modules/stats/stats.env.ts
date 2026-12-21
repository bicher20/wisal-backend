import { z } from 'zod';
import { logger } from '../../shared/utils/logger.js';

/**
 * Variables d'environnement de la mesure d'audience (lues à chaque appel : aucune n'est obligatoire, leur absence
 * coupe proprement la fonction concernée — état « non connecté » dans l'admin).
 *
 * Gardées hors de src/config/env.ts (refonte du schéma d'environnement en cours par la séparation du déploiement) :
 * elles sont lues par `process.env.X`, donc listées dans les « variables directes » du contrat env.schema.json.
 *
 * - UMAMI_URL : adresse INTERNE du service Umami (réseau Docker, ex. http://umami:3000), jamais publique.
 * - UMAMI_WEBSITE_ID : identifiant du site dans Umami ; vide = recherché (ou créé) par domaine au premier appel.
 * - UMAMI_API_KEY (recommandé, « umami_… ») ou UMAMI_USERNAME + UMAMI_PASSWORD : lecture des statistiques par l'API.
 * - UMAMI_DASHBOARD_URL : adresse publique du tableau Umami natif (stats.wisal.ma, derrière Cloudflare Access).
 * - UMAMI_DATABASE_URL : base Umami, pour la purge selon la durée de conservation réglée dans l'admin (facultatif).
 * - GOOGLE_SEARCH_CONSOLE_CREDENTIALS : clé JSON du compte de service Google (JSON brut ou base64), collée par
 *   Marouane dans Dokploy — jamais dans le code ni dans le chat.
 */
const optional = z.string().trim().optional().transform((v) => (v ? v : undefined));
const schema = z.object({
  UMAMI_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
  UMAMI_WEBSITE_ID: z.uuid().optional().or(z.literal('').transform(() => undefined)),
  UMAMI_API_KEY: optional,
  UMAMI_USERNAME: optional,
  UMAMI_PASSWORD: optional,
  UMAMI_DASHBOARD_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
  UMAMI_DATABASE_URL: z.string().startsWith('postgres').optional().or(z.literal('').transform(() => undefined)),
  UMAMI_TIMEOUT_MS: z.coerce.number().int().min(200).max(30_000).default(4000),
  GOOGLE_SEARCH_CONSOLE_CREDENTIALS: optional,
  /** Points d'entrée Google (modifiables uniquement pour les tests). */
  GOOGLE_SEARCH_CONSOLE_BASE_URL: z.url().default('https://searchconsole.googleapis.com'),
});

export type StatsEnv = z.infer<typeof schema>;

let warned = false;
export function statsEnv(): StatsEnv {
  const parsed = schema.safeParse({
    UMAMI_URL: process.env.UMAMI_URL,
    UMAMI_WEBSITE_ID: process.env.UMAMI_WEBSITE_ID,
    UMAMI_API_KEY: process.env.UMAMI_API_KEY,
    UMAMI_USERNAME: process.env.UMAMI_USERNAME,
    UMAMI_PASSWORD: process.env.UMAMI_PASSWORD,
    UMAMI_DASHBOARD_URL: process.env.UMAMI_DASHBOARD_URL,
    UMAMI_DATABASE_URL: process.env.UMAMI_DATABASE_URL,
    UMAMI_TIMEOUT_MS: process.env.UMAMI_TIMEOUT_MS,
    GOOGLE_SEARCH_CONSOLE_CREDENTIALS: process.env.GOOGLE_SEARCH_CONSOLE_CREDENTIALS,
    GOOGLE_SEARCH_CONSOLE_BASE_URL: process.env.GOOGLE_SEARCH_CONSOLE_BASE_URL,
  });
  if (parsed.success) return parsed.data;
  if (!warned) {
    warned = true;
    logger.error({ issues: parsed.error.issues.map((i) => i.path.join('.')) }, 'Variables de la mesure d’audience invalides : statistiques désactivées');
  }
  return { UMAMI_TIMEOUT_MS: 4000, GOOGLE_SEARCH_CONSOLE_BASE_URL: 'https://searchconsole.googleapis.com' } as StatsEnv;
}
