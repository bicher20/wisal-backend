import { ipKeyGenerator, MemoryStore, rateLimit, type Options } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { env, isTest } from '../../config/env.js';
import { redis } from '../jobs/redis.js';

function store(prefix: string): Options['store'] | undefined {
  if (isTest) return undefined; // mémoire en test
  return new RedisStore({
    prefix: `rl:${prefix}:`,
    sendCommand: (command: string, ...args: string[]) =>
      redis.call(command, ...args) as Promise<RedisReply>,
  });
}

const message = { code: 'TOO_MANY_REQUESTS', message: 'Trop de tentatives. Réessayez plus tard.' };

/**
 * Vrai si la requête vient du serveur du site (rendu côté serveur) : en-tête X-Wisal-Internal égal à
 * API_INTERNAL_TOKEN, comparé en temps constant. Sans jeton configuré, aucune requête n'est interne.
 */
export function isInternalRequest(req: Request, token: string | undefined = env.API_INTERNAL_TOKEN): boolean {
  if (!token) return false;
  const given = req.get('x-wisal-internal');
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Limite globale sur toute l'API, par IP du visiteur. Les requêtes internes du site en sont exemptées :
 * toutes ses pages rendues côté serveur viennent de la même IP (le conteneur du site) et
 * brideraient sinon le site entier.
 */
export function createGlobalLimiter(limit = 600, token?: string) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message,
    store: store('global'),
    skip: (req) => isInternalRequest(req, token ?? env.API_INTERNAL_TOKEN),
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
  });
}
export const globalLimiter = createGlobalLimiter();

/** Estimation de valeur d'un cabinet (Transfer) : limite dédiée, indépendante de la connexion. */
export const valuationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: isTest ? 1000 : 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('valuation'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Identité du compte visé quand la requête ne contient ni email ni session (ex. défi de connexion signé). */
export type AuthIdentity = (req: Request) => Promise<string | undefined> | string | undefined;

/**
 * Clé de la limite renforcée : IP + identité du compte visé, pour qu'une IP partagée (réseau d'une faculté,
 * d'un centre dentaire, NAT d'opérateur) ne bloque pas tous ses utilisateurs à la fois.
 * Identité = email du corps, sinon utilisateur connecté (requireAuth avant le limiteur), sinon `identify`
 * (compte du défi de connexion). Sans identité : IP seule, comme avant.
 */
export async function authLimitKey(req: Request, identify?: AuthIdentity): Promise<string> {
  const ip = ipKeyGenerator(req.ip ?? '');
  const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
  if (email) return `${ip}|${email}`;
  if (req.auth?.userId) return `${ip}|u:${req.auth.userId}`;
  const id = identify ? await Promise.resolve(identify(req)).catch(() => undefined) : undefined;
  return id ? `${ip}|u:${id}` : `${ip}|`;
}

/** Limite renforcée : connexion, inscription, OTP, mot de passe oublié, actions sensibles. 10 / 15 min par IP et par compte. */
export function createAuthLimiter(identify?: AuthIdentity, limit = isTest ? 1000 : 10) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message,
    store: store('auth'),
    keyGenerator: (req) => authLimitKey(req, identify),
  });
}
export const authLimiter = createAuthLimiter();

/** Contact d'annonce sans compte : par adresse IP (plusieurs visiteurs peuvent partager une IP). */
export const guestContactIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: isTest ? 30 : 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('guest-ip'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Contact d'annonce sans compte : 5 demandes par heure et par email. */
export const guestContactEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('guest-email'),
  keyGenerator: (req) => (typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim().slice(0, 254) : 'sans-email'),
});

/** Wisal Lab : 30 bons de travail par heure et par compte (évite les envois en rafale). */
export const labOrderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: isTest ? 5 : 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('lab-order'),
  skipFailedRequests: true,
  keyGenerator: (req) => (req as { auth?: { userId: string } }).auth?.userId ?? ipKeyGenerator(req.ip ?? ''),
});

/** Recherche d'adresse : autocomplétion (une requête par frappe après délai) → 60 par minute et par IP. */
export const geoLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: isTest ? 1000 : 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('geo'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Signal d'affichage de carte Google (compteur de quota) : 30 par minute et par IP. Un abus ne peut que basculer plus tôt sur la carte Wisal. */
export const geoUsageLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: isTest ? 20 : 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('geo-usage'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/**
 * Connexion par code e-mail (sans mot de passe) : limites séparées par IP et par adresse email,
 * en plus de `authLimiter`. La demande de code est la plus surveillée (envoi d'emails), la vérification
 * est en plus bornée par les 5 essais par code.
 */
const loginCodeTestStores: MemoryStore[] = [];
/** Tests uniquement : remet à zéro les compteurs de la connexion par code. */
export async function resetLoginCodeLimitsForTests() {
  await Promise.all(loginCodeTestStores.map((s) => s.resetAll()));
}
function loginCodeLimiter(name: string, windowMs: number, limit: number, by: 'ip' | 'email') {
  let testStore: MemoryStore | undefined;
  if (isTest) loginCodeTestStores.push((testStore = new MemoryStore()));
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message,
    store: testStore ?? store(name),
    keyGenerator: (req) =>
      by === 'ip' ? ipKeyGenerator(req.ip ?? '') : typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim().slice(0, 254) : 'sans-email',
  });
}
const HOUR = 60 * 60 * 1000;
/** 5 codes demandés par heure et par email ; 30 par heure et par IP. */
export const loginCodeRequestEmailLimiter = loginCodeLimiter('login-code-req-email', HOUR, 5, 'email');
export const loginCodeRequestIpLimiter = loginCodeLimiter('login-code-req-ip', HOUR, 30, 'ip');
/** 10 vérifications par heure et par email ; 60 par heure et par IP. */
export const loginCodeVerifyEmailLimiter = loginCodeLimiter('login-code-verify-email', HOUR, 10, 'email');
export const loginCodeVerifyIpLimiter = loginCodeLimiter('login-code-verify-ip', HOUR, 60, 'ip');

/** Suggestions de recherche (une requête par frappe après délai côté site) → 60 par minute et par IP ; le site (SSR) en est exempté. */
export const searchSuggestLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: isTest ? 1000 : 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('search-suggest'),
  skip: (req) => isInternalRequest(req),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Tags : autocomplétion, pages tag et suggestions croisées (lectures publiques fréquentes), par IP ; le site (SSR) en est exempté. */
export const tagsLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: isTest ? 1000 : 300,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('tags'),
  skip: (req) => isInternalRequest(req),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Studio visuel : 20 générations d'images par heure et par membre de l'équipe (appels payants ou coûteux en calcul). */
export const visuelsLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: isTest ? 1000 : 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('visuels'),
  skipFailedRequests: true,
  keyGenerator: (req) => (req as { auth?: { userId: string } }).auth?.userId ?? ipKeyGenerator(req.ip ?? ''),
});