import express, { Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { isTest } from '../../config/env.js';
import { db } from '../../db/client.js';
import { redis } from '../../shared/jobs/redis.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { audit } from '../audit/audit.service.js';
import { check, PLATFORM, requireRelation } from '../authz/authz.service.js';
import { toCsv } from '../admin-content/admin-content.service.js';
import { textOf } from '../content/content.service.js';
import { setSetting } from '../settings/settings.service.js';
import { AppError } from '../../shared/utils/AppError.js';
import { collectBody, dispatchHit, invalidateTrackingConfig, publicTrackingConfig, requestDoNotTrack, requestIsStaff } from './stats.collect.js';
import * as svc from './stats.service.js';

// ------------------------------------------------------------------ Public : configuration et collecte

/**
 * /api/stats : monté AVANT la protection CSRF (envoi par navigator.sendBeacon, sans jeton ni réponse lue).
 * La collecte ne modifie aucune donnée Wisal ; elle est limitée par IP et ne renvoie jamais d'information.
 */
export const statsPublicRouter = Router();

const collectLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: isTest ? 1000 : 240,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: () => ({ code: 'TOO_MANY_REQUESTS', message: textOf('api.limite.requetes') }),
  keyGenerator: (req) => `stats-collect:${ipKeyGenerator(req.ip ?? '')}`,
});

statsPublicRouter.get('/config', async (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json(await publicTrackingConfig());
});

statsPublicRouter.post('/collect', collectLimiter, express.text({ type: ['text/plain', 'application/json'], limit: '8kb' }), async (req, res, next) => {
  try {
    let raw: unknown = req.body;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        throw AppError.badRequest('INVALID_JSON', 'Corps invalide.');
      }
    }
    const parsed = collectBody.safeParse(raw);
    if (!parsed.success) throw AppError.badRequest('VALIDATION_ERROR', 'Données invalides.');
    const b = parsed.data;
    await dispatchHit(
      { kind: b.t, name: b.n, url: b.u, referrer: b.r, screen: b.s, language: b.l, data: b.d, vitals: b.v, example: b.x },
      { ip: req.ip, userAgent: req.get('user-agent'), staff: await requestIsStaff(req), doNotTrack: requestDoNotTrack(req), origin: 'client' },
    );
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------ Admin : écran Statistiques

/** Lecture : `can_view_stats` (super admin, commerciaux, modération). Réglages : `can_manage_settings`. */
export const adminStatsRouter = Router();
adminStatsRouter.use(requireAuth, requireRelation('can_view_stats', () => PLATFORM));

const range = validate({ query: svc.rangeQuery });
const q = (req: express.Request) => req.validatedQuery as svc.RangeQuery;
const noStore = (_req: express.Request, res: express.Response, next: express.NextFunction) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
};
adminStatsRouter.use(noStore);

adminStatsRouter.get('/status', async (_req, res) => {
  res.json(await svc.status());
});
adminStatsRouter.get('/overview', range, async (req, res) => {
  res.json(await svc.overview(q(req)));
});
adminStatsRouter.get('/events', range, async (req, res) => {
  res.json(await svc.events(q(req)));
});
adminStatsRouter.get('/funnels', range, async (req, res) => {
  res.json(await svc.funnels(db, q(req)));
});
adminStatsRouter.get('/content', range, async (req, res) => {
  res.json(await svc.content(q(req)));
});
adminStatsRouter.get('/search', range, async (req, res) => {
  res.json(await svc.search(q(req)));
});
adminStatsRouter.get('/vitals', range, async (req, res) => {
  res.json(await svc.vitals(q(req)));
});
adminStatsRouter.get('/search-console', range, async (req, res) => {
  res.json(await svc.searchConsole(q(req)));
});

const exportQuery = z.strictObject({ section: z.enum(svc.EXPORT_SECTIONS), from: z.string(), to: z.string(), compare: z.enum(['prev', 'yoy', 'none']).optional() });
adminStatsRouter.get('/export', validate({ query: exportQuery }), async (req, res) => {
  const { section, ...rest } = req.validatedQuery as z.infer<typeof exportQuery>;
  const parsed = svc.rangeQuery.safeParse({ ...rest, compare: rest.compare ?? 'none' });
  if (!parsed.success) throw AppError.badRequest('VALIDATION_ERROR', 'Période invalide.');
  const rows = await svc.exportRows(db, section, parsed.data);
  if (!rows) throw AppError.conflict('STATS_NOT_CONNECTED', 'Source de statistiques non connectée.');
  await audit(db, { actorId: req.auth!.userId, action: 'stats.exported', targetType: 'stats_export', targetId: section, ip: req.ip, meta: { section, from: parsed.data.from, to: parsed.data.to } });
  const header = rows[0] ? Object.keys(rows[0]) : ['Aucune donnée'];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="statistiques-${section}-${parsed.data.from}-${parsed.data.to}.csv"`);
  res.send(toCsv(header, rows.map((r) => header.map((h) => r[h]))));
});

/** Vide le cache (Umami et Search Console) : chiffres recalculés au prochain affichage. */
adminStatsRouter.post('/refresh', async (_req, res) => {
  for (const pattern of ['stats:umami:*', 'stats:sc:*']) {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
      cursor = next;
      if (keys.length) await redis.del(...keys);
    } while (cursor !== '0');
  }
  res.status(204).end();
});

adminStatsRouter.put('/settings', validate({ body: z.strictObject({ value: z.unknown() }) }), async (req, res) => {
  if (!(await check(req.auth!.userId, 'can_manage_settings', PLATFORM))) throw AppError.forbidden();
  const value = await setSetting(db, 'stats.tracking', req.body.value, req.auth!.userId);
  invalidateTrackingConfig();
  await audit(db, { actorId: req.auth!.userId, action: 'settings.updated', targetType: 'setting', targetId: 'stats.tracking', meta: { value }, ip: req.ip });
  res.json({ value });
});
