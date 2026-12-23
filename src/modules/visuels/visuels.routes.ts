import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { visuelsLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { MODELE_IDS } from './modeles.js';
import { FORMATS } from './provider.js';
import * as svc from './visuels.service.js';

/**
 * Studio visuel (lot L-MEDIA) : génération d'images par IA et validation humaine avant la médiathèque.
 * Même permission que la médiathèque (can_edit_content) pour lancer, consulter, valider et rejeter.
 */
export const adminVisuelsRouter = Router();
adminVisuelsRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));

const idParams = z.object({ id: z.uuid() });
const statuts = ['en_attente', 'en_cours', 'proposee', 'validee', 'rejetee', 'echec'] as const;

/** Modèles de prompt, formats, fournisseur actif et budget du mois. */
adminVisuelsRouter.get('/modeles', async (_req, res) => {
  res.json(await svc.catalogue(db));
});

adminVisuelsRouter.get(
  '/',
  validate({ query: z.object({ statut: z.enum(statuts).optional(), page: z.coerce.number().int().min(1).max(500).default(1), perPage: z.coerce.number().int().min(1).max(50).default(20) }) }),
  async (req, res) => {
    res.json(await svc.listerGenerations(db, req.validatedQuery as { statut?: (typeof statuts)[number]; page: number; perPage: number }));
  },
);

adminVisuelsRouter.post(
  '/',
  visuelsLimiter,
  validate({
    body: z.strictObject({
      modele: z.enum(MODELE_IDS),
      format: z.enum(FORMATS),
      variantes: z.number().int().min(1).max(svc.VARIANTES_MAX),
      precisions: z.string().trim().max(300).optional(),
    }),
  }),
  async (req, res) => {
    res.status(202).json(await svc.lancerGeneration(db, req.auth!.userId, req.body, req.ip));
  },
);

adminVisuelsRouter.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.lireGeneration(db, String(req.params.id)));
});

/** Aperçu privé d'une variante : réservé à l'équipe, jamais mis en cache partagé. */
adminVisuelsRouter.get('/:id/variantes/:numero/apercu', validate({ params: z.object({ id: z.uuid(), numero: z.coerce.number().int().min(1).max(svc.VARIANTES_MAX) }) }), async (req, res) => {
  const flux = await svc.apercuVariante(db, String(req.params.id), Number(req.params.numero));
  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  // Ferme le fichier si le client coupe, et la connexion si la lecture échoue
  await pipeline(flux, res).catch(() => res.destroy());
});

adminVisuelsRouter.post(
  '/:id/valider',
  validate({ params: idParams, body: z.strictObject({ numero: z.number().int().min(1).max(svc.VARIANTES_MAX), alt: z.string().trim().min(3).max(200), titre: z.string().trim().max(120).optional() }) }),
  async (req, res) => {
    res.status(201).json(await svc.validerGeneration(db, String(req.params.id), req.body, req.auth!.userId, req.ip));
  },
);

adminVisuelsRouter.post('/:id/rejeter', validate({ params: idParams, body: z.strictObject({ motif: z.string().trim().min(3).max(300) }) }), async (req, res) => {
  res.json(await svc.rejeterGeneration(db, String(req.params.id), req.body.motif, req.auth!.userId, req.ip));
});
