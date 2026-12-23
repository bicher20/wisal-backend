/**
 * Données d'exemple (démo client) : domaine réservé des comptes d'exemple. Aucune boîte réelle derrière :
 * aucun email n'y est jamais envoyé (voir sendMail), pour ne pas dégrader la réputation d'envoi du domaine.
 */
export const EXAMPLE_EMAIL_DOMAIN = 'exemple.wisal.ma';

export function isExampleEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${EXAMPLE_EMAIL_DOMAIN}`);
}

/** Adresse d'un compte supprimé (« supprime-…@wisal.invalid ») : domaine réservé, qui n'existe jamais (RFC 2606). */
export function isDeletedEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith('.invalid');
}

/** Adresses du site public : jamais de données d'exemple (une instance de démonstration a sa propre adresse). */
const PUBLIC_HOSTS = new Set(['wisal.ma', 'www.wisal.ma', 'api.wisal.ma', 'admin.wisal.ma']);

/**
 * Garde-fou du chargement des données d'exemple. Retourne le motif du refus, ou null si le chargement est permis :
 * - hors production : base locale uniquement ;
 * - en production : seulement une instance de démonstration explicitement autorisée (DEMO_DATA_ALLOWED=true)
 *   dont les adresses ne sont pas celles du site public.
 */
export function demoDataRefusal(e: { NODE_ENV: string; DATABASE_URL: string; WEB_URL: string; API_PUBLIC_URL?: string | undefined; DEMO_DATA_ALLOWED?: string | undefined }): string | null {
  const hosts = [e.WEB_URL, e.API_PUBLIC_URL].filter((u): u is string => !!u).map((u) => new URL(u).hostname.toLowerCase());
  if (e.NODE_ENV === 'production') {
    if (e.DEMO_DATA_ALLOWED !== 'true') return 'Refusé : données d’exemple interdites en production (instance de démonstration : DEMO_DATA_ALLOWED=true).';
    const bad = hosts.find((h) => PUBLIC_HOSTS.has(h));
    if (bad) return `Refusé : « ${bad} » est l’adresse du site public, pas une instance de démonstration.`;
    return null;
  }
  const dbHost = new URL(e.DATABASE_URL).hostname;
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(dbHost)) return `Refusé : la base « ${dbHost} » n’est pas locale (hors production, seule une base locale est acceptée).`;
  return null;
}
