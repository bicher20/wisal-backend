import express, { Router } from 'express';
import { textOf } from '../content/content.service.js';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { isTest } from '../../config/env.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { RUBRICS } from '../leads/leads.schema.js';
import * as svc from './promotions.service.js';
import { buyPromotion, myPromotionOrders, onlineOffers } from './promotions.payments.js';

/** Annonceurs : formules « À la une » vendues en ligne, achat par carte (CMI), historique de leurs achats. */
export const promotionsRouter = Router();
promotionsRouter.get('/offers', requireAuth, async (_req, res) => {
  res.json(await onlineOffers(db));
});
promotionsRouter.get('/mine', requireAuth, async (req, res) => {
  res.json({ items: await myPromotionOrders(db, req.auth!.userId) });
});
promotionsRouter.post(
  '/listings/:id/buy',
  requireAuth,
  validate({ params: z.object({ id: z.uuid() }), body: z.strictObject({ offerKey: z.string().regex(/^[a-z0-9_]{2,30}$/) }) }),
  async (req, res) => {
    res.status(201).json(await buyPromotion(db, req.auth!.userId, String(req.params.id), req.body.offerKey));
  },
);

/** Gestion des mises en avant « À la une » (commerciaux et modérateurs de l'équipe Wisal). */
export const adminPromotionsRouter = Router();
adminPromotionsRouter.use(requireAuth, requireRelation('can_manage_promotions', () => PLATFORM));

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({
  status: z.enum(['active', 'paused', 'ended']).optional(),
  kind: z.enum(['sponsored', 'editorial']).optional(),
  listingId: z.uuid().optional(),
  rubric: z.enum(RUBRICS).optional(),
  live: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
adminPromotionsRouter.get('/', validate({ query: listQuery }), async (req, res) => {
  res.json(await svc.listPromotions(db, req.validatedQuery as z.infer<typeof listQuery>));
});

const createBody = z.strictObject({
  listingId: z.uuid(),
  kind: z.enum(['sponsored', 'editorial']),
  priority: z.number().int().min(1).max(10).default(5),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date(),
  note: z.string().trim().max(500).optional(),
});
adminPromotionsRouter.post('/', validate({ body: createBody }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => ({ status: 201, body: await svc.createPromotion(db, req.body, req.auth!.userId, req.ip) })));

const patchBody = z
  .strictObject({
    kind: z.enum(['sponsored', 'editorial']),
    priority: z.number().int().min(1).max(10),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
    note: z.string().trim().max(500).nullable(),
    status: z.enum(['active', 'paused', 'ended']),
    /** Version affichée ; mise en avant modifiée depuis : 409 PROMOTION_CHANGED. */
    updatedAt: z.coerce.date(),
  })
  .partial();
adminPromotionsRouter.patch('/:id', validate({ params: idParams, body: patchBody }), async (req, res) => {
  res.json(await svc.updatePromotion(db, String(req.params.id), req.body, req.auth!.userId, req.ip));
});
adminPromotionsRouter.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await svc.deletePromotion(db, String(req.params.id), req.auth!.userId, req.ip);
  res.status(204).end();
});
const statsQuery = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() });
adminPromotionsRouter.get('/:id/stats', validate({ params: idParams, query: statsQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof statsQuery>;
  res.json(await svc.promotionStats(db, String(req.params.id), q.from, q.to));
});

// ------------------------------------------------------------------ Mesure d'audience (public)

/** 120 évènements par minute et par adresse IP. */
const eventsLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: isTest ? 1000 : 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: () => ({ code: 'TOO_MANY_REQUESTS', message: textOf('api.limite.requetes') }),
  keyGenerator: (req) => `promo-events:${ipKeyGenerator(req.ip ?? '')}`,
});

const eventsBody = z.strictObject({
  events: z.array(z.strictObject({ promotionId: z.uuid(), type: z.enum(['impression', 'click']) })).min(1).max(20),
});

/**
 * Affichages et clics de l'encart « À la une », envoyés par navigator.sendBeacon (corps text/plain JSON).
 * Monté hors protection CSRF : sendBeacon ne peut pas ajouter d'en-tête, et l'action se limite à
 * incrémenter des compteurs agrégés (aucune donnée personnelle, aucune autre modification).
 */
export const promotionEventsRouter = Router();
promotionEventsRouter.post('/', eventsLimiter, express.text({ type: ['text/plain', 'application/json'], limit: '8kb' }), async (req, res, next) => {
  try {
    let raw: unknown = req.body;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        throw AppError.badRequest('INVALID_JSON', 'Corps invalide.');
      }
    }
    const parsed = eventsBody.safeParse(raw);
    if (!parsed.success) throw AppError.badRequest('VALIDATION_ERROR', 'Données invalides.');
    await svc.recordExposures(db, parsed.data.events);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
