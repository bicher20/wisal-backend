import { Router } from 'express';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { listingPrescreens, listings, reports } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { RUBRICS } from '../leads/leads.schema.js';
import { moderateListing, setContactMode } from '../listings/listings.service.js';
import { featureFromModeration } from '../promotions/promotions.service.js';

/** Modération des annonces de toutes les rubriques et traitement des signalements. */
export const moderationRouter = Router();
moderationRouter.use(requireAuth, requireRelation('can_moderate', () => PLATFORM));

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({
  status: z.enum(['pending_review', 'published', 'rejected', 'expired', 'archived', 'draft']).default('pending_review'),
  rubric: z.enum(RUBRICS).optional(),
  /** Recherche : titre, ville, quartier, slug, ou identifiant exact. */
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

moderationRouter.get('/listings', validate({ query: listQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof listQuery>;
  let search;
  if (q.q) {
    const like = `%${likeEscape(q.q)}%`;
    const isUuid = z.uuid().safeParse(q.q).success;
    search = or(ilike(listings.title, like), ilike(listings.city, like), ilike(listings.district, like), ilike(listings.slug, like), isUuid ? sql`${listings.id} = ${q.q}::uuid` : undefined);
  }
  // File priorisée : en attente de modération, les annonces au score de pré-tri le plus élevé d'abord (automatisation #55)
  const rows = await db
    .select({ l: listings, prescreen: { score: listingPrescreens.score, flags: listingPrescreens.flags, checkedAt: listingPrescreens.checkedAt } })
    .from(listings)
    .leftJoin(listingPrescreens, eq(listingPrescreens.listingId, listings.id))
    .where(and(eq(listings.status, q.status), q.rubric ? eq(listings.rubric, q.rubric) : undefined, search))
    .orderBy(...(q.status === 'pending_review' ? [sql`coalesce(${listingPrescreens.score}, 0) desc`, asc(listings.updatedAt)] : [desc(listings.updatedAt)]))
    .limit(q.limit)
    .offset(q.offset);
  res.json({ items: rows.map((r) => ({ ...r.l, prescreen: r.prescreen?.checkedAt ? r.prescreen : null })) });
});

moderationRouter.post(
  '/listings/:id/decision',
  validate({ params: idParams, body: z.strictObject({ decision: z.enum(['approve', 'reject']), reason: z.string().trim().min(3).max(500).optional(), updatedAt: z.coerce.date().optional() }) }),
  async (req, res) => {
    res.json(await moderateListing(db, { listingId: String(req.params.id), decision: req.body.decision, reason: req.body.reason, updatedAt: req.body.updatedAt, actorId: req.auth!.userId, ip: req.ip }));
  },
);

/**
 * Raccourci historique « À la une » : crée une mise en avant (éditoriale par défaut) pour N jours,
 * ou arrête les mises en avant de l'annonce (days: null). La gestion complète est dans /api/admin/promotions.
 */
moderationRouter.post(
  '/listings/:id/feature',
  validate({ params: idParams, body: z.strictObject({ days: z.number().int().min(1).max(365).nullable(), kind: z.enum(['sponsored', 'editorial']).default('editorial') }) }),
  async (req, res) => {
    res.json(await featureFromModeration(db, String(req.params.id), req.body.days, req.auth!.userId, req.body.kind));
  },
);

moderationRouter.post('/listings/:id/contact-mode', validate({ params: idParams, body: z.strictObject({ mode: z.enum(['wisal', 'direct']) }) }), async (req, res) => {
  res.json(await setContactMode(db, String(req.params.id), req.body.mode, req.auth!.userId));
});

moderationRouter.get('/reports', validate({ query: z.object({ status: z.enum(['open', 'resolved', 'dismissed']).default('open') }) }), async (req, res) => {
  const q = req.validatedQuery as { status: 'open' | 'resolved' | 'dismissed' };
  res.json({ items: await db.select().from(reports).where(eq(reports.status, q.status)).orderBy(desc(reports.createdAt)).limit(200) });
});

moderationRouter.post('/reports/:id', validate({ params: idParams, body: z.strictObject({ status: z.enum(['resolved', 'dismissed']) }) }), async (req, res) => {
  // Déjà traité (geste rejoué, autre modérateur) : la première décision reste, rien n'est réécrit
  const [r] = await db.update(reports).set({ status: req.body.status, resolvedById: req.auth!.userId }).where(and(eq(reports.id, String(req.params.id)), eq(reports.status, 'open'))).returning();
  if (!r) {
    const [decided] = await db.select().from(reports).where(eq(reports.id, String(req.params.id)));
    if (!decided) throw AppError.notFound();
    return void res.json(decided);
  }
  await audit(db, { actorId: req.auth!.userId, action: `report.${req.body.status}`, targetType: 'report', targetId: r.id });
  res.json(r);
});
