import { logger } from '../../shared/utils/logger.js';
import { statsEnv } from './stats.env.js';

/**
 * Client de l'API Umami (v3, auto-hébergé sur le réseau interne). Lecture : clé d'API (`Authorization: Bearer umami_…`)
 * ou compte de lecture (connexion → jeton gardé en mémoire, renouvelé sur 401). Collecte : POST /api/send.
 */

export type UmamiFailure = 'not_configured' | 'unreachable' | 'auth_failed' | 'website_missing' | 'bad_response';
export class UmamiError extends Error {
  constructor(public readonly kind: UmamiFailure, message?: string) {
    super(message ?? kind);
  }
}

let loginToken: { token: string; key: string } | null = null;
let resolvedWebsite: { id: string; key: string } | null = null;

/** Réinitialise les caches (tests, changement de configuration). */
export function resetUmamiClient(): void {
  loginToken = null;
  resolvedWebsite = null;
}

export function umamiReadConfigured(): boolean {
  const e = statsEnv();
  return Boolean(e.UMAMI_URL && (e.UMAMI_API_KEY || (e.UMAMI_USERNAME && e.UMAMI_PASSWORD)));
}

async function rawFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const e = statsEnv();
  if (!e.UMAMI_URL) throw new UmamiError('not_configured');
  try {
    return await fetch(new URL(path, e.UMAMI_URL), { ...init, signal: AbortSignal.timeout(e.UMAMI_TIMEOUT_MS) });
  } catch (err) {
    throw new UmamiError('unreachable', (err as Error).message);
  }
}

async function authHeader(forceLogin = false): Promise<string> {
  const e = statsEnv();
  if (e.UMAMI_API_KEY) return `Bearer ${e.UMAMI_API_KEY}`;
  if (!e.UMAMI_USERNAME || !e.UMAMI_PASSWORD) throw new UmamiError('not_configured');
  const key = `${e.UMAMI_URL}|${e.UMAMI_USERNAME}`;
  if (!forceLogin && loginToken?.key === key) return `Bearer ${loginToken.token}`;
  const res = await rawFetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: e.UMAMI_USERNAME, password: e.UMAMI_PASSWORD }),
  });
  if (res.status === 401 || res.status === 403) throw new UmamiError('auth_failed');
  const body = (await res.json().catch(() => null)) as { token?: string; requiresTwoFactor?: boolean } | null;
  if (!res.ok || !body?.token) throw new UmamiError(body?.requiresTwoFactor ? 'auth_failed' : 'bad_response');
  loginToken = { token: body.token, key };
  return `Bearer ${body.token}`;
}

type Query = Record<string, string | number | undefined>;

/** GET authentifié sur l'API Umami (une seconde tentative avec une nouvelle connexion si le jeton a expiré). */
export async function umamiGet<T>(path: string, query: Query = {}): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') qs.set(k, String(v));
  const url = `${path}${qs.size ? `?${qs}` : ''}`;
  let res = await rawFetch(url, { headers: { Authorization: await authHeader(), Accept: 'application/json' } });
  if (res.status === 401 && !statsEnv().UMAMI_API_KEY) res = await rawFetch(url, { headers: { Authorization: await authHeader(true), Accept: 'application/json' } });
  if (res.status === 401 || res.status === 403) throw new UmamiError('auth_failed');
  if (res.status === 404) throw new UmamiError('website_missing');
  if (!res.ok) throw new UmamiError('bad_response', `HTTP ${res.status} sur ${path}`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new UmamiError('bad_response', `JSON invalide sur ${path}`);
  }
}

async function umamiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await rawFetch(path, { method: 'POST', headers: { Authorization: await authHeader(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 401 || res.status === 403) throw new UmamiError('auth_failed');
  if (!res.ok) throw new UmamiError('bad_response', `HTTP ${res.status} sur ${path}`);
  return (await res.json()) as T;
}

/**
 * Identifiant du site dans Umami : UMAMI_WEBSITE_ID, sinon le site dont le domaine est le premier domaine mesuré
 * (créé s'il n'existe pas : aucune manipulation dans Umami au premier démarrage).
 */
export async function umamiWebsiteId(domain: string): Promise<string> {
  const e = statsEnv();
  if (e.UMAMI_WEBSITE_ID) return e.UMAMI_WEBSITE_ID;
  const key = `${e.UMAMI_URL}|${domain}`;
  if (resolvedWebsite?.key === key) return resolvedWebsite.id;
  if (!umamiReadConfigured()) throw new UmamiError('not_configured');
  const list = await umamiGet<{ data?: { id: string; domain?: string | null }[] } | { id: string; domain?: string | null }[]>('/api/websites', { pageSize: 200 });
  const items = Array.isArray(list) ? list : (list.data ?? []);
  let site = items.find((w) => (w.domain ?? '').toLowerCase() === domain);
  if (!site) {
    site = await umamiPost<{ id: string }>('/api/websites', { name: 'Wisal.ma', domain });
    logger.info({ domain, websiteId: site.id }, 'Site créé dans Umami');
  }
  resolvedWebsite = { id: site.id, key };
  return site.id;
}

/** Envoi d'un événement à Umami (POST /api/send, sans authentification). Ne lève jamais : renvoie false en cas d'échec. */
export async function umamiSend(body: { type: 'event' | 'performance'; payload: Record<string, unknown> }, userAgent: string): Promise<boolean> {
  try {
    const res = await rawFetch('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': userAgent || 'Mozilla/5.0 (Wisal)' },
      body: JSON.stringify(body),
    });
    if (!res.ok) logger.warn({ status: res.status }, 'Umami a refusé un événement');
    return res.ok;
  } catch (err) {
    if (!(err instanceof UmamiError && err.kind === 'not_configured')) logger.warn({ err: (err as Error).message }, 'Umami injoignable (événement perdu)');
    return false;
  }
}
