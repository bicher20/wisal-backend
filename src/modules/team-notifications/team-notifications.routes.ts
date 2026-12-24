import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { isTest } from '../../config/env.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import * as svc from './team-notifications.service.js';

/**
 * Notifications de l'équipe Wisal.
 * - Centre de notifications : tout membre de l'équipe, chacun pour les catégories que son rôle permet (CATEGORY_RIGHT).
 * - Réglages, emails de test, journal des envois : droit « can_manage_notifications ».
 */
export const adminTeamNotificationsRouter = Router();
adminTeamNotificationsRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));
const manage = requireRelation('can_manage_notifications', () => PLATFORM);

const categoryParams = z.object({ category: z.enum(svc.TEAM_CATEGORIES) });

// ---- Réglages
adminTeamNotificationsRouter.get('/settings', manage, async (_req, res) => {
  const config = await svc.getTeamConfig(db);
  res.json({
    categories: svc.TEAM_CATEGORIES.map((c) => ({ category: c, label: svc.CATEGORY_LABELS[c], ...config[c] })),
    warnings: svc.configWarnings(config),
  });
});

const categoryBody = z.strictObject({
  enabled: z.boolean(),
  recipients: z.array(z.string().trim().toLowerCase().pipe(z.email({ message: 'Adresse email invalide.' }))).max(20, '20 adresses au plus par catégorie.'),
});
adminTeamNotificationsRouter.put('/settings/:category', manage, validate({ params: categoryParams, body: categoryBody }), async (req, res) => {
  const category = req.params.category as svc.TeamCategory;
  const config = await svc.updateCategory(db, category, req.body, req.auth!.userId, req.ip);
  res.json({ category, label: svc.CATEGORY_LABELS[category], ...config[category], warnings: svc.configWarnings(config) });
});

/** Emails de test : 5 par tranche de 10 minutes et par membre de l'équipe. */
const testLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: isTest ? 3 : 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  // rien-en-dur: écran de l’équipe (envoi d’e-mails de test)
  message: { code: 'TOO_MANY_REQUESTS', message: 'Trop d’emails de test. Réessayez dans quelques minutes.' },
  keyGenerator: (req) => `team-test:${req.auth?.userId ?? 'anonyme'}`,
});
adminTeamNotificationsRouter.post('/settings/:category/test', manage, testLimiter, validate({ params: categoryParams }), async (req, res) => {
  res.status(202).json(await svc.sendTestEmail(db, req.params.category as svc.TeamCategory, req.auth!.userId, req.ip));
});

// ---- Centre de notifications
const feedQuery = z.object({
  category: z.enum(svc.TEAM_CATEGORIES).optional(),
  unread: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});
adminTeamNotificationsRouter.get('/feed', validate({ query: feedQuery }), async (req, res) => {
  res.json(await svc.listFeed(db, req.auth!.userId, req.validatedQuery as z.infer<typeof feedQuery>));
});
adminTeamNotificationsRouter.post('/feed/read', validate({ body: z.strictObject({ ids: z.union([z.literal('all'), z.array(z.uuid()).min(1).max(200)]) }) }), async (req, res) => {
  await svc.markRead(db, req.auth!.userId, req.body.ids);
  res.status(204).end();
});

// ---- Journal des envois
const deliveriesQuery = z.object({
  category: z.enum(svc.TEAM_CATEGORIES).optional(),
  status: z.enum(['queued', 'sent', 'failed', 'deferred', 'delivered', 'bounced', 'complained', 'delivery_failed', 'suppressed']).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
adminTeamNotificationsRouter.get('/deliveries', manage, validate({ query: deliveriesQuery }), async (req, res) => {
  res.json(await svc.listDeliveries(db, req.auth!.userId, req.validatedQuery as z.infer<typeof deliveriesQuery>));
});
