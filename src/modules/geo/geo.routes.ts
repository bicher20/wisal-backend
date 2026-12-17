import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { neighborhoodInput, neighborhoodUpdate } from './geo.schema.js';
import * as svc from './geo.service.js';

const idParams = z.object({ id: z.uuid() });

// ------------------------------------------------------------ Public : filtres ville → quartier, quartier d'un point
export const geoRouter = Router();

geoRouter.get(
  '/neighborhoods',
  validate({ query: z.object({ city: z.string().trim().max(80).optional(), q: z.string().trim().max(80).optional(), geometry: z.enum(['true']).optional() }) }),
  async (req, res) => {
    const q = req.validatedQuery as { city?: string; q?: string; geometry?: 'true' };
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ items: await svc.listNeighborhoods(db, { city: q.city, q: q.q, withGeometry: q.geometry === 'true' }) });
  },
);

geoRouter.get('/neighborhoods/at', validate({ query: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }) }), async (req, res) => {
  const q = req.validatedQuery as { lat: number; lng: number };
  res.json({ neighborhood: await svc.neighborhoodAt(db, q.lat, q.lng) });
});

// ------------------------------------------------------------ Admin : gestion des contours (équipe contenu)
export const adminGeoRouter = Router();
adminGeoRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));

adminGeoRouter.get('/neighborhoods', validate({ query: z.object({ city: z.string().trim().max(80).optional(), q: z.string().trim().max(80).optional() }) }), async (req, res) => {
  const q = req.validatedQuery as { city?: string; q?: string };
  res.json({ items: await svc.listNeighborhoods(db, { city: q.city, q: q.q, withGeometry: true }) });
});
adminGeoRouter.get('/neighborhoods/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.getNeighborhood(db, String(req.params.id)));
});
adminGeoRouter.post('/neighborhoods', validate({ body: neighborhoodInput }), async (req, res) => {
  res.status(201).json(await svc.createNeighborhood(db, req.body, req.auth!.userId));
});
adminGeoRouter.patch('/neighborhoods/:id', validate({ params: idParams, body: neighborhoodUpdate }), async (req, res) => {
  res.json(await svc.updateNeighborhood(db, String(req.params.id), req.body, req.auth!.userId));
});
adminGeoRouter.delete('/neighborhoods/:id', validate({ params: idParams }), async (req, res) => {
  await svc.deleteNeighborhood(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});
/** Recalcul complet de l'affectation des annonces aux quartiers (aussi lancé chaque nuit). */
adminGeoRouter.post('/neighborhoods/reassign', async (req, res) => {
  res.json({ updated: await svc.reassignNeighborhoods(db) });
});
