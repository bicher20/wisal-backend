import express, { Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { isTest } from '../../config/env.js';
import { db } from '../../db/client.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { validate } from '../../shared/middlewares/validate.js';
import { logger } from '../../shared/utils/logger.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { cmiCallbackReply, cmiConfig } from './cmi.js';
import { buyCreditPack } from './credit-packs.js';
import { handleCallback, handleReturn, listPayments, markRefunded, paymentEventsFor, paymentStatus, type PaymentListQuery } from './payments.service.js';
// Objets payables branchés sur le module (chaque import enregistre son gestionnaire)
import '../supply/supply.service.js';
import '../academy/academy.payments.js';
import '../promotions/promotions.payments.js';

/** Corps « clé=valeur » envoyé par le CMI → dictionnaire de chaînes (dernière valeur si un champ est répété). */
const toParams = (body: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((body ?? {}) as Record<string, unknown>)) out[k] = Array.isArray(v) ? String(v[v.length - 1] ?? '') : String(v ?? '');
  return out;
};

/**
 * Routes appelées par la banque (pas de cookie de session, pas de jeton CSRF) : montées AVANT la protection CSRF.
 * L'authenticité repose sur le hash SHA-512 signé avec la clé du magasin.
 */
export const cmiPublicRouter = Router();
cmiPublicRouter.use(express.urlencoded({ extended: false, limit: '32kb', parameterLimit: 100 }));
cmiPublicRouter.use(
  rateLimit({
    windowMs: 60_000,
    limit: isTest ? 10_000 : 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
  }),
);

cmiPublicRouter.post('/callback', async (req, res) => {
  let ok = false;
  try {
    ok = await handleCallback(db, toParams(req.body));
  } catch (err) {
    logger.error({ err }, 'Rappel CMI en erreur');
  }
  res.type('text/plain').send(cmiCallbackReply(ok));
});

const returnHandler = (source: 'ok' | 'fail') => async (req: express.Request, res: express.Response) => {
  let reference = '';
  try {
    reference = (await handleReturn(db, source, toParams(req.body))).reference;
  } catch (err) {
    logger.error({ err }, 'Retour CMI en erreur');
  }
  // La page du site relit le statut réel auprès de l'API : l'adresse de retour seule ne prouve rien
  const target = source === 'ok' ? 'paiement/ok' : 'paiement/echec';
  res.redirect(303, `${cmiConfig().webUrl}/${target}${reference ? `?ref=${encodeURIComponent(reference)}` : ''}`);
};
cmiPublicRouter.post('/ok', returnHandler('ok'));
cmiPublicRouter.post('/fail', returnHandler('fail'));

/** Côté client : statut d'un paiement (titulaire ou email du payeur), achat d'un pack de crédits par carte. */
export const paymentsRouter = Router();
const ref = z.object({ reference: z.string().regex(/^[A-Z0-9]{6,64}$/) });

paymentsRouter.get('/status/:reference', optionalAuth, validate({ params: ref, query: z.object({ email: z.email().max(200).optional() }) }), async (req, res) => {
  const q = req.validatedQuery as { email?: string };
  res.json(await paymentStatus(db, String(req.params.reference), { userId: req.auth?.userId, email: q.email }));
});

paymentsRouter.post('/credit-packs', requireAuth, validate({ body: z.strictObject({ packKey: z.string().regex(/^[a-z0-9_]{2,30}$/) }) }), async (req, res) => {
  res.status(201).json(await buyCreditPack(db, req.auth!.userId, req.body.packKey));
});

/** Administration : liste des paiements, journal d'un paiement, remboursement constaté (super administrateur). */
export const adminPaymentsRouter = Router();
adminPaymentsRouter.use(requireAuth);
adminPaymentsRouter.get(
  '/',
  requireRelation('can_manage_orders', () => PLATFORM),
  validate({
    query: z.object({
      status: z.enum(['created', 'paid', 'failed', 'expired', 'cancelled', 'refunded']).optional(),
      payableType: z.enum(['supply_order', 'credit_pack', 'promotion', 'academy_registration']).optional(),
      q: z.string().trim().min(2).max(100).optional(),
      page: z.coerce.number().int().min(1).max(1000).default(1),
      pageSize: z.coerce.number().int().min(10).max(100).default(50),
    }),
  }),
  async (req, res) => {
    res.json(await listPayments(db, req.validatedQuery as PaymentListQuery));
  },
);
adminPaymentsRouter.get('/:id/events', requireRelation('can_manage_orders', () => PLATFORM), validate({ params: z.object({ id: z.uuid() }) }), async (req, res) => {
  res.json({ items: await paymentEventsFor(db, String(req.params.id)) });
});
adminPaymentsRouter.post(
  '/:id/refund',
  requireRelation('can_manage_payments', () => PLATFORM),
  validate({ params: z.object({ id: z.uuid() }), body: z.strictObject({ note: z.string().trim().min(5).max(500) }) }),
  cleEnvoi,
  (req, res) => envoiUnique(req, res, async (db) => ({ status: 200, body: await markRefunded(db, String(req.params.id), req.auth!.userId, req.body.note, req.ip) })),
);
