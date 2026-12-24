import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { consentLinkLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import * as svc from './organizations.invitations.js';

/** Lien d'invitation dans une structure (A07-7) : lecture sans connexion, acceptation avec le compte de l'adresse invitée. */
export const invitationsRouter = Router();
const body = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/) });

invitationsRouter.post('/view', consentLinkLimiter, validate({ body }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await svc.viewInvitation(db, req.body.token));
});
invitationsRouter.post('/accept', consentLinkLimiter, requireAuth, validate({ body }), async (req, res) => {
  res.json(await svc.acceptInvitation(db, req.auth!.userId, req.body.token));
});
