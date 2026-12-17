import { env } from '../../config/env.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { cached } from './geo.cache.js';
import { cityCenter, insideMorocco } from './geo.cities.js';
import { record } from './geo.metrics.js';
import { cacheKeyText, normalizeQuery } from './geo.normalize.js';
import { GeocoderUnavailableError, type GeoLang, type GeocodingProvider, type GeocodingResult } from './geo.types.js';
import { MapTilerProviderStub } from './maptiler.provider.js';
import { PhotonProvider } from './photon.provider.js';

export const MIN_QUERY_LENGTH = 3;
export const MAX_LIMIT = 8;

function providerFromEnv(): GeocodingProvider | null {
  if (env.GEOCODER_PROVIDER === 'maptiler') return new MapTilerProviderStub();
  if (env.GEOCODER_PROVIDER === 'photon' && env.PHOTON_URL) {
    return new PhotonProvider({ baseUrl: env.PHOTON_URL, timeoutMs: env.GEOCODER_TIMEOUT_MS, languages: env.GEOCODER_LANGUAGES });
  }
  return null;
}

let provider: GeocodingProvider | null = providerFromEnv();

/** Remplace le fournisseur (tests, ou bascule future vers un autre fournisseur). */
export function configureGeocoder(p: GeocodingProvider | null) {
  provider = p;
}

export function currentGeocoder() {
  return provider;
}

const unavailable = () =>
  new AppError(503, 'GEOCODER_UNAVAILABLE', 'La recherche d’adresse est momentanément indisponible : placez le repère directement sur la carte.');

async function run(op: 'search' | 'reverse', parts: unknown[], load: (p: GeocodingProvider) => Promise<GeocodingResult[]>) {
  const started = performance.now();
  const p = provider;
  if (!p) {
    record(op, { ms: 0, error: true });
    throw unavailable();
  }
  try {
    const { value, hit } = await cached([p.name, op, ...parts], () => load(p));
    const ms = Math.round(performance.now() - started);
    record(op, { ms, cacheHit: hit, results: value.length });
    logger.info({ geo: { op, provider: p.name, ms, results: value.length, cacheHit: hit } }, 'géocodage');
    return value;
  } catch (err) {
    const ms = Math.round(performance.now() - started);
    record(op, { ms, error: true });
    logger.warn({ geo: { op, provider: p.name, ms, error: err instanceof Error ? err.message : String(err) } }, 'géocodage en échec');
    if (err instanceof GeocoderUnavailableError) throw unavailable();
    throw err;
  }
}

export async function searchAddresses(input: { q: string; city?: string | undefined; lang?: GeoLang | undefined; limit: number; lat?: number | undefined; lng?: number | undefined }) {
  const q = normalizeQuery(input.q);
  if (q.length < MIN_QUERY_LENGTH) throw AppError.badRequest('QUERY_TOO_SHORT', `Saisissez au moins ${MIN_QUERY_LENGTH} caractères.`);
  const limit = Math.min(Math.max(input.limit, 1), MAX_LIMIT);
  // Orientation : position de la carte si fournie, sinon centre de la ville choisie
  const bias =
    input.lat !== undefined && input.lng !== undefined && insideMorocco(input.lat, input.lng)
      ? { lat: input.lat, lng: input.lng, zoom: 13 }
      : cityCenter(input.city);
  const biasKey = bias ? [Number(bias.lat.toFixed(2)), Number(bias.lng.toFixed(2))] : null;
  return run('search', [cacheKeyText(q), input.lang ?? null, limit, biasKey], (p) => p.search(q, { lang: input.lang, limit, bias }));
}

export async function reverseGeocode(input: { lat: number; lng: number; lang?: GeoLang | undefined }) {
  if (!insideMorocco(input.lat, input.lng)) throw AppError.badRequest('OUTSIDE_MOROCCO', 'Cette position est en dehors du Maroc.');
  // ~11 m de précision suffisent pour le cache de recherche inverse
  return run('reverse', [Number(input.lat.toFixed(4)), Number(input.lng.toFixed(4)), input.lang ?? null], (p) =>
    p.reverse(input.lat, input.lng, { lang: input.lang, limit: 3, radiusKm: 1 }),
  );
}

export async function geocoderStatus() {
  const p = provider;
  if (!p) return { provider: null, ok: false, detail: 'non configuré' };
  const s = await p.status();
  return { provider: p.name, ...s, ...(p instanceof PhotonProvider ? { circuit: p.circuitState } : {}) };
}
