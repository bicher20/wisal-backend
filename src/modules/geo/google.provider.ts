import { CircuitBreaker } from './circuit-breaker.js';
import { GeocoderUnavailableError, type GeoComponents, type GeoLang, type GeocodingResult, type GeoPrecision, type PlaceDetails } from './geo.types.js';

/**
 * Google Places API (New) — autocomplétion et détail de lieu, côté serveur (clé serveur jamais exposée).
 * Coût maîtrisé :
 * - jeton de session (sessionToken) partagé entre les frappes et le détail du lieu choisi ;
 * - masque de champs limité aux champs « Essentials » (adresse, composants, position, emprise, types) ;
 * - restriction au Maroc (includedRegionCodes) et orientation vers la ville choisie (locationBias).
 * Conditions Google : seul le place_id peut être conservé ; la position renvoyée sert à centrer la carte.
 */

type GoogleConfig = {
  apiKey: string;
  placesBaseUrl: string;
  geocodingBaseUrl: string;
  timeoutMs: number;
  breaker?: CircuitBreaker;
  fetchImpl?: typeof fetch;
};

type AutocompleteResponse = {
  suggestions?: {
    placePrediction?: {
      placeId: string;
      text?: { text: string };
      structuredFormat?: { mainText?: { text: string }; secondaryText?: { text: string } };
      types?: string[];
    };
  }[];
};

type AddressComponent = { longText?: string; shortText?: string; types?: string[] };
type PlaceResponse = {
  id: string;
  formattedAddress?: string;
  addressComponents?: AddressComponent[];
  location?: { latitude: number; longitude: number };
  viewport?: { low: { latitude: number; longitude: number }; high: { latitude: number; longitude: number } };
  types?: string[];
};

/** Champs « Essentials » uniquement (Place Details Essentials) : pas de nom affiché, avis ni horaires (facturés plus cher). */
export const PLACE_DETAILS_FIELD_MASK = 'id,formattedAddress,addressComponents,location,viewport,types';

export type GoogleSuggestion = { placeId: string; label: string; mainText: string; secondaryText: string | null; precision: GeoPrecision | null };

function precisionFromTypes(types: string[] | undefined): GeoPrecision | null {
  if (!types?.length) return null;
  if (types.includes('street_address') || types.includes('premise') || types.includes('subpremise')) return 'address';
  if (types.includes('route')) return 'street';
  if (types.includes('sublocality') || types.includes('neighborhood') || types.some((t) => t.startsWith('sublocality'))) return 'district';
  if (types.includes('locality')) return 'city';
  if (types.includes('administrative_area_level_1') || types.includes('administrative_area_level_2')) return 'region';
  if (types.includes('country')) return 'country';
  if (types.includes('establishment') || types.includes('point_of_interest')) return 'poi';
  return null;
}

function componentsOf(list: AddressComponent[] | undefined): GeoComponents {
  const pick = (...types: string[]) => list?.find((c) => types.some((t) => c.types?.includes(t)))?.longText ?? null;
  const country = list?.find((c) => c.types?.includes('country'));
  return {
    country: country?.longText ?? null,
    countryCode: country?.shortText?.toLowerCase() ?? null,
    region: pick('administrative_area_level_1', 'administrative_area_level_2'),
    city: pick('locality', 'administrative_area_level_3'),
    district: pick('sublocality_level_1', 'sublocality', 'neighborhood'),
    street: pick('route'),
    housenumber: pick('street_number'),
    postcode: pick('postal_code'),
  };
}

export class GooglePlacesProvider {
  readonly name = 'google' as const;
  private readonly breaker: CircuitBreaker;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly cfg: GoogleConfig) {
    this.breaker = cfg.breaker ?? new CircuitBreaker();
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  private async call<T>(url: string, init: RequestInit): Promise<T> {
    if (!this.breaker.canRequest()) throw new GeocoderUnavailableError('Google Places indisponible (disjoncteur ouvert).');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs);
    try {
      const res = await this.fetchImpl(url, { ...init, signal: ctrl.signal });
      if (res.status === 429 || res.status >= 500) {
        this.breaker.failure();
        throw new GeocoderUnavailableError(`Google a répondu ${res.status}.`);
      }
      if (!res.ok) {
        // 400/403 : requête ou clé invalide — pas une panne du service, on ne déclenche pas le disjoncteur
        throw new GeocoderUnavailableError(`Requête Google refusée (${res.status}).`);
      }
      this.breaker.success();
      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof GeocoderUnavailableError) throw err;
      this.breaker.failure();
      throw new GeocoderUnavailableError(err instanceof Error && err.name === 'AbortError' ? 'Google ne répond pas (délai dépassé).' : 'Google injoignable.');
    } finally {
      clearTimeout(timer);
    }
  }

  get circuitState() {
    return this.breaker.state;
  }

  async autocomplete(input: string, opts: { lang?: GeoLang | undefined; sessionToken?: string | undefined; bias?: { lat: number; lng: number } | undefined; limit: number }): Promise<GoogleSuggestion[]> {
    const body = {
      input,
      languageCode: opts.lang ?? 'fr',
      regionCode: 'ma',
      includedRegionCodes: ['ma'],
      ...(opts.sessionToken ? { sessionToken: opts.sessionToken } : {}),
      ...(opts.bias ? { locationBias: { circle: { center: { latitude: opts.bias.lat, longitude: opts.bias.lng }, radius: 25_000 } } } : {}),
    };
    const json = await this.call<AutocompleteResponse>(`${this.cfg.placesBaseUrl}/v1/places:autocomplete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': this.cfg.apiKey, 'X-Goog-FieldMask': 'suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.types' },
      body: JSON.stringify(body),
    });
    return (json.suggestions ?? [])
      .map((s) => s.placePrediction)
      .filter((p): p is NonNullable<typeof p> => !!p?.placeId)
      .slice(0, opts.limit)
      .map((p) => ({
        placeId: p.placeId,
        label: p.text?.text ?? p.structuredFormat?.mainText?.text ?? '',
        mainText: p.structuredFormat?.mainText?.text ?? p.text?.text ?? '',
        secondaryText: p.structuredFormat?.secondaryText?.text ?? null,
        precision: precisionFromTypes(p.types),
      }));
  }

  async place(placeId: string, opts: { lang?: GeoLang | undefined; sessionToken?: string | undefined }): Promise<PlaceDetails> {
    const qs = new URLSearchParams({ languageCode: opts.lang ?? 'fr', regionCode: 'ma' });
    if (opts.sessionToken) qs.set('sessionToken', opts.sessionToken);
    const json = await this.call<PlaceResponse>(`${this.cfg.placesBaseUrl}/v1/places/${encodeURIComponent(placeId)}?${qs.toString()}`, {
      method: 'GET',
      headers: { 'X-Goog-Api-Key': this.cfg.apiKey, 'X-Goog-FieldMask': PLACE_DETAILS_FIELD_MASK },
    });
    if (!json.location) throw new GeocoderUnavailableError('Lieu sans position.');
    return {
      provider: 'google',
      placeId: json.id,
      label: json.formattedAddress ?? '',
      components: componentsOf(json.addressComponents),
      proposedLocation: { lat: json.location.latitude, lng: json.location.longitude },
      storable: false,
      viewport: json.viewport ? [json.viewport.low.longitude, json.viewport.low.latitude, json.viewport.high.longitude, json.viewport.high.latitude] : null,
    };
  }

  /** Recherche inverse Google Geocoding (si activée) : résultats NON stockables (place_id seulement). */
  async reverse(lat: number, lng: number, opts: { lang?: GeoLang | undefined }): Promise<GeocodingResult[]> {
    const qs = new URLSearchParams({ latlng: `${lat},${lng}`, language: opts.lang ?? 'fr', key: this.cfg.apiKey });
    type GeocodeResponse = { status: string; results?: { place_id: string; formatted_address: string; types?: string[]; address_components?: { long_name: string; short_name: string; types: string[] }[] }[] };
    const json = await this.call<GeocodeResponse>(`${this.cfg.geocodingBaseUrl}/maps/api/geocode/json?${qs.toString()}`, { method: 'GET' });
    if (json.status !== 'OK' && json.status !== 'ZERO_RESULTS') throw new GeocoderUnavailableError(`Google Geocoding : ${json.status}.`);
    return (json.results ?? []).slice(0, 3).map((r) => ({
      label: r.formatted_address,
      name: r.formatted_address.split(',')[0] ?? r.formatted_address,
      components: componentsOf(r.address_components?.map((c) => ({ longText: c.long_name, shortText: c.short_name, types: c.types }))),
      lat,
      lng,
      precision: precisionFromTypes(r.types) ?? 'address',
      bbox: null,
      source: 'google' as const,
      sourceId: r.place_id,
    }));
  }

  async status(): Promise<{ ok: boolean; detail?: string }> {
    return { ok: this.breaker.state !== 'open', detail: `disjoncteur ${this.breaker.state}` };
  }
}
