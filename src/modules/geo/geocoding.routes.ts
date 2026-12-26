import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { geoLimiter, geoUsageLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { audit } from '../audit/audit.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { getSetting, setSetting } from '../settings/settings.service.js';
import { snapshot } from './geo.metrics.js';
import { autocomplete, geocoderStatus, MAX_LIMIT, placeDetails, publicProviderConfig, reverse, searchAddresses } from './geocoding.service.js';
import { invalidateProviderState, providerState, recordGoogleUsage, usageReport } from './geo.usage.js';

const lang = z.enum(['fr', 'ar', 'en']).optional();
const coord = (min: number, max: number) => z.coerce.number().min(min).max(max);
const sessionToken = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional();

const searchQuery = z.object({
  q: z.string().max(200),
  city: z.string().trim().max(60).optional(),
  lang,
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(6),
  lat: coord(-90, 90).optional(),
  lng: coord(-180, 180).optional(),
});
const autocompleteQuery = searchQuery.extend({ sessionToken });
const placeQuery = z.object({ lang, sessionToken });
const placeParams = z.object({ placeId: z.string().min(10).max(300) });
const reverseQuery = z.object({ lat: coord(-90, 90), lng: coord(-180, 180), lang });

const GOOGLE_ATTRIBUTION = 'Google';
const OSM_ATTRIBUTION = '© OpenStreetMap contributors';

/** Géocodage public, limité en débit. Les réponses Google ne sont jamais mises en cache (conditions Google Maps Platform). */
export const geocodingRouter = Router();

geocodingRouter.get('/provider', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await publicProviderConfig());
});

geocodingRouter.post('/usage', geoUsageLimiter, validate({ body: z.strictObject({ sku: z.literal('dynamic_maps') }) }), async (_req, res) => {
  const state = await providerState(db);
  // Seule une carte Google réellement chargée est comptée ; sinon rien à faire.
  if (state.map === 'google') await recordGoogleUsage(db, 'dynamic_maps');
  res.status(204).end();
});

geocodingRouter.use(geoLimiter);

geocodingRouter.get('/autocomplete', validate({ query: autocompleteQuery }), async (req, res) => {
  const out = await autocomplete(req.validatedQuery as z.infer<typeof autocompleteQuery>);
  res.set('Cache-Control', out.provider === 'google' ? 'no-store' : 'private, max-age=300');
  res.json({ ...out, attribution: out.provider === 'google' ? GOOGLE_ATTRIBUTION : OSM_ATTRIBUTION });
});

geocodingRouter.get('/place/:placeId', validate({ params: placeParams, query: placeQuery }), async (req, res) => {
  const place = await placeDetails(String(req.params.placeId), req.validatedQuery as z.infer<typeof placeQuery>);
  res.set('Cache-Control', 'no-store');
  res.json({ ...place, attribution: GOOGLE_ATTRIBUTION });
});

geocodingRouter.get('/reverse', validate({ query: reverseQuery }), async (req, res) => {
  const out = await reverse(req.validatedQuery as z.infer<typeof reverseQuery>);
  res.set('Cache-Control', out.provider === 'google' ? 'no-store' : 'private, max-age=300');
  res.json({ ...out, attribution: out.provider === 'google' ? GOOGLE_ATTRIBUTION : OSM_ATTRIBUTION });
});

/** Ancienne route (Photon seul), conservée pour le site actuel. */
geocodingRouter.get('/search', validate({ query: searchQuery }), async (req, res) => {
  const items = await searchAddresses(req.validatedQuery as z.infer<typeof searchQuery>);
  res.set('Cache-Control', 'private, max-age=300');
  res.json({ items, attribution: OSM_ATTRIBUTION });
});

/** Supervision et réglages pour l'équipe Wisal : quota Google par SKU, bascule forcée, plafonds. */
export const adminGeocodingRouter = Router();
adminGeocodingRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));

adminGeocodingRouter.get('/metrics', async (_req, res) => {
  res.json({ status: await geocoderStatus(), metrics: snapshot() });
});

adminGeocodingRouter.get('/usage', async (_req, res) => {
  res.json({ ...(await usageReport(db)), settings: await getSetting(db, 'geo.providers') });
});

const settingsBody = z.strictObject({
  mode: z.enum(['auto', 'google', 'selfhosted']).optional(),
  thresholdPct: z.number().int().min(10).max(100).optional(),
  caps: z
    .strictObject({
      dynamic_maps: z.number().int().min(0).optional(),
      autocomplete_requests: z.number().int().min(0).optional(),
      place_details_essentials: z.number().int().min(0).optional(),
      geocoding: z.number().int().min(0).optional(),
    })
    .optional(),
});

/** Mode et plafonds Google engagent une dépense : même droit que les autres réglages (super administrateur). */
adminGeocodingRouter.put('/settings', requireRelation('can_manage_settings', () => PLATFORM), validate({ body: settingsBody }), async (req, res) => {
  const body = req.body as z.infer<typeof settingsBody>;
  const current = await getSetting(db, 'geo.providers');
  const next = { ...current, ...(body.mode ? { mode: body.mode } : {}), ...(body.thresholdPct ? { thresholdPct: body.thresholdPct } : {}), caps: { ...current.caps, ...(body.caps ?? {}) } };
  const value = await setSetting(db, 'geo.providers', next, req.auth!.userId);
  invalidateProviderState();
  await audit(db, { actorId: req.auth!.userId, action: 'geo.providers_updated', targetType: 'setting', targetId: 'geo.providers', meta: { value }, ip: req.ip });
  res.json({ settings: value, state: await providerState(db) });
});
