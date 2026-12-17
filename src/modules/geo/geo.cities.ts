/**
 * Centres approximatifs des principales villes du Maroc : servent uniquement à orienter
 * les résultats de recherche vers la ville choisie (« location bias »), jamais à positionner une annonce.
 */
export const CITY_CENTERS: Record<string, { lat: number; lng: number }> = {
  casablanca: { lat: 33.5731, lng: -7.5898 },
  rabat: { lat: 34.0209, lng: -6.8416 },
  marrakech: { lat: 31.6295, lng: -7.9811 },
  tanger: { lat: 35.7595, lng: -5.834 },
  fes: { lat: 34.0181, lng: -5.0078 },
  agadir: { lat: 30.4278, lng: -9.5981 },
  meknes: { lat: 33.8935, lng: -5.5473 },
  oujda: { lat: 34.6814, lng: -1.9086 },
  kenitra: { lat: 34.261, lng: -6.5802 },
  tetouan: { lat: 35.5785, lng: -5.3684 },
};

export function cityKey(city: string): string {
  return city
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/^tangier$/, 'tanger')
    .replace(/^fez$/, 'fes');
}

export function cityCenter(city: string | undefined): { lat: number; lng: number } | undefined {
  return city ? CITY_CENTERS[cityKey(city)] : undefined;
}

/** Emprise du Maroc (Sahara compris) : contrôle des coordonnées reçues. */
export const MOROCCO_BBOX = { west: -17.2, south: 20.7, east: -0.9, north: 36.1 } as const;

export function insideMorocco(lat: number, lng: number): boolean {
  return lat >= MOROCCO_BBOX.south && lat <= MOROCCO_BBOX.north && lng >= MOROCCO_BBOX.west && lng <= MOROCCO_BBOX.east;
}
