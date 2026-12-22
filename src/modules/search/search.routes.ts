import { Router } from 'express';
import { db } from '../../db/client.js';
import { searchSuggestLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { suggestQuery, type SuggestQuery } from './search.schema.js';
import * as svc from './search.service.js';

export const searchRouter = Router();

/**
 * GET /api/search/suggest?q=&rubric=immo|transfer&limit=
 * Réponse : { items: [{ rubric, slug, title, city }], cities: [{ name, count }] } — annonces publiées uniquement.
 */
searchRouter.get('/suggest', searchSuggestLimiter, validate({ query: suggestQuery }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await svc.suggest(db, req.validatedQuery as SuggestQuery));
});
