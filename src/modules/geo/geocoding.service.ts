import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { GooglePlacesProvider } from './google.provider.js';
import { providerState, recordGoogleUsage, setFallbackAvailable } from './geo.usage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { cached } from './geo.cache.js';
import { cityCenter, insideMorocco } from './geo.cities.js';
import { record } from './geo.metrics.js';
import { cacheKeyText, normalizeQuery } from './geo.normalize.js';
import { GeocoderUnavailableError, type AddressSuggestion, type GeoLang, type GeocodingProvider, type GeocodingResult, type PlaceDetails } from './geo.types.js';
import { MapTilerProviderStub } from './maptiler.provider.js';
import { PhotonProvider } from './photon.provider.js';
import { fmt } from '../../shared/utils/message.js';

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
setFallbackAvailable(() => provider !== null);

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
  if (q.length < MIN_QUERY_LENGTH) throw AppError.badRequest('QUERY_TOO_SHORT', fmt('Saisissez au moins {min} caractères.', { min: MIN_QUERY_LENGTH }));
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

// ---------------------------------------------------------------------------
// Google d'abord, bascule automatique (décision du 17/12/2026)
// ---------------------------------------------------------------------------

function googleFromEnv(): GooglePlacesProvider | null {
  if (!env.GOOGLE_PLACES_API_KEY) return null;
  return new GooglePlacesProvider({
    apiKey: env.GOOGLE_PLACES_API_KEY,
    placesBaseUrl: env.GOOGLE_PLACES_BASE_URL,
    geocodingBaseUrl: env.GOOGLE_GEOCODING_BASE_URL,
    timeoutMs: env.GOOGLE_TIMEOUT_MS,
  });
}

let google: GooglePlacesProvider | null = googleFromEnv();

/** Remplace le fournisseur Google (tests avec une API Places simulée). */
export function configureGoogle(p: GooglePlacesProvider | null) {
  google = p;
}

const SESSION_TOKEN = /^[A-Za-z0-9_-]{8,64}$/;
const sessionOf = (t: string | undefined) => (t && SESSION_TOKEN.test(t) ? t : undefined);

/**
 * Autocomplétion d'adresse : Google Places (sans cache, conditions Google) tant que le quota le permet,
 * sinon Photon (cache autorisé, données OpenStreetMap). Une panne de Google bascule aussi sur Photon.
 */
export async function autocomplete(input: { q: string; city?: string | undefined; lang?: GeoLang | undefined; limit: number; lat?: number | undefined; lng?: number | undefined; sessionToken?: string | undefined }): Promise<{ provider: 'google' | 'photon'; items: AddressSuggestion[] }> {
  const q = normalizeQuery(input.q);
  if (q.length < MIN_QUERY_LENGTH) throw AppError.badRequest('QUERY_TOO_SHORT', fmt('Saisissez au moins {min} caractères.', { min: MIN_QUERY_LENGTH }));
  const limit = Math.min(Math.max(input.limit, 1), MAX_LIMIT);
  const state = await providerState(db);
  if (state.geocoder === 'google' && google) {
    const bias = input.lat !== undefined && input.lng !== undefined && insideMorocco(input.lat, input.lng) ? { lat: input.lat, lng: input.lng } : cityCenter(input.city);
    const started = performance.now();
    try {
      const list = await google.autocomplete(q, { lang: input.lang, sessionToken: sessionOf(input.sessionToken), bias, limit });
      await recordGoogleUsage(db, 'autocomplete_requests');
      record('search', { ms: Math.round(performance.now() - started), results: list.length });
      return {
        provider: 'google',
        items: list.map((s) => ({ id: `g:${s.placeId}`, provider: 'google', label: s.label, mainText: s.mainText, secondaryText: s.secondaryText, placeId: s.placeId, proposedLocation: null, precision: s.precision })),
      };
    } catch (err) {
      if (!(err instanceof GeocoderUnavailableError)) throw err;
      logger.warn({ geo: { op: 'autocomplete', provider: 'google', error: err.message } }, 'Google indisponible : repli sur Photon');
    }
  }
  if (state.geocoder === 'none' && !provider) throw unavailable();
  const results = await searchAddresses({ q, city: input.city, lang: input.lang, limit, lat: input.lat, lng: input.lng });
  return {
    provider: 'photon',
    items: results.map((r, i) => ({
      id: `p:${r.sourceId ?? i}`,
      provider: 'photon',
      label: r.label,
      mainText: r.name,
      secondaryText: [r.components.district, r.components.city].filter(Boolean).join(', ') || null,
      placeId: null,
      proposedLocation: { lat: r.lat, lng: r.lng },
      precision: r.precision,
    })),
  };
}

const PLACE_ID = /^[A-Za-z0-9_-]{10,300}$/;

/** Détail d'un lieu Google : position proposée uniquement pour centrer la carte (jamais stockée). */
export async function placeDetails(placeId: string, input: { lang?: GeoLang | undefined; sessionToken?: string | undefined }): Promise<PlaceDetails> {
  if (!PLACE_ID.test(placeId)) throw AppError.badRequest('INVALID_PLACE_ID', 'Identifiant de lieu invalide.');
  if (!google) throw unavailable();
  const state = await providerState(db);
  // Arrêt net : mode hébergé forcé, ou quota gratuit des détails entièrement consommé (jamais de dépassement payant).
  const details = state.usage.place_details_essentials;
  if (state.mode === 'selfhosted' || details.count >= details.cap) throw unavailable();
  try {
    const place = await google.place(placeId, { lang: input.lang, sessionToken: sessionOf(input.sessionToken) });
    await recordGoogleUsage(db, 'place_details_essentials');
    return place;
  } catch (err) {
    if (err instanceof GeocoderUnavailableError) throw unavailable();
    throw err;
  }
}

/** Recherche inverse : Photon (sans coût) ; Google Geocoding seulement si activé et sous le seuil. */
export async function reverse(input: { lat: number; lng: number; lang?: GeoLang | undefined }): Promise<{ provider: 'google' | 'photon'; items: GeocodingResult[] }> {
  if (!insideMorocco(input.lat, input.lng)) throw AppError.badRequest('OUTSIDE_MOROCCO', 'Cette position est en dehors du Maroc.');
  if (env.GOOGLE_GEOCODING_ENABLED && google) {
    const state = await providerState(db);
    if (state.geocoder === 'google' && !state.usage.geocoding.overThreshold) {
      try {
        const items = await google.reverse(input.lat, input.lng, { lang: input.lang });
        await recordGoogleUsage(db, 'geocoding');
        return { provider: 'google', items };
      } catch (err) {
        if (!(err instanceof GeocoderUnavailableError)) throw err;
      }
    }
  }
  return { provider: 'photon', items: await reverseGeocode(input) };
}

/** Configuration publique de la carte pour le site (aucun secret : la clé navigateur est publique et restreinte par référent). */
export async function publicProviderConfig() {
  const state = await providerState(db);
  return {
    map: state.map,
    geocoder: state.geocoder,
    google: state.map === 'google' ? { browserKey: env.GOOGLE_MAPS_BROWSER_KEY ?? null, mapId: env.GOOGLE_MAPS_MAP_ID ?? null } : null,
    selfhosted: { tilesUrl: env.TILES_PUBLIC_URL ?? null, attribution: '© OpenStreetMap contributors · Protomaps' },
    month: state.month,
  };
}
