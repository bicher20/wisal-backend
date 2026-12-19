import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { logger } from '../../shared/utils/logger.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { GROUPS } from './content.registry.js';
import * as svc from './content.service.js';

/** Rafraîchit le cache des libellés (lu de façon synchrone par les /meta, e-mails et notifications). */
export const contentCacheMiddleware: RequestHandler = (_req, _res, next) => {
  svc
    .refreshContentCache(db)
    .catch((err: unknown) => logger.warn({ err }, 'Libellés : cache non rafraîchi'))
    .finally(() => next());
};

const keyParam = z.string().regex(/^[a-z0-9_.-]{2,80}$/);

// ------------------------------------------------------------ Public : dictionnaire du site
export const contentRouter = Router();

/** Tous les libellés et listes d'une langue (une seule requête, mise en cache par le site ; arabe : repli sur le français). */
contentRouter.get('/dictionary', validate({ query: z.object({ locale: z.enum(svc.CONTENT_LOCALES).default('fr') }) }), async (req, res) => {
  const { locale } = req.validatedQuery as { locale: svc.ContentLocale };
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await svc.publicDictionary(db, locale));
});

// ------------------------------------------------------------ Admin : « Libellés et listes » (rédacteurs)
export const adminContentRouter = Router();
adminContentRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));

adminContentRouter.get('/groups', (_req, res) => {
  res.json({ items: svc.adminGroups() });
});

adminContentRouter.get(
  '/entries',
  validate({ query: z.object({ group: z.enum(Object.keys(GROUPS) as [keyof typeof GROUPS]).optional(), q: z.string().max(100).optional(), modified: z.enum(['0', '1']).optional() }) }),
  async (req, res) => {
    const q = req.validatedQuery as { group?: string; q?: string; modified?: '0' | '1' };
    res.json({ items: await svc.adminList(db, { group: q.group, q: q.q, modified: q.modified === undefined ? undefined : q.modified === '1' }) });
  },
);

adminContentRouter.get('/entries/:key', validate({ params: z.object({ key: keyParam }) }), async (req, res) => {
  res.json(await svc.adminGet(db, String(req.params.key)));
});

/** Le corps est validé selon la déclaration de la clé (texte ou liste, longueur, variables, valeurs fixées). */
adminContentRouter.put('/entries/:key', validate({ params: z.object({ key: keyParam }), body: z.strictObject({ value: z.unknown() }) }), async (req, res) => {
  res.json(await svc.setEntry(db, String(req.params.key), req.body.value, req.auth!.userId));
});

adminContentRouter.delete('/entries/:key', validate({ params: z.object({ key: keyParam }) }), async (req, res) => {
  res.json(await svc.resetEntry(db, String(req.params.key), req.auth!.userId));
});

adminContentRouter.get('/entries/:key/versions', validate({ params: z.object({ key: keyParam }) }), async (req, res) => {
  res.json({ items: await svc.listEntryVersions(db, String(req.params.key)) });
});

adminContentRouter.post('/entries/:key/versions/:version/restore', validate({ params: z.object({ key: keyParam, version: z.coerce.number().int().min(1) }) }), async (req, res) => {
  res.json(await svc.restoreEntryVersion(db, String(req.params.key), Number(req.params.version), req.auth!.userId));
});
