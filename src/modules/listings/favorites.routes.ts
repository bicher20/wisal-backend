import { Router } from 'express';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { listFavorites } from './listings.service.js';

/** Favoris de l'utilisateur, toutes rubriques confondues. */
export const favoritesRouter = Router();
favoritesRouter.get('/', requireAuth, async (req, res) => {
  res.json({ items: await listFavorites(db, req.auth!.userId) });
});
