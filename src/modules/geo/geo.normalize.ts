/**
 * Normalisation des saisies avant envoi au géocodeur et pour les clés de cache.
 * - Arabe : suppression du tatweel et des signes diacritiques (harakat), qui empêchent les correspondances.
 * - Latin : espaces, ponctuation parasite ; les accents sont gardés pour la recherche (Photon les gère)
 *   mais retirés pour la clé de cache (« Maârif » et « Maarif » partagent le même cache).
 */

const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const TATWEEL = /\u0640/g;
// eslint-disable-next-line no-control-regex -- retrait volontaire des caractères de contrôle et de direction
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;

export const MAX_QUERY_LENGTH = 120;

export function normalizeQuery(input: string): string {
  return input
    .normalize('NFC')
    .replace(CONTROL, ' ')
    .replace(TATWEEL, '')
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[«»"“”„]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_LENGTH);
}

/** Forme canonique pour le cache : minuscules, sans accents latins, alif unifié. */
export function cacheKeyText(query: string): string {
  // Variantes arabes unifiées AVANT la décomposition NFD (qui sépare la hamza de l'alif)
  return normalizeQuery(query)
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u0653-\u0655]/g, '');
}

export function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}
