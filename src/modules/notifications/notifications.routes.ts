import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { listNotifications, markRead } from './notifications.service.js';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

notificationsRouter.get('/', async (req, res) => {
  res.json(await listNotifications(db, req.auth!.userId));
});

const readBody = z.strictObject({ ids: z.union([z.array(z.uuid()).min(1).max(200), z.literal('all')]) });
notificationsRouter.post('/read', validate({ body: readBody }), async (req, res) => {
  await markRead(db, req.auth!.userId, req.body.ids);
  res.status(204).end();
});
