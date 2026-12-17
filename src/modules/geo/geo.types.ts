/**
 * Contrat de géocodage indépendant du fournisseur : l'application ne dépend jamais
 * du format de réponse de Photon (ou d'un futur fournisseur comme MapTiler).
 */

export type GeoLang = 'fr' | 'ar' | 'en';

/** Précision d'un résultat, du plus précis au moins précis. */
export type GeoPrecision = 'address' | 'street' | 'poi' | 'district' | 'city' | 'region' | 'country';

export type GeoComponents = {
  country: string | null;
  countryCode: string | null;
  region: string | null;
  city: string | null;
  district: string | null;
  street: string | null;
  housenumber: string | null;
  postcode: string | null;
};

export type GeocodingResult = {
  /** Libellé lisible, prêt à afficher dans l'autocomplétion. */
  label: string;
  /** Nom principal (lieu, rue, quartier…). */
  name: string;
  components: GeoComponents;
  lat: number;
  lng: number;
  precision: GeoPrecision;
  /** Emprise éventuelle [ouest, sud, est, nord]. */
  bbox: [number, number, number, number] | null;
  /** Fournisseur d'origine (attribution et traçabilité). */
  source: 'photon' | 'maptiler';
  /** Identifiant stable chez le fournisseur (ex. « osm:W123456 »). */
  sourceId: string | null;
};

export type SearchOptions = {
  lang?: GeoLang | undefined;
  limit: number;
  /** Point vers lequel orienter les résultats (centre de la ville choisie, ou de la carte). */
  bias?: { lat: number; lng: number; zoom?: number } | undefined;
};

export type ReverseOptions = { lang?: GeoLang | undefined; limit: number; radiusKm?: number | undefined };

export interface GeocodingProvider {
  readonly name: 'photon' | 'maptiler';
  search(query: string, options: SearchOptions): Promise<GeocodingResult[]>;
  reverse(lat: number, lng: number, options: ReverseOptions): Promise<GeocodingResult[]>;
  /** État du service sous-jacent (pour la supervision). */
  status(): Promise<{ ok: boolean; detail?: string }>;
}

/** Le fournisseur ne répond pas ou est désactivé : l'utilisateur place le repère à la main. */
export class GeocoderUnavailableError extends Error {
  constructor(message = 'Service de géocodage indisponible.') {
    super(message);
    this.name = 'GeocoderUnavailableError';
  }
}
