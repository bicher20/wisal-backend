import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { organizationType } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { decide, listForReview } from './organizations.service.js';

/** Routes de l'admin : vérification des structures (agences, fournisseurs…). */
export const adminOrganizationsRouter = Router();

adminOrganizationsRouter.use(requireAuth, requireRelation('can_moderate', () => PLATFORM));

const listQuery = z.object({
  status: z.enum(['pending', 'approved', 'rejected']).default('pending'),
  /** Filtre par type de structure (ex. « lab » pour la file de vérification Wisal Lab). */
  type: z.enum(organizationType.enumValues).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});
const idParams = z.object({ id: z.uuid() });
const decisionBody = z.strictObject({
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().min(3).max(500).optional(),
  /** Version affichée à l'équipe ; structure changée depuis : 409 ORGANIZATION_CHANGED. Absente : ancien admin. */
  updatedAt: z.coerce.date().optional(),
});

adminOrganizationsRouter.get('/', validate({ query: listQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof listQuery>;
  res.json(await listForReview(db, q.status, q.limit, q.offset, q.type));
});

adminOrganizationsRouter.post('/:id/decision', validate({ params: idParams, body: decisionBody }), async (req, res) => {
  const org = await decide(db, {
    organizationId: String(req.params.id),
    decision: req.body.decision,
    reason: req.body.reason,
    updatedAt: req.body.updatedAt,
    actorId: req.auth!.userId,
    ip: req.ip,
  });
  res.json(org);
});
