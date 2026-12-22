import { importPKCS8, SignJWT } from 'jose';
import { z } from 'zod';
import { isProd } from '../../config/env.js';
import { redis } from '../../shared/jobs/redis.js';
import { logger } from '../../shared/utils/logger.js';
import { statsEnv } from './stats.env.js';

/**
 * Google Search Console par compte de service (lecture seule, portée webmasters.readonly) :
 * jeton OAuth obtenu en signant une assertion JWT (RFC 7523) avec la clé privée du compte de service ; aucune
 * bibliothèque Google ajoutée. La clé JSON est fournie par GOOGLE_SEARCH_CONSOLE_CREDENTIALS (Dokploy), jamais en base.
 * Guide : docs/rubriques/statistiques.md § Search Console.
 */

export type ScFailure = 'not_configured' | 'invalid_credentials' | 'auth_failed' | 'no_access' | 'unreachable' | 'bad_response';
export class SearchConsoleError extends Error {
  constructor(public readonly kind: ScFailure, message?: string) {
    super(message ?? kind);
  }
}

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const credentialsSchema = z.object({
  type: z.literal('service_account'),
  client_email: z.email(),
  private_key: z.string().includes('PRIVATE KEY'),
  private_key_id: z.string().optional(),
  token_uri: z.url().default('https://oauth2.googleapis.com/token'),
});
type Credentials = z.infer<typeof credentialsSchema>;

/** Clé du compte de service : JSON brut ou encodé en base64 (plus simple à coller dans certains panneaux). */
export function scCredentials(): Credentials | null {
  const raw = statsEnv().GOOGLE_SEARCH_CONSOLE_CREDENTIALS;
  if (!raw) return null;
  const text = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new SearchConsoleError('invalid_credentials', 'Clé JSON illisible');
  }
  const parsed = credentialsSchema.safeParse(json);
  if (!parsed.success) throw new SearchConsoleError('invalid_credentials', 'Clé JSON incomplète (type service_account, client_email, private_key)');
  // En production, le jeton n'est demandé qu'à Google (une clé modifiée ne peut pas détourner l'assertion signée)
  if (isProd && new URL(parsed.data.token_uri).hostname !== 'oauth2.googleapis.com') throw new SearchConsoleError('invalid_credentials', 'token_uri inattendu');
  return parsed.data;
}

let token: { value: string; exp: number; key: string } | null = null;
export function resetSearchConsoleClient(): void {
  token = null;
  pending = null;
}

/** Demande de jeton en cours, partagée par les appels simultanés (un seul échange avec Google). */
let pending: { key: string; promise: Promise<string> } | null = null;

async function accessToken(cred: Credentials): Promise<string> {
  const key = `${cred.client_email}|${cred.private_key_id ?? ''}|${cred.token_uri}`;
  if (token && token.key === key && token.exp > Date.now() + 60_000) return token.value;
  if (pending?.key === key) return pending.promise;
  const promise = fetchToken(cred, key).finally(() => {
    if (pending?.promise === promise) pending = null;
  });
  pending = { key, promise };
  return promise;
}

async function fetchToken(cred: Credentials, key: string): Promise<string> {
  let assertion: string;
  try {
    const pk = await importPKCS8(cred.private_key, 'RS256');
    const now = Math.floor(Date.now() / 1000);
    assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', ...(cred.private_key_id ? { kid: cred.private_key_id } : {}) })
      .setIssuer(cred.client_email)
      .setAudience(cred.token_uri)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(pk);
  } catch {
    throw new SearchConsoleError('invalid_credentials', 'Clé privée invalide');
  }
  let res: Response;
  try {
    res = await fetch(cred.token_uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new SearchConsoleError('unreachable');
  }
  const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !body?.access_token) throw new SearchConsoleError('auth_failed', `Jeton refusé (HTTP ${res.status})`);
  token = { value: body.access_token, exp: Date.now() + (body.expires_in ?? 3600) * 1000, key };
  return token.value;
}

async function call<T>(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<T> {
  const cred = scCredentials();
  if (!cred) throw new SearchConsoleError('not_configured');
  const bearer = await accessToken(cred);
  let res: Response;
  try {
    res = await fetch(new URL(path, statsEnv().GOOGLE_SEARCH_CONSOLE_BASE_URL), {
      method,
      headers: { Authorization: `Bearer ${bearer}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SearchConsoleError('unreachable');
  }
  if (res.status === 401) {
    token = null;
    throw new SearchConsoleError('auth_failed');
  }
  // 403 : le compte de service n'a pas été ajouté comme utilisateur de la propriété (cas le plus fréquent)
  if (res.status === 403 || res.status === 404) throw new SearchConsoleError('no_access');
  if (!res.ok) throw new SearchConsoleError('bad_response', `HTTP ${res.status}`);
  return (await res.json()) as T;
}

const site = (siteUrl: string) => encodeURIComponent(siteUrl);

export type ScRow = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number };
export async function scQuery(siteUrl: string, q: { startDate: string; endDate: string; dimensions: ('page' | 'query' | 'date' | 'device' | 'country')[]; rowLimit?: number }): Promise<ScRow[]> {
  const body = await call<{ rows?: ScRow[] }>('POST', `/webmasters/v3/sites/${site(siteUrl)}/searchAnalytics/query`, {
    startDate: q.startDate,
    endDate: q.endDate,
    dimensions: q.dimensions,
    rowLimit: q.rowLimit ?? 250,
    dataState: 'final',
  });
  return (body.rows ?? []).map((r) => ({ keys: r.keys ?? [], clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, ctr: r.ctr ?? 0, position: r.position ?? 0 }));
}

export type ScSitemap = { path: string; lastSubmitted?: string; lastDownloaded?: string; isPending?: boolean; warnings?: string; errors?: string; contents?: { type: string; submitted?: string; indexed?: string }[] };
export async function scSitemaps(siteUrl: string): Promise<ScSitemap[]> {
  const body = await call<{ sitemap?: ScSitemap[] }>('GET', `/webmasters/v3/sites/${site(siteUrl)}/sitemaps`);
  return body.sitemap ?? [];
}

export type ScInspection = { url: string; verdict: string; coverageState: string | null; lastCrawlTime: string | null; indexingState: string | null; robotsTxtState: string | null; pageFetchState: string | null };
export async function scInspect(siteUrl: string, url: string): Promise<ScInspection> {
  const body = await call<{ inspectionResult?: { indexStatusResult?: Record<string, string | undefined> } }>('POST', '/v1/urlInspection/index:inspect', { inspectionUrl: url, siteUrl, languageCode: 'fr' });
  const r = body.inspectionResult?.indexStatusResult ?? {};
  return {
    url,
    verdict: r.verdict ?? 'VERDICT_UNSPECIFIED',
    coverageState: r.coverageState ?? null,
    lastCrawlTime: r.lastCrawlTime ?? null,
    indexingState: r.indexingState ?? null,
    robotsTxtState: r.robotsTxtState ?? null,
    pageFetchState: r.pageFetchState ?? null,
  };
}

/** Mise en cache Redis des réponses Google (données quotidiennes, quotas limités). */
export async function scCached<T>(key: string, minutes: number, load: () => Promise<T>): Promise<T> {
  const k = `stats:sc:${key}`;
  const hit = await redis.get(k).catch(() => null);
  if (hit) return JSON.parse(hit) as T;
  const value = await load();
  await redis.set(k, JSON.stringify(value), 'EX', Math.max(60, minutes * 60)).catch((err: unknown) => logger.warn({ err }, 'Cache Search Console'));
  return value;
}
