import { CircuitBreaker } from './circuit-breaker.js';
import {
  GeocoderUnavailableError,
  type GeoLang,
  type GeoPrecision,
  type GeocodingProvider,
  type GeocodingResult,
  type ReverseOptions,
  type SearchOptions,
} from './geo.types.js';

/** Propriétés d'une Feature Photon (format GeoJSON documenté dans docs/api-v1.md du projet Photon). */
type PhotonProperties = {
  name?: string;
  housenumber?: string;
  street?: string;
  postcode?: string;
  locality?: string;
  district?: string;
  city?: string;
  county?: string;
  state?: string;
  country?: string;
  countrycode?: string;
  osm_type?: string;
  osm_id?: number;
  osm_key?: string;
  osm_value?: string;
  type?: string;
  extent?: [number, number, number, number];
};
type PhotonFeature = { type: 'Feature'; geometry: { type: 'Point'; coordinates: [number, number] }; properties: PhotonProperties };
type PhotonResponse = { type: 'FeatureCollection'; features: PhotonFeature[] };

export type PhotonConfig = {
  baseUrl: string;
  timeoutMs: number;
  /** Langues importées dans la base Photon (les autres valeurs de `lang` sont ignorées par Photon). */
  languages: GeoLang[];
  breaker?: CircuitBreaker;
  fetchImpl?: typeof fetch;
};

const PRECISION_BY_TYPE: Record<string, GeoPrecision> = {
  house: 'address',
  street: 'street',
  locality: 'district',
  district: 'district',
  city: 'city',
  county: 'region',
  state: 'region',
  country: 'country',
};

function precisionOf(p: PhotonProperties): GeoPrecision {
  if (p.type && PRECISION_BY_TYPE[p.type]) return PRECISION_BY_TYPE[p.type]!;
  if (p.housenumber) return 'address';
  if (p.osm_key === 'highway') return 'street';
  if (p.osm_key === 'place') {
    if (['city', 'town', 'village'].includes(p.osm_value ?? '')) return 'city';
    return 'district';
  }
  return 'poi';
}

/** Convertit une Feature Photon en résultat normalisé ; null si la géométrie est invalide. */
export function fromPhotonFeature(f: PhotonFeature): GeocodingResult | null {
  const [lng, lat] = f.geometry?.coordinates ?? [];
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const p = f.properties ?? {};
  const precision = precisionOf(p);
  const district = p.district ?? p.locality ?? null;
  const city = p.city ?? (precision === 'city' ? (p.name ?? null) : null);
  const streetLine = p.street ? [p.housenumber, p.street].filter(Boolean).join(' ') : null;
  const name = p.name ?? streetLine ?? district ?? city ?? p.state ?? p.country ?? '';
  const parts = [name, streetLine && streetLine !== name ? streetLine : null, district !== name ? district : null, city !== name ? city : null];
  const label = parts.filter((x, i, a): x is string => Boolean(x) && a.indexOf(x) === i).join(', ');
  return {
    label: label || name,
    name,
    components: {
      country: p.country ?? null,
      countryCode: p.countrycode ? p.countrycode.toUpperCase() : null,
      region: p.state ?? p.county ?? null,
      city,
      district,
      street: p.street ?? (precision === 'street' ? (p.name ?? null) : null),
      housenumber: p.housenumber ?? null,
      postcode: p.postcode ?? null,
    },
    lat,
    lng,
    precision,
    bbox: Array.isArray(p.extent) && p.extent.length === 4 ? [p.extent[0], p.extent[3], p.extent[2], p.extent[1]] : null,
    source: 'photon',
    sourceId: p.osm_type && p.osm_id ? `osm:${p.osm_type}${p.osm_id}` : null,
  };
}

/**
 * Fournisseur Photon auto-hébergé (données OpenStreetMap, licence ODbL).
 * Filtre pays = Maroc, orientation vers la ville choisie, délai court, disjoncteur.
 */
export class PhotonProvider implements GeocodingProvider {
  readonly name = 'photon' as const;
  private readonly breaker: CircuitBreaker;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: PhotonConfig) {
    this.breaker = config.breaker ?? new CircuitBreaker();
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  get circuitState() {
    return this.breaker.state;
  }

  private lang(lang: GeoLang | undefined): string | undefined {
    // Photon renvoie le nom par défaut (local) si la langue n'a pas été importée : on évite de l'envoyer
    return lang && this.config.languages.includes(lang) ? lang : undefined;
  }

  private async call(path: string, params: URLSearchParams): Promise<GeocodingResult[]> {
    if (!this.breaker.canRequest()) throw new GeocoderUnavailableError('Géocodeur temporairement indisponible.');
    const url = `${this.config.baseUrl.replace(/\/$/, '')}${path}?${params.toString()}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.config.timeoutMs), headers: { Accept: 'application/json' } });
    } catch {
      this.breaker.failure();
      throw new GeocoderUnavailableError();
    }
    if (!res.ok) {
      // 4xx = requête refusée par Photon (pas une panne) ; 5xx = panne
      if (res.status >= 500) this.breaker.failure();
      throw new GeocoderUnavailableError(`Géocodeur : réponse ${res.status}.`);
    }
    let body: PhotonResponse;
    try {
      body = (await res.json()) as PhotonResponse;
    } catch {
      this.breaker.failure();
      throw new GeocoderUnavailableError('Géocodeur : réponse illisible.');
    }
    this.breaker.success();
    return (body.features ?? [])
      .map(fromPhotonFeature)
      .filter((r): r is GeocodingResult => r !== null)
      // Défense en profondeur : uniquement le Maroc, même si la base contient d'autres pays
      .filter((r) => r.components.countryCode === null || r.components.countryCode === 'MA');
  }

  search(query: string, options: SearchOptions): Promise<GeocodingResult[]> {
    const params = new URLSearchParams({ q: query, limit: String(options.limit), countrycode: 'MA' });
    const lang = this.lang(options.lang);
    if (lang) params.set('lang', lang);
    if (options.bias) {
      params.set('lat', options.bias.lat.toFixed(5));
      params.set('lon', options.bias.lng.toFixed(5));
      params.set('zoom', String(options.bias.zoom ?? 12));
      params.set('location_bias_scale', '0.3');
    }
    return this.call('/api', params);
  }

  reverse(lat: number, lng: number, options: ReverseOptions): Promise<GeocodingResult[]> {
    const params = new URLSearchParams({ lat: lat.toFixed(6), lon: lng.toFixed(6), limit: String(options.limit) });
    if (options.radiusKm) params.set('radius', String(options.radiusKm));
    const lang = this.lang(options.lang);
    if (lang) params.set('lang', lang);
    return this.call('/reverse', params);
  }

  async status(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const res = await this.fetchImpl(`${this.config.baseUrl.replace(/\/$/, '')}/status`, { signal: AbortSignal.timeout(this.config.timeoutMs) });
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      const body = (await res.json().catch(() => ({}))) as { status?: string; import_date?: string };
      return { ok: body.status === 'Ok' || res.ok, ...(body.import_date ? { detail: `données du ${body.import_date}` } : {}) };
    } catch {
      return { ok: false, detail: 'injoignable' };
    }
  }
}
