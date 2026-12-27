import { jwtVerify } from 'jose';
import { ipKeyGenerator, MemoryStore, rateLimit, type ClientRateLimitInfo, type Logger, type Options, type Store } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { env, isTest } from '../../config/env.js';
import { redis } from '../jobs/redis.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

/**
 * Panne de Redis (décision du 22/12/2026, docs/00-decisions.md) :
 * - « open » : la limite est suspendue et la requête passe (panne journalisée) — API publique, formulaires, recherche ;
 * - « closed » : la requête est refusée en 503 (SERVICE_UNAVAILABLE) — connexion, inscription, mots de passe et codes
 *   de vérification : sans compteur, une attaque par force brute ne serait plus freinée ; génération d'images payante.
 * Sans ce choix, toute erreur du store remontait au gestionnaire d'erreurs : 500 sur toute l'API (limite globale).
 */
export type StoreFailureMode = 'open' | 'closed';

/** Commande Redis brute (interface de rate-limit-redis) ; injectable pour simuler une panne en test. */
export type SendCommand = (command: string, ...args: string[]) => Promise<RedisReply>;

/** Une commande de limite plus lente que ce délai est traitée comme une panne : un Redis figé ne bloque pas l'API. */
export const RATE_LIMIT_REDIS_TIMEOUT_MS = 500;

const redisSend: SendCommand = (command, ...args) => redis.call(command, ...args) as Promise<RedisReply>;

function bounded(send: SendCommand): SendCommand {
  return (command, ...args) => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Redis : pas de réponse en ${RATE_LIMIT_REDIS_TIMEOUT_MS} ms`)), RATE_LIMIT_REDIS_TIMEOUT_MS);
    });
    return Promise.race([send(command, ...args), timeout]).finally(() => clearTimeout(timer));
  };
}

/** Journal de panne : une ligne par limite et par minute au plus (une panne de Redis ne doit pas noyer les journaux). */
class FailureReporter {
  private last: { at: number; suppressed: number } | undefined;
  constructor(
    private readonly name: string,
    private readonly mode: StoreFailureMode,
  ) {}
  report(err: unknown) {
    const now = Date.now();
    if (this.last && now - this.last.at < 60_000) {
      this.last.suppressed++;
      return;
    }
    const suppressed = this.last?.suppressed ?? 0;
    this.last = { at: now, suppressed: 0 };
    logger.error(
      { err, limiter: this.name, mode: this.mode, suppressed },
      this.mode === 'open' ? 'limite de tentatives suspendue : Redis indisponible (fail-open)' : 'limite de tentatives indisponible : requête refusée (fail-closed)',
    );
  }
}

/** Erreur renvoyée par une limite « closed » quand Redis est indisponible. */
export function rateLimitUnavailable() {
  return new AppError(503, 'SERVICE_UNAVAILABLE', 'Service momentanément indisponible. Réessayez dans quelques instants.');
}

/** Store Redis qui applique le mode de panne choisi (et borne chaque commande dans le temps). */
class GuardedRedisStore implements Store {
  private readonly inner: RedisStore;
  private readonly failures: FailureReporter;
  readonly localKeys = false;
  constructor(
    private readonly name: string,
    private readonly mode: StoreFailureMode,
    send: SendCommand,
  ) {
    this.inner = new RedisStore({ prefix: `rl:${name}:`, sendCommand: bounded(send) });
    this.failures = new FailureReporter(name, mode);
  }
  get prefix() {
    return this.inner.prefix;
  }
  async init(options: Options) {
    // Redis absent au démarrage : les scripts seront rechargés à la première requête (NOSCRIPT)
    await this.inner.init(options).catch((err: unknown) => logger.warn({ err, limiter: this.name }, 'limite de tentatives : scripts Redis non chargés au démarrage (nouvel essai à la première requête)'));
  }
  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    return this.inner.get(key).catch(() => undefined);
  }
  async increment(key: string): Promise<ClientRateLimitInfo> {
    try {
      return await this.inner.increment(key);
    } catch (err) {
      this.failures.report(err);
      // « open » : erreur relancée puis ignorée par passOnStoreError ; « closed » : 503 propre via le gestionnaire d'erreurs
      throw this.mode === 'closed' ? rateLimitUnavailable() : err;
    }
  }
  async decrement(key: string) {
    await this.inner.decrement(key).catch((err: unknown) => this.failures.report(err));
  }
  async resetKey(key: string) {
    await this.inner.resetKey(key).catch((err: unknown) => this.failures.report(err));
  }
}

/** La panne est déjà journalisée (avec limitation) par GuardedRedisStore : message en double d'express-rate-limit ignoré. */
const limiterLogger: Logger = {
  error: (err, msg) => {
    if (msg?.startsWith('express-rate-limit: error from store')) return;
    logger.error({ err }, msg ?? 'express-rate-limit');
  },
  warn: (err, msg) => logger.warn({ err }, msg ?? 'express-rate-limit'),
};

/**
 * Options de stockage d'une limite : Redis partagé (production) avec le mode de panne `mode`.
 * En test, mémoire (comme avant) sauf si `send` est fourni : client Redis bouchonné pour simuler une panne.
 */
export function redisBacked(name: string, mode: StoreFailureMode, send?: SendCommand): Partial<Options> {
  if (isTest && !send) return {};
  return { store: new GuardedRedisStore(name, mode, send ?? redisSend), passOnStoreError: mode === 'open', logger: limiterLogger };
}

const testStores: MemoryStore[] = [];
/** Tests uniquement : remet à zéro les compteurs partagés (limite globale, connexion et envois sans connexion). */
export async function resetLoginCodeLimitsForTests() {
  await Promise.all(testStores.map((s) => s.resetAll()));
}
function testStore(send: SendCommand | undefined): Partial<Options> {
  if (!isTest || send) return {};
  const store = new MemoryStore();
  testStores.push(store);
  return { store };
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
 * Compte connecté, d'après la signature du jeton d'accès (15 min) et sans lire la base : le compteur global passe avant tout le reste.
 * Jeton absent, faux ou expiré : l'adresse IP compte. Une session révoquée garde son compteur jusqu'à l'expiration, sans autre droit.
 */
const accessKey = new TextEncoder().encode(env.JWT_SECRET);
async function accountOf(req: Request): Promise<string | undefined> {
  const token: unknown = req.cookies?.wisal_at;
  if (typeof token !== 'string' || !token) return undefined;
  return jwtVerify(token, accessKey, { issuer: 'wisal', algorithms: ['HS256'] }).then(({ payload }) => (typeof payload.sid === 'string' ? payload.sub : undefined), () => undefined);
}

/** Lectures et écritures par quart d'heure : raisons des nombres dans docs/00-decisions.md (27/12/2026). */
export const GLOBAL_READS = 3000;
export const GLOBAL_WRITES = 600;

/**
 * Limite globale sur toute l'API, par compte connecté, sinon par IP du visiteur ; lectures et écritures comptées à part, pour qu'une
 * série de pages ne bloque ni un formulaire ni toute une équipe derrière la même adresse. Les requêtes internes du site en sont exemptées :
 * toutes ses pages rendues côté serveur viennent de la même IP (le conteneur du site) et
 * brideraient sinon le site entier.
 */
export function createGlobalLimiter(writes = GLOBAL_WRITES, token?: string, send?: SendCommand, reads = writes): RequestHandler {
  const forWrites = globalCounter('global', writes, token, send);
  const forReads = globalCounter('global-read', reads, token, send);
  return (req, res, next) => void (['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? forReads : forWrites)(req, res, next);
}
function globalCounter(name: string, limit: number, token: string | undefined, send: SendCommand | undefined) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message,
    ...redisBacked(name, 'open', send),
    ...testStore(send),
    skip: (req) => isInternalRequest(req, token ?? env.API_INTERNAL_TOKEN),
    keyGenerator: async (req) => {
      const userId = await accountOf(req);
      return userId ? `u:${userId}` : ipKeyGenerator(req.ip ?? '');
    },
  });
}
export const globalLimiter = createGlobalLimiter(GLOBAL_WRITES, undefined, undefined, GLOBAL_READS);

/** Estimation de valeur d'un cabinet (Transfer) : limite dédiée, indépendante de la connexion. */
export const valuationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: isTest ? 1000 : 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  ...redisBacked('valuation', 'open'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Identité du compte visé quand la requête ne contient ni email ni session (ex. défi de connexion signé). */
export type AuthIdentity = (req: Request) => Promise<string | undefined> | string | undefined;

/**
 * Clé de la limite renforcée : IP + identité du compte visé, pour qu'une IP partagée (réseau d'une faculté,
 * d'un centre dentaire, NAT d'opérateur) ne bloque pas tous ses utilisateurs à la fois.
 * Identité = compte du défi de connexion signé (`identify`), sinon email du corps, sinon utilisateur connecté (requireAuth avant le
 * limiteur). Le défi passe avant le corps, libre : un email différent à chaque envoi donnerait un compteur neuf. Sans identité : IP seule.
 */
export async function authLimitKey(req: Request, identify?: AuthIdentity): Promise<string> {
  const ip = ipKeyGenerator(req.ip ?? '');
  const id = identify ? await Promise.resolve(identify(req)).catch(() => undefined) : undefined;
  if (id) return `${ip}|u:${id}`;
  const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
  if (email) return `${ip}|${email}`;
  return req.auth?.userId ? `${ip}|u:${req.auth.userId}` : `${ip}|`;
}

/** Limite renforcée : connexion, inscription, OTP, mot de passe oublié, actions sensibles. 10 / 15 min par IP et par compte. */
export function createAuthLimiter(identify?: AuthIdentity, limit = isTest ? 1000 : 10, send?: SendCommand) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message,
    ...redisBacked('auth', 'closed', send),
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
  ...redisBacked('guest-ip', 'open'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Liens signés sans connexion (accords de partage, invitations) : lecture et réponse, par IP. */
export const consentLinkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: isTest ? 1000 : 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  ...redisBacked('signed-link', 'open'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Contact d'annonce sans compte : 5 demandes par heure et par email. */
export const guestContactEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  ...redisBacked('guest-email', 'open'),
  keyGenerator: (req) => (typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim().slice(0, 254) : 'sans-email'),
});

/** Wisal Lab : 30 bons de travail par heure et par compte (évite les envois en rafale). */
export const labOrderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: isTest ? 5 : 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  ...redisBacked('lab-order', 'open'),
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
  ...redisBacked('geo', 'open'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/** Signal d'affichage de carte Google (compteur de quota) : 30 par minute et par IP. Un abus ne peut que basculer plus tôt sur la carte Wisal. */
export const geoUsageLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: isTest ? 20 : 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  ...redisBacked('geo-usage', 'open'),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/**
 * Connexion par code e-mail et autres envois sans connexion : limites séparées par IP et par adresse email,
 * en plus de `authLimiter`. La demande de code est la plus surveillée (envoi d'emails), la vérification
 * est en plus bornée par les 5 essais par code.
 */
export function createLoginCodeLimiter(name: string, windowMs: number, limit: number, by: 'ip' | 'email', send?: SendCommand, mode: StoreFailureMode = 'closed') {
  const store = testStore(send);
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message,
    ...redisBacked(name, mode, send),
    ...store,
    keyGenerator: (req) =>
      by === 'ip' ? ipKeyGenerator(req.ip ?? '') : typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim().slice(0, 254) : 'sans-email',
  });
}
const HOUR = 60 * 60 * 1000;
/** 5 codes demandés par heure et par email ; 30 par heure et par IP. */
export const loginCodeRequestEmailLimiter = createLoginCodeLimiter('login-code-req-email', HOUR, 5, 'email');
export const loginCodeRequestIpLimiter = createLoginCodeLimiter('login-code-req-ip', HOUR, 30, 'ip');
/**
 * Toute route sans connexion qui envoie un e-mail à une adresse saisie : inscription, code renvoyé, mot de passe oublié, lettre
 * d'information. Par adresse IP seule : `authLimiter` donne un compteur neuf à chaque adresse e-mail inventée.
 */
export const emailIpLimiter = createLoginCodeLimiter('email-ip', HOUR, 30, 'ip');
/** Connexion par mot de passe (qui peut envoyer un code) : un même mot de passe essayé sur beaucoup de comptes. */
export const loginIpLimiter = createLoginCodeLimiter('login-ip', HOUR, 100, 'ip');
/** 10 vérifications par heure et par email ; 60 par heure et par IP. */
export const loginCodeVerifyEmailLimiter = createLoginCodeLimiter('login-code-verify-email', HOUR, 10, 'email');
export const loginCodeVerifyIpLimiter = createLoginCodeLimiter('login-code-verify-ip', HOUR, 60, 'ip');

/** Signalements d'un visiteur sans compte : compteur à part, pour que signaler n'empêche pas de contacter. */
export const guestReportIpLimiter = createLoginCodeLimiter('guest-report-ip', HOUR, 10, 'ip', undefined, 'open');

/** Suggestions de recherche (une requête par frappe après délai côté site) → 60 par minute et par IP ; le site (SSR) en est exempté. */
export const searchSuggestLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: isTest ? 1000 : 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  ...redisBacked('search-suggest', 'open'),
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
  ...redisBacked('tags', 'open'),
  skip: (req) => isInternalRequest(req),
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
});

/**
 * Studio visuel : 20 générations d'images par heure et par membre de l'équipe (appels payants ou coûteux en calcul).
 * « closed » : sans compteur (Redis arrêté), aucune génération n'est lancée (A11-2). Le budget mensuel, tenu en base,
 * reste la borne de dépense.
 */
export function createVisuelsLimiter(limit = isTest ? 1000 : 20, send?: SendCommand) {
  return rateLimit({
    windowMs: 60 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message,
    ...redisBacked('visuels', 'closed', send),
    skipFailedRequests: true,
    keyGenerator: (req) => (req as { auth?: { userId: string } }).auth?.userId ?? ipKeyGenerator(req.ip ?? ''),
  });
}
export const visuelsLimiter = createVisuelsLimiter();
