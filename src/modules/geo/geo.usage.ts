import { and, eq, isNull, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { geoUsage } from '../../db/schema.js';
import { audit } from '../audit/audit.service.js';
import { getSetting } from '../settings/settings.service.js';
import { notifyTeam } from '../team-notifications/team-notifications.service.js';
import { escape, layout } from '../../shared/email/templates.js';
import { logger } from '../../shared/utils/logger.js';
import { GOOGLE_SKUS, type GeocoderName, type GoogleSku, type MapProviderName } from './geo.types.js';

/**
 * Compteur d'usage Google et décision de bascule (décision du 17/12/2026) :
 * - mode « auto » : Google tant que l'usage du mois reste sous le seuil (80 % du quota gratuit par défaut) ;
 * - au-delà, bascule sur la carte hébergée (PMTiles) et/ou Photon jusqu'au mois suivant ;
 * - « google » ou « selfhosted » : choix forcé par l'équipe (paramètre geo.providers).
 * Compteurs durables en base (upsert atomique) ; l'état calculé est mis en cache 30 s en mémoire.
 */

/** Mois de facturation suivi (UTC). Google facture au mois calendaire ; un écart de quelques heures au changement de mois est sans effet pratique avec un seuil à 80 %. */
export function currentMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export type ProviderState = {
  month: string;
  mode: 'auto' | 'google' | 'selfhosted';
  thresholdPct: number;
  map: MapProviderName;
  geocoder: GeocoderName;
  usage: Record<GoogleSku, { count: number; cap: number; pct: number; overThreshold: boolean }>;
  googleConfigured: { map: boolean; places: boolean };
  reasons: string[];
};

let cache: { at: number; value: ProviderState } | null = null;
const TTL_MS = 30_000;

export function invalidateProviderState() {
  cache = null;
}

let fallbackAvailable: () => boolean = () => !!env.PHOTON_URL;
/** Le service de géocodage indique si un géocodeur de repli (Photon) est configuré. */
export function setFallbackAvailable(fn: () => boolean) {
  fallbackAvailable = fn;
  cache = null;
}

let keysOverride: { map: boolean; places: boolean } | null = null;
/** Tests : simule la présence des clés Google sans en écrire aucune. */
export function overrideGoogleKeys(k: { map: boolean; places: boolean } | null) {
  keysOverride = k;
  cache = null;
}

async function usageRows(db: DbOrTx, month: string) {
  const rows = await db.select({ sku: geoUsage.sku, count: geoUsage.count }).from(geoUsage).where(eq(geoUsage.month, month));
  return Object.fromEntries(rows.map((r) => [r.sku, r.count])) as Partial<Record<GoogleSku, number>>;
}

export async function computeProviderState(db: DbOrTx, now = new Date()): Promise<ProviderState> {
  const month = currentMonth(now);
  const cfg = await getSetting(db, 'geo.providers');
  const counts = await usageRows(db, month);
  const usage = Object.fromEntries(
    GOOGLE_SKUS.map((sku) => {
      const count = counts[sku] ?? 0;
      const cap = cfg.caps[sku];
      const pct = cap > 0 ? Math.round((count / cap) * 1000) / 10 : 100;
      return [sku, { count, cap, pct, overThreshold: cap <= 0 || count >= (cap * cfg.thresholdPct) / 100 }];
    }),
  ) as ProviderState['usage'];
  const googleConfigured = keysOverride ?? { map: !!env.GOOGLE_MAPS_BROWSER_KEY, places: !!env.GOOGLE_PLACES_API_KEY };
  const reasons: string[] = [];

  let map: MapProviderName = 'google';
  if (cfg.mode === 'selfhosted') {
    map = 'selfhosted';
    reasons.push('carte : mode hébergé forcé par l’équipe');
  } else if (!googleConfigured.map) {
    map = 'selfhosted';
    reasons.push('carte : aucune clé Google navigateur configurée');
  } else if (cfg.mode === 'auto' && usage.dynamic_maps.overThreshold) {
    map = 'selfhosted';
    reasons.push(`carte : seuil de ${cfg.thresholdPct} % du quota gratuit atteint`);
  }

  const placesOver = usage.autocomplete_requests.overThreshold || usage.place_details_essentials.overThreshold;
  let geocoder: GeocoderName;
  if (cfg.mode !== 'selfhosted' && googleConfigured.places && !(cfg.mode === 'auto' && placesOver)) geocoder = 'google';
  else {
    if (cfg.mode === 'selfhosted') reasons.push('adresses : mode hébergé forcé par l’équipe');
    else if (!googleConfigured.places) reasons.push('adresses : aucune clé Google serveur configurée');
    else reasons.push(`adresses : seuil de ${cfg.thresholdPct} % du quota gratuit atteint`);
    geocoder = fallbackAvailable() ? 'photon' : 'none';
    if (geocoder === 'none') reasons.push('adresses : Photon non configuré, placement manuel uniquement');
  }
  return { month, mode: cfg.mode, thresholdPct: cfg.thresholdPct, map, geocoder, usage, googleConfigured, reasons };
}

export async function providerState(db: DbOrTx): Promise<ProviderState> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const value = await computeProviderState(db);
  cache = { at: Date.now(), value };
  return value;
}

/** Ajoute `n` appels au compteur du mois ; prévient l'équipe (une fois par mois et par SKU) au franchissement du seuil. */
export async function recordGoogleUsage(db: DbOrTx, sku: GoogleSku, n = 1, now = new Date()): Promise<number> {
  const month = currentMonth(now);
  const [row] = await db
    .insert(geoUsage)
    .values({ month, sku, count: n })
    .onConflictDoUpdate({ target: [geoUsage.month, geoUsage.sku], set: { count: sql`${geoUsage.count} + ${n}`, updatedAt: sql`now()` } })
    .returning({ count: geoUsage.count });
  const count = row?.count ?? n;
  const cfg = await getSetting(db, 'geo.providers');
  const cap = cfg.caps[sku];
  if (count >= (cap * cfg.thresholdPct) / 100) {
    // Une seule alerte : la ligne n'est marquée qu'une fois (alerted_at nul → maintenant)
    const marked = await db
      .update(geoUsage)
      .set({ alertedAt: sql`now()` })
      .where(and(eq(geoUsage.month, month), eq(geoUsage.sku, sku), isNull(geoUsage.alertedAt)))
      .returning({ sku: geoUsage.sku });
    if (marked.length) {
      invalidateProviderState();
      await alertTeam(db, { sku, count, cap, thresholdPct: cfg.thresholdPct, month, mode: cfg.mode });
    }
  }
  return count;
}

const SKU_LABEL: Record<GoogleSku, string> = {
  dynamic_maps: 'Affichages de carte (Dynamic Maps)',
  autocomplete_requests: 'Autocomplétion d’adresses (Autocomplete Requests)',
  place_details_essentials: 'Détails de lieu (Place Details Essentials)',
  geocoding: 'Recherche inverse (Geocoding)',
};

/**
 * Alerte de l'équipe : centre de notifications de l'admin (catégorie « Quota des cartes Google »),
 * plus un email si la catégorie est activée et a des destinataires (réglages des notifications de l'équipe).
 */
async function alertTeam(db: DbOrTx, a: { sku: GoogleSku; count: number; cap: number; thresholdPct: number; month: string; mode: string }) {
  const switched = a.mode === 'auto';
  const subject = `Cartes Wisal : ${a.thresholdPct} % du quota gratuit Google atteint (${SKU_LABEL[a.sku]})`;
  const text = `${SKU_LABEL[a.sku]} : ${a.count} appels sur ${a.cap} gratuits ce mois-ci (${a.month}). ${
    switched ? 'Le site est passé automatiquement sur la carte et la recherche d’adresses hébergées jusqu’au mois prochain.' : `Mode actuel : ${a.mode} (aucune bascule automatique).`
  }`;
  logger.warn({ geo: { alert: a } }, 'quota Google : seuil atteint');
  await audit(db, { actorId: null, action: 'geo.quota_threshold', targetType: 'geo', targetId: a.sku, meta: a });
  try {
    await notifyTeam(db as Db, 'map_quota', {
      title: subject,
      summary: text,
      link: '/cartes',
      payload: a,
      email: { subject, text, html: layout(subject, `<p>${escape(text)}</p>`), tag: 'geo-quota' },
    });
  } catch (err) {
    logger.error({ err }, 'alerte quota Google : notification impossible');
  }
}

export async function usageReport(db: DbOrTx) {
  invalidateProviderState();
  return computeProviderState(db);
}
