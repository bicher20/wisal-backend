import { pino } from 'pino';
import { env, isProd, isTest } from '../../config/env.js';

/** Champs jamais écrits en clair dans les journaux (secrets, jetons, mots de passe). */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  // Jeton partagé site ↔ API (rendus serveur) : présent sur chaque requête du site, jamais dans les journaux
  'req.headers["x-wisal-internal"]',
  'req.headers["x-cart-token"]',
  'req.query.email',
  // Lien de désinscription (/api/emails/unsubscribe?t=…) : le jeton contient l'adresse email encodée en base64url
  'req.query.t',
  'req.query.token',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.code',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  '*.credential',
];

export const logger = pino({
  level: isTest ? 'silent' : isProd ? 'info' : 'debug',
  base: { service: 'wisal-backend', env: env.NODE_ENV },
  redact: { paths: REDACT_PATHS, censor: '[masqué]' },
  ...(isProd || isTest ? {} : { transport: { target: 'pino-pretty', options: { colorize: true } } }),
});

/**
 * Adresse de la requête pour les journaux, sans données personnelles ni jetons :
 * adresse email en paramètre (suivi de commande ou de paiement sans compte), lien signé de téléchargement (/api/files/<jeton>)
 * et jeton de désinscription (`t`, adresse email encodée).
 */
export function safeLogUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  return url
    .replace(/^(\/api\/files\/)[^/?#]+/, '$1[masqué]')
    .replace(/([?&](?:email|token|t)=)[^&#]*/gi, '$1[masqué]');
}

/** Identifiant de requête fourni par le client (X-Request-Id) : accepté seulement s'il est court et sans caractère spécial. */
export function safeRequestId(given: unknown): string | undefined {
  return typeof given === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(given) ? given : undefined;
}
