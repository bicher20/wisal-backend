import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { geoLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { snapshot } from './geo.metrics.js';
import { geocoderStatus, MAX_LIMIT, reverseGeocode, searchAddresses } from './geo.service.js';

const lang = z.enum(['fr', 'ar', 'en']).optional();
const coord = (min: number, max: number) => z.coerce.number().min(min).max(max);

const searchQuery = z.object({
  q: z.string().max(200),
  city: z.string().trim().max(60).optional(),
  lang,
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(6),
  lat: coord(-90, 90).optional(),
  lng: coord(-180, 180).optional(),
});
const reverseQuery = z.object({ lat: coord(-90, 90), lng: coord(-180, 180), lang });

/** Recherche d'adresse (autocomplétion) et recherche inverse — publiques, limitées en débit. */
export const geoRouter = Router();
geoRouter.use(geoLimiter);

geoRouter.get('/search', validate({ query: searchQuery }), async (req, res) => {
  const items = await searchAddresses(req.validatedQuery as z.infer<typeof searchQuery>);
  res.set('Cache-Control', 'private, max-age=300');
  res.json({ items, attribution: '© OpenStreetMap contributors' });
});

geoRouter.get('/reverse', validate({ query: reverseQuery }), async (req, res) => {
  const items = await reverseGeocode(req.validatedQuery as z.infer<typeof reverseQuery>);
  res.set('Cache-Control', 'private, max-age=300');
  res.json({ items, attribution: '© OpenStreetMap contributors' });
});

/** Supervision pour l'équipe Wisal : état du géocodeur, taux d'erreur, latences, cache. */
export const adminGeoRouter = Router();
adminGeoRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));
adminGeoRouter.get('/metrics', async (_req, res) => {
  res.json({ status: await geocoderStatus(), metrics: snapshot() });
});
