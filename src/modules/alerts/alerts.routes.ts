import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { savedSearches } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { auMoinsUnChamp } from '../../shared/validation/au-moins-un-champ.js';
import { AppError } from '../../shared/utils/AppError.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { alertInput, createAlert } from './alerts.service.js';

export const alertsRouter = Router();
alertsRouter.use(requireAuth);
const idParams = z.object({ id: z.uuid() });

alertsRouter.get('/', async (req, res) => {
  res.json({ items: await db.select().from(savedSearches).where(eq(savedSearches.userId, req.auth!.userId)).orderBy(desc(savedSearches.createdAt)) });
});
alertsRouter.post('/', validate({ body: alertInput }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => ({ status: 201, body: await createAlert(db, req.auth!.userId, req.body) })));
alertsRouter.patch('/:id', validate({ params: idParams, body: auMoinsUnChamp(z.strictObject({ active: z.boolean(), frequency: z.enum(['daily', 'weekly']), name: z.string().trim().min(2).max(80) }).partial()) }), async (req, res) => {
  const [a] = await db.update(savedSearches).set(req.body).where(and(eq(savedSearches.id, String(req.params.id)), eq(savedSearches.userId, req.auth!.userId))).returning();
  if (!a) throw AppError.notFound('Alerte introuvable.');
  res.json(a);
});
alertsRouter.delete('/:id', validate({ params: idParams }), async (req, res) => {
  const [a] = await db.delete(savedSearches).where(and(eq(savedSearches.id, String(req.params.id)), eq(savedSearches.userId, req.auth!.userId))).returning({ id: savedSearches.id });
  if (!a) throw AppError.notFound('Alerte introuvable.');
  res.status(204).end();
});
