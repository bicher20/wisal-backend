import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { audit } from '../audit/audit.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { retenirMedias } from '../mediatheque/mediatheque.service.js';
import { getSetting, setSetting } from '../settings/settings.service.js';
import { CATEGORY_RUBRICS, categoryPages, categoryRedirects, type CategoryRubric } from './seo.categories.js';
import * as svc from './seo.service.js';
import { requestSiteRevalidation } from '../../shared/revalidate.js';

// ------------------------------------------------------------ Public (consommé par le site : sitemap.xml, pages villes, métadonnées)
export const seoRouter = Router();

/** Les robots et le site relisent souvent ces données : 5 minutes de cache partagé suffisent. */
const cache = (res: import('express').Response) => res.set('Cache-Control', 'public, max-age=300');

seoRouter.get('/sitemap', async (_req, res) => {
  cache(res);
  res.json({ sections: await svc.sitemapIndex(db) });
});

seoRouter.get('/sitemap/:section', validate({ params: z.object({ section: z.enum(svc.SITEMAP_SECTIONS) }) }), async (req, res) => {
  cache(res);
  res.json({ items: await svc.sitemapSection(db, req.params.section as svc.SitemapSection) });
});

seoRouter.get('/cities', validate({ query: z.object({ rubric: z.enum(svc.CITY_RUBRICS).optional() }) }), async (req, res) => {
  cache(res);
  res.json({ items: await svc.cities(db, req.query.rubric as svc.CityRubric | undefined), minListings: svc.CITY_MIN_LISTINGS });
});

// Pages catégories (#51) : décompte, indexabilité, textes SEO des termes de la taxonomie
seoRouter.get('/categories', validate({ query: z.object({ rubric: z.enum(CATEGORY_RUBRICS).optional() }) }), async (req, res) => {
  cache(res);
  const rubric = req.query.rubric as CategoryRubric | undefined;
  // `redirects` : catégories fusionnées → 301 vers la catégorie cible (tech-05)
  res.json({ ...(await categoryPages(db, rubric)), redirects: await categoryRedirects(db, rubric) });
});

// Compteurs de la grille des rubriques de l'accueil (nombre de contenus visibles par rubrique)
seoRouter.get('/counts', async (_req, res) => {
  cache(res);
  res.json({ counts: await svc.rubricCounts(db) });
});

seoRouter.get('/rubrics', async (_req, res) => {
  cache(res);
  res.json(await svc.rubricSeo(db));
});

// ------------------------------------------------------------ Admin (rédaction)
export const adminSeoRouter = Router();
adminSeoRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));

adminSeoRouter.get('/missing', async (_req, res) => {
  res.json(await svc.missingDescriptions(db));
});

adminSeoRouter.get('/rubrics', async (_req, res) => {
  res.json(await svc.rubricSeo(db));
});

adminSeoRouter.put('/rubrics', validate({ body: z.strictObject({ value: z.unknown() }) }), async (req, res) => {
  const value = await db.transaction(async (tx) => {
    // Image de partage choisie : retenue jusqu'à la validation, comme pour une page
    await retenirMedias(tx, req.body.value, await getSetting(tx, 'seo.rubrics'));
    return setSetting(tx, 'seo.rubrics', req.body.value, req.auth!.userId);
  });
  await audit(db, { actorId: req.auth!.userId, action: 'seo.rubrics_updated', targetType: 'setting', targetId: 'seo.rubrics', ip: req.ip });
  // Site à jour tout de suite (admin-12) : sinon le nouveau titre n'apparaissait qu'à l'expiration du cache (~1 min)
  await requestSiteRevalidation(['seo-rubrics']);
  res.json(value);
});
