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

/**
 * Erreur écrite au journal. Drizzle recopie les valeurs de la requête dans son message, sa pile et `params` (adresse e-mail, téléphone,
 * empreinte du mot de passe…), PostgreSQL celle qui le gêne dans `detail` : la requête, le code et la contrainte suffisent.
 */
export function safeError(err: unknown, profondeur = 0): unknown {
  // Le journal des requêtes (pino-http) passe une copie déjà préparée : l'erreur d'origine est dans `raw`
  const source = err instanceof Error ? err : (err as { raw?: unknown } | null | undefined)?.raw;
  if (!(source instanceof Error)) return err;
  const { params: _p, detail: _d, where: _w, aggregateErrors: _a, ...out } = pino.stdSerializers.err(source) as ReturnType<typeof pino.stdSerializers.err> & Record<string, unknown>;
  const masquer = (texte: string, remplace: string) => {
    for (const k of ['message', 'stack'] as const) if (typeof out[k] === 'string') out[k] = out[k].split(texte).join(remplace);
  };
  for (let e: unknown = source, i = 0; e instanceof Error && i < 5; e = e.cause, i++) {
    const { params, code } = e as { params?: unknown; code?: unknown };
    if (Array.isArray(params)) masquer(`\nparams: ${String(params)}`, '\nparams: [masqué]');
    // Classe 22 de PostgreSQL : le message cite la valeur refusée entre guillemets
    if (typeof code === 'string' && /^22[0-9A-Z]{3}$/.test(code)) masquer(e.message, e.message.replace(/"[^]*"/, '"[masqué]"'));
  }
  const { errors } = source as { errors?: unknown };
  if (Array.isArray(errors)) out['errors'] = profondeur < 3 ? errors.map((e) => safeError(e, profondeur + 1)) : undefined;
  return out;
}

export const logger = pino({
  serializers: { err: (err: unknown) => safeError(err) },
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
