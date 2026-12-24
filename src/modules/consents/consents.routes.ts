import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { consentLinkLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { LEAD_RUBRICS, type LeadRubric } from '../leads/leads.schema.js';
import { linkGrantSchema, linkSchema, linkWithdrawSchema, professionalsQuery } from './consents.schema.js';
import * as svc from './consents.service.js';
import * as partners from './partners.service.js';

/** Accords de partage : partenaires et texte à montrer (public), lien signé d'un visiteur sans compte. */
export const consentsRouter = Router();
consentsRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

consentsRouter.get('/partners', validate({ query: z.object({ rubric: z.enum(LEAD_RUBRICS) }) }), async (req, res) => {
  const { rubric } = req.validatedQuery as { rubric: LeadRubric };
  res.json({ partners: await svc.offeredPartners(db, rubric) });
});
/** Professionnels souhaités dans un projet : texte et empreinte pour chacun. */
consentsRouter.get('/professionals', validate({ query: professionalsQuery }), async (req, res) => {
  res.json({ items: await svc.offeredProfessionals(db, (req.validatedQuery as z.infer<typeof professionalsQuery>).profileId) });
});

consentsRouter.post('/link/view', consentLinkLimiter, validate({ body: linkSchema }), async (req, res) => {
  res.json(await svc.viewLink(db, req.body.token));
});
consentsRouter.post('/link/grant', consentLinkLimiter, validate({ body: linkGrantSchema }), async (req, res) => {
  await svc.grantByLink(db, req.body.token, req.body.partnerId, req.body.consentVersion);
  res.status(204).end();
});
consentsRouter.post('/link/withdraw', consentLinkLimiter, validate({ body: linkWithdrawSchema }), async (req, res) => {
  await svc.withdrawByLink(db, req.body.token, req.body.partnerId);
  res.status(204).end();
});

export const adminPartnersRouter = Router();
adminPartnersRouter.use(requireAuth, requireRelation('can_manage_leads', () => PLATFORM));
adminPartnersRouter.get('/', async (_req, res) => {
  res.json({ items: await partners.listPartners(db) });
});
adminPartnersRouter.get('/organizations', validate({ query: partners.partnerOrganizationsQuery }), async (req, res) => {
  res.json({ items: await partners.searchPartnerOrganizations(db, (req.validatedQuery as z.infer<typeof partners.partnerOrganizationsQuery>).q) });
});
adminPartnersRouter.post('/', validate({ body: partners.createPartnerSchema }), async (req, res) => {
  res.status(201).json(await partners.savePartner(db, null, req.body, req.auth!.userId));
});
adminPartnersRouter.patch('/:id', validate({ params: z.object({ id: z.uuid() }), body: partners.updatePartnerSchema }), async (req, res) => {
  res.json(await partners.savePartner(db, String(req.params.id), req.body, req.auth!.userId));
});
