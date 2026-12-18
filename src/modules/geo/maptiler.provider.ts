import { GeocoderUnavailableError, type GeocodingProvider, type GeocodingResult } from './geo.types.js';

/**
 * Emplacement réservé pour MapTiler Geocoding (solution de repli payante).
 * DÉSACTIVÉ : aucun appel payant sans accord écrit de Marouane, et après vérification
 * des conditions de stockage des coordonnées. Ce fournisseur refuse donc toute requête.
 */
export class MapTilerProviderStub implements GeocodingProvider {
  readonly name = 'maptiler' as const;

  search(): Promise<GeocodingResult[]> {
    return Promise.reject(new GeocoderUnavailableError('MapTiler n’est pas activé (accord préalable requis).'));
  }

  reverse(): Promise<GeocodingResult[]> {
    return Promise.reject(new GeocoderUnavailableError('MapTiler n’est pas activé (accord préalable requis).'));
  }

  status(): Promise<{ ok: boolean; detail?: string }> {
    return Promise.resolve({ ok: false, detail: 'désactivé' });
  }
}
