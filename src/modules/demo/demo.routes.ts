import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { exampleCounts, purgeExamples, totalOf } from './demo.service.js';

/** Données d'exemple (démo client) : décompte et suppression, réservés au super-admin. */
export const adminDemoRouter = Router();
adminDemoRouter.use(requireAuth, requireRelation('can_manage_users', () => PLATFORM));

adminDemoRouter.get('/', async (_req, res) => {
  const counts = await exampleCounts(db);
  res.json({ counts, total: totalOf(counts) });
});

/** Suppression définitive : confirmation saisie obligatoire, journalisée dans l'audit. */
adminDemoRouter.post('/purge', validate({ body: z.strictObject({ confirm: z.literal('SUPPRIMER LES EXEMPLES') }) }), async (req, res) => {
  const r = await purgeExamples(db, { actorId: req.auth!.userId, ip: req.ip });
  res.json({ deleted: r.deleted, total: totalOf(r.deleted), files: r.files });
});
