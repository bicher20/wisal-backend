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
  source: 'photon' | 'maptiler' | 'google';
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
  readonly name: 'photon' | 'maptiler' | 'google';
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

/** Fournisseurs de carte et de recherche d'adresse que le site doit utiliser à un instant donné. */
export type MapProviderName = 'google' | 'selfhosted';
export type GeocoderName = 'google' | 'photon' | 'none';

/** Compteurs d'usage Google suivis (un par SKU facturé). */
export const GOOGLE_SKUS = ['dynamic_maps', 'autocomplete_requests', 'place_details_essentials', 'geocoding'] as const;
export type GoogleSku = (typeof GOOGLE_SKUS)[number];

/**
 * Suggestion d'autocomplétion, indépendante du fournisseur.
 * - Google : pas de coordonnées (il faut appeler /place/:placeId) ; le placeId peut être conservé.
 * - Photon : coordonnées incluses (données OpenStreetMap, réutilisables).
 * Dans tous les cas, la position d'une annonce = épingle confirmée par l'annonceur, jamais la suggestion.
 */
export type AddressSuggestion = {
  id: string;
  provider: 'google' | 'photon';
  label: string;
  mainText: string;
  secondaryText: string | null;
  placeId: string | null;
  /** Position proposée pour centrer la carte (Photon seulement). */
  proposedLocation: { lat: number; lng: number } | null;
  precision: GeoPrecision | null;
};

/** Détail d'un lieu Google : la position sert UNIQUEMENT à centrer la carte (conditions Google : ne pas la stocker). */
export type PlaceDetails = {
  provider: 'google';
  placeId: string;
  label: string;
  components: GeoComponents;
  proposedLocation: { lat: number; lng: number };
  storable: false;
  viewport: [number, number, number, number] | null;
};
