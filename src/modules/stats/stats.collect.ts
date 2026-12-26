import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { redis } from '../../shared/jobs/redis.js';
import { hashToken } from '../../shared/utils/crypto.js';
import { logger } from '../../shared/utils/logger.js';
import { ACCESS_COOKIE } from '../auth/cookies.js';
import { getActiveSession, verifyAccess } from '../auth/session.service.js';
import { getSetting, type SettingValue } from '../settings/settings.service.js';
import { cleanPageUrl, sanitizeProps, STATS_EVENTS, type StatsEventDef, type StatsEventName } from './stats.catalog.js';
import { umamiSend, umamiWebsiteId } from './stats.umami.js';

export type TrackingConfig = SettingValue<'stats.tracking'>;

// ------------------------------------------------------------------ Réglages (cache court : un événement = pas de requête SQL)

let cfgCache: { at: number; value: TrackingConfig } | null = null;
export async function trackingConfig(): Promise<TrackingConfig> {
  if (cfgCache && Date.now() - cfgCache.at < 30_000) return cfgCache.value;
  const value = await getSetting(db, 'stats.tracking');
  cfgCache = { at: Date.now(), value };
  return value;
}
export function invalidateTrackingConfig(): void {
  cfgCache = null;
}

/** Domaines mesurés : ceux des réglages + celui du site configuré (WEB_URL : développement, recette). */
function measuredHosts(cfg: TrackingConfig): Set<string> {
  const hosts = new Set(cfg.hosts);
  try {
    hosts.add(new URL(env.WEB_URL).hostname);
  } catch {
    /* WEB_URL est validé au démarrage */
  }
  return hosts;
}

/** Configuration publique lue par le site (aucun secret) : ce qui est mesuré et comment. */
export async function publicTrackingConfig() {
  const cfg = await trackingConfig();
  const active = cfg.enabled && Boolean(process.env.UMAMI_URL);
  const events = (Object.entries(STATS_EVENTS) as [StatsEventName, StatsEventDef][])
    .filter(([k, d]) => d.source === 'client' && !cfg.disabledEvents.includes(k))
    .map(([k]) => k);
  return {
    enabled: active,
    pageviews: active && cfg.pageviews,
    webVitals: active && cfg.webVitals,
    webVitalsSamplePct: cfg.webVitalsSamplePct,
    respectDoNotTrack: cfg.respectDoNotTrack,
    excludeExamples: cfg.excludeExamples,
    events: active ? events : [],
  };
}

// ------------------------------------------------------------------ Compteurs de santé de la collecte (Redis, 8 jours)

export type Outcome = 'sent' | 'failed' | 'disabled' | 'dnt' | 'staff' | 'example' | 'host' | 'unknown_event' | 'duplicate' | 'not_configured';
function bump(outcome: Outcome): void {
  const day = new Date().toISOString().slice(0, 10);
  const key = `stats:collecte:${day}`;
  void redis
    .multi()
    .hincrby(key, outcome, 1)
    .expire(key, 8 * 86_400)
    .exec()
    .catch(() => undefined);
}

export async function collectHealth(days = 7): Promise<{ day: string; counts: Record<string, number> }[]> {
  const out: { day: string; counts: Record<string, number> }[] = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    const raw = await redis.hgetall(`stats:collecte:${day}`).catch(() => ({}) as Record<string, string>);
    out.push({ day, counts: Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number(v)])) });
  }
  return out;
}

// ------------------------------------------------------------------ Envoi

export type Hit = {
  kind: 'pageview' | 'event' | 'vitals';
  name?: string;
  url: string;
  referrer?: string | undefined;
  screen?: string | undefined;
  language?: string | undefined;
  data?: unknown;
  vitals?: Partial<Record<'lcp' | 'inp' | 'cls' | 'fcp' | 'ttfb', number>> | undefined;
  /** Fiche d'exemple (données de démonstration) : jamais comptée si l'équipe l'a réglé ainsi. */
  example?: boolean | undefined;
};
export type HitContext = { ip?: string | undefined; userAgent?: string | undefined; staff: boolean; doNotTrack: boolean; origin: 'client' | 'server' };

/** Nombre d'envois en cours vers Umami : au-delà (Umami lent ou arrêté), les événements sont abandonnés. */
let inflight = 0;
const MAX_INFLIGHT = 200;

/** Provenance : domaine + chemin d'un site externe (jamais ses paramètres : requêtes de recherche, jetons). */
function cleanReferrer(raw: string | undefined, hosts: Set<string>): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    if (hosts.has(u.hostname)) {
      const p = cleanPageUrl(raw)?.split('?')[0];
      return p ? `${u.origin}${p}` : undefined;
    }
    return `${u.origin}${u.pathname.slice(0, 200)}`;
  } catch {
    return undefined;
  }
}

/**
 * « Afficher le numéro » puis « Appeler » : un seul contact. Même visiteur, même page, même canal : compté une fois par demi-heure. Seule une
 * empreinte est gardée, le temps de ce délai ; Redis indisponible : compté.
 */
async function contactAlreadyCounted(ctx: HitContext, url: string, data: Record<string, unknown>): Promise<boolean> {
  const key = hashToken(`contact:${JSON.stringify([ctx.ip, ctx.userAgent, data.fiche ?? url.split('?')[0], data.canal])}`);
  return (await redis.set(`stats:contact:${key}`, '1', 'EX', 30 * 60, 'NX').catch(() => 'OK')) === null;
}

/**
 * Applique les règles (activation, Do Not Track, équipe, fiches d'exemple, domaine, liste blanche) puis transmet à
 * Umami sans attendre sa réponse. Renvoie la décision (testée) ; l'envoi lui-même ne bloque jamais la requête.
 */
export async function dispatchHit(hit: Hit, ctx: HitContext): Promise<Outcome> {
  const outcome = await decideAndSend(hit, ctx);
  bump(outcome);
  return outcome;
}

async function decideAndSend(hit: Hit, ctx: HitContext): Promise<Outcome> {
  if (!process.env.UMAMI_URL) return 'not_configured';
  const cfg = await trackingConfig();
  if (!cfg.enabled) return 'disabled';
  if (ctx.doNotTrack && cfg.respectDoNotTrack) return 'dnt';
  if (ctx.staff && cfg.excludeStaff) return 'staff';
  if (hit.example && cfg.excludeExamples) return 'example';
  const hosts = measuredHosts(cfg);
  let page: URL;
  try {
    page = new URL(hit.url, env.WEB_URL);
  } catch {
    return 'host';
  }
  if (!hosts.has(page.hostname)) return 'host';
  const url = cleanPageUrl(page.toString());
  if (!url) return 'host';

  let body: { type: 'event' | 'performance'; payload: Record<string, unknown> };
  const base = {
    hostname: page.hostname,
    url,
    referrer: cleanReferrer(hit.referrer, hosts),
    screen: hit.screen,
    language: hit.language,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  };
  if (hit.kind === 'pageview') {
    if (!cfg.pageviews) return 'disabled';
    body = { type: 'event', payload: base };
  } else if (hit.kind === 'vitals') {
    if (!cfg.webVitals) return 'disabled';
    const v = hit.vitals ?? {};
    const vitals = Object.fromEntries(Object.entries(v).filter(([, n]) => typeof n === 'number' && Number.isFinite(n) && n >= 0));
    if (!Object.keys(vitals).length) return 'unknown_event';
    body = { type: 'performance', payload: { ...base, ...vitals } };
  } else {
    const name = hit.name ?? '';
    const def = (STATS_EVENTS as Record<string, StatsEventDef>)[name];
    // Un navigateur ne peut pas déclarer une conversion « serveur » (ni l'inverse) : chaque source a ses événements.
    if (!def || def.source !== ctx.origin) return 'unknown_event';
    if (cfg.disabledEvents.includes(name)) return 'disabled';
    const data = sanitizeProps(name, hit.data) ?? {};
    if (name === 'contact' && (await contactAlreadyCounted(ctx, url, data))) return 'duplicate';
    body = { type: 'event', payload: { ...base, name, ...(Object.keys(data).length ? { data } : {}) } };
  }
  if (inflight >= MAX_INFLIGHT) return 'failed';
  let website: string;
  try {
    website = await umamiWebsiteId(cfg.hosts[0]!);
  } catch {
    return 'failed';
  }
  body.payload.website = website;
  inflight++;
  void umamiSend(body, ctx.userAgent ?? '')
    .then((ok) => {
      if (!ok) bump('failed');
    })
    .finally(() => {
      inflight--;
    });
  return 'sent';
}

// ------------------------------------------------------------------ Contexte d'une requête

/** Do Not Track (DNT: 1) ou Global Privacy Control (Sec-GPC: 1). */
export function requestDoNotTrack(req: Request): boolean {
  return req.get('dnt') === '1' || req.get('sec-gpc') === '1';
}

/**
 * Membre de l'équipe Wisal connecté : type du compte lu en base (comme requireAuth), le jeton pouvant précéder un
 * passage en « équipe ». Une seule requête, et seulement si un cookie de session est présent.
 */
export async function requestIsStaff(req: Request): Promise<boolean> {
  if (req.auth) return req.auth.kind === 'staff';
  const token = req.cookies?.[ACCESS_COOKIE];
  if (typeof token !== 'string' || !token) return false;
  try {
    const claims = await verifyAccess(token);
    if (claims.kind === 'staff') return true;
    return (await getActiveSession(db, claims.sessionId, claims.userId))?.kind === 'staff';
  } catch {
    return false;
  }
}

/**
 * Page du site d'où vient l'appel à l'API, pour rattacher la conversion à la bonne page : en-tête X-Wisal-Page posé
 * par le site (chemin seul ; le Referer d'un appel vers api.<domaine> ne contient que l'origine), sinon Referer.
 */
function pageOf(req: Request): string {
  const page = req.get('x-wisal-page');
  if (page && page.length <= 500 && /^\/(?!\/)/.test(page)) {
    try {
      return new URL(page, env.WEB_URL).toString();
    } catch {
      /* chemin invalide : Referer */
    }
  }
  const ref = req.get('referer');
  if (ref) {
    try {
      const u = new URL(ref);
      if (u.origin === new URL(env.WEB_URL).origin) return u.toString();
    } catch {
      /* Referer invalide */
    }
  }
  return new URL('/', env.WEB_URL).toString();
}

/**
 * Événement serveur (conversion fiable). Avec la requête du visiteur : même session Umami que ses pages vues
 * (adresse IP et navigateur identiques), page d'origine = Referer. Sans requête (rappel de la banque) : session à part.
 * Ne lève jamais.
 */
export function trackServerEvent(name: StatsEventName, props: Record<string, unknown>, req?: Request): void {
  void (async () => {
    const ctx: HitContext = req
      ? { ip: req.ip, userAgent: req.get('user-agent'), staff: await requestIsStaff(req), doNotTrack: requestDoNotTrack(req), origin: 'server' }
      : { staff: false, doNotTrack: false, origin: 'server', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) WisalServeur/1.0' };
    await dispatchHit({ kind: 'event', name, url: req ? pageOf(req) : new URL('/', env.WEB_URL).toString(), data: props }, ctx);
  })().catch((err: unknown) => logger.warn({ err: (err as Error).message, name }, 'Événement de mesure non envoyé'));
}

// ------------------------------------------------------------------ Événements serveur déclenchés par les routes

type RouteEvent = { method: 'POST' | 'PUT'; path: RegExp; status?: number[]; event: StatsEventName; props: (req: Request) => Record<string, unknown> };
const body = (req: Request) => (req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {});
const rub = (r: string) => () => ({ rubrique: r });

/**
 * Conversions envoyées après une réponse réussie (2xx) : la transaction métier est validée, une erreur de validation
 * ou un refus n'est jamais compté. Les propriétés sont reprises du corps validé puis filtrées par le catalogue.
 */
export const ROUTE_EVENTS: RouteEvent[] = [
  { method: 'POST', path: /^\/api\/auth\/register$/, event: 'compte_cree', props: (r) => ({ type_compte: body(r).accountType, methode: 'mot_de_passe' }) },
  { method: 'POST', path: /^\/api\/auth\/google\/complete$/, event: 'compte_cree', props: (r) => ({ type_compte: body(r).accountType, methode: 'google' }) },
  { method: 'POST', path: /^\/api\/finance\/requests$/, event: 'dossier_financement', props: rub('finance') },
  { method: 'POST', path: /^\/api\/transfer\/listings\/[^/]+\/access$/, event: 'acces_dossier_cession', props: rub('transfer') },
  { method: 'POST', path: /^\/api\/supply\/quotes$/, event: 'devis_demande', props: rub('supply') },
  { method: 'POST', path: /^\/api\/projects$/, status: [201], event: 'devis_demande', props: (r) => ({ rubrique: body(r).rubric }) },
  { method: 'POST', path: /^\/api\/career\/jobs\/[^/]+\/apply$/, event: 'candidature_envoyee', props: rub('career') },
  { method: 'POST', path: /^\/api\/academy\/(sessions\/[^/]+\/register|courses\/[^/]+\/enroll)$/, event: 'inscription_formation', props: rub('academy') },
  { method: 'POST', path: /^\/api\/lab\/orders$/, event: 'bon_de_travail', props: rub('lab') },
  { method: 'POST', path: /^\/api\/supply\/checkout$/, event: 'commande_creee', props: (r) => ({ rubrique: 'supply', paiement: body(r).paymentMethod }) },
  { method: 'POST', path: /^\/api\/immo\/my-listings\/[^/]+\/submit$/, event: 'annonce_soumise', props: rub('immo') },
  { method: 'POST', path: /^\/api\/transfer\/my-listings\/[^/]+\/submit$/, event: 'annonce_soumise', props: rub('transfer') },
  { method: 'POST', path: /^\/api\/career\/my-jobs\/[^/]+\/submit$/, event: 'annonce_soumise', props: rub('career') },
  { method: 'POST', path: /^\/api\/academy\/manage\/courses\/[^/]+\/submit$/, event: 'annonce_soumise', props: rub('academy') },
  { method: 'POST', path: /^\/api\/equip\/my-resales$/, event: 'annonce_soumise', props: rub('equip') },
  { method: 'POST', path: /^\/api\/pros\/me\/profiles\/[^/]+\/submit$/, event: 'annonce_soumise', props: () => ({}) },
  { method: 'POST', path: /^\/api\/alerts$/, event: 'alerte_creee', props: (r) => ({ rubrique: body(r).rubric }) },
  { method: 'POST', path: /^\/api\/newsletter\/subscribe$/, event: 'newsletter', props: () => ({}) },
];

/**
 * Requête en cours (pour les événements émis depuis un service, ex. createLead). Oubliée à la fin de la réponse : Node garde ce contexte dans tout
 * ce qui s'ouvre pendant la requête (connexion à la base, connexion gardée ouverte), donc la requête et ses fichiers, jusqu'à 100 Mo.
 */
const requestScope = new AsyncLocalStorage<{ req: Request | undefined }>();

/**
 * Événement émis par un service métier APRÈS validation de sa transaction (ex. lead créé, quelle que soit la rubrique
 * ou la route) : rattaché au visiteur de la requête en cours s'il y en a une.
 */
export function trackServerEventInScope(name: StatsEventName, props: Record<string, unknown>): void {
  trackServerEvent(name, props, requestScope.getStore()?.req);
}

export const serverEventsMiddleware: RequestHandler = (req, res, next) => {
  if (req.method !== 'POST' && req.method !== 'PUT') return next();
  const encours: { req: Request | undefined } = { req };
  res.once('close', () => (encours.req = undefined));
  requestScope.run(encours, () => routeEvents(req, res, next));
};

function routeEvents(req: Request, res: Response, next: NextFunction) {
  const path = (req.originalUrl.split('?')[0] ?? '').replace(/\/+$/, '');
  const match = ROUTE_EVENTS.find((r) => r.method === req.method && r.path.test(path));
  if (!match) return next();
  res.on('finish', () => {
    const ok = match.status ? match.status.includes(res.statusCode) : res.statusCode >= 200 && res.statusCode < 300;
    if (!ok || res.locals.envoiRejoue) return;
    let props: Record<string, unknown> = {};
    try {
      props = match.props(req);
    } catch {
      /* corps inattendu : événement sans propriété */
    }
    trackServerEvent(match.event, props, req);
  });
  next();
}

// ------------------------------------------------------------------ Corps reçu du site

const urlStr = z.string().min(1).max(1000);
export const collectBody = z.strictObject({
  t: z.enum(['pageview', 'event', 'vitals']),
  u: urlStr,
  r: urlStr.optional(),
  s: z.string().regex(/^\d{2,5}x\d{2,5}$/).optional(),
  l: z.string().regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/).optional(),
  n: z.string().regex(/^[a-z_]{2,40}$/).optional(),
  d: z.record(z.string().regex(/^[a-z_]{1,30}$/), z.union([z.string().max(200), z.number(), z.boolean()])).optional()
    .refine((v) => !v || Object.keys(v).length <= 20, 'Trop de propriétés.'),
  x: z.boolean().optional(),
  v: z.strictObject({
    lcp: z.number().min(0).max(60_000).optional(),
    inp: z.number().min(0).max(60_000).optional(),
    cls: z.number().min(0).max(100).optional(),
    fcp: z.number().min(0).max(60_000).optional(),
    ttfb: z.number().min(0).max(60_000).optional(),
  }).optional(),
}).refine((b) => b.t !== 'event' || !!b.n, { path: ['n'], message: 'Nom d’événement requis.' })
  .refine((b) => b.t !== 'vitals' || !!b.v, { path: ['v'], message: 'Mesures requises.' });
export type CollectBody = z.infer<typeof collectBody>;
