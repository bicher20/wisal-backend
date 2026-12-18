import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { createSessionSchema, cancelSessionSchema, updateSessionSchema } from '../academy/academy.schema.js';
import { cancelSession, createSession, updateSession } from '../academy/academy.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { addPhotos, deletePhoto, getListingOr404, reorderPhotos } from '../listings/listings.service.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import { auditChange } from './admin-content.audit.js';
import * as s from './admin-content.schema.js';
import * as svc from './admin-content.service.js';

/**
 * Contenus des rubriques pour l'équipe Wisal (/api/admin/content) : annonces Immobilier, Cession, Emploi,
 * formations, pages, corbeille, historique. Droit « contenus » (modération ou rédaction) sur chaque route ;
 * suppression définitive réservée au super admin.
 */
export const adminContentRouter = Router();
adminContentRouter.use(requireAuth, requireRelation('can_manage_content', () => PLATFORM));
const purgeRight = requireRelation('can_purge_content', () => PLATFORM);

const idParams = z.object({ id: z.uuid() });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 10, fields: 5 } });

const sendCsv = (res: import('express').Response, name: string, csv: string) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
};

// ----------------------------------------------------------------- Comptes et structures (création au nom de)
adminContentRouter.get('/owners', validate({ query: s.ownersQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof s.ownersQuery>;
  res.json({ items: await svc.searchOwners(db, q.q) });
});
adminContentRouter.get('/organizations', validate({ query: s.organizationsQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof s.organizationsQuery>;
  res.json({ items: await svc.searchOrganizations(db, q.q, q.type, q.limit) });
});

// ----------------------------------------------------------------- Annonces
adminContentRouter.get('/listings', validate({ query: s.listingQuery }), async (req, res) => {
  res.json(await svc.listListings(db, req.validatedQuery as s.ListingQuery));
});
adminContentRouter.get('/listings/export.csv', validate({ query: s.listingQuery }), async (req, res) => {
  const q = req.validatedQuery as s.ListingQuery;
  await auditChange(db, { actorId: req.auth!.userId, action: 'listing.exported', targetType: 'listing_export', targetId: '00000000-0000-0000-0000-000000000000', ip: req.ip, extra: { filters: q } });
  sendCsv(res, `annonces${q.rubric ? `-${q.rubric}` : ''}`, await svc.listingsCsv(db, q));
});
adminContentRouter.get('/listings/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.getListing(db, String(req.params.id)));
});
adminContentRouter.post('/listings', validate({ body: s.createListingBody }), async (req, res) => {
  const l = await svc.createListingForOwner(db, req.body, req.auth!.userId, req.ip);
  res.status(201).json({ id: l.id, slug: l.slug, status: l.status });
});
adminContentRouter.patch('/listings/:id', validate({ params: idParams, body: s.updateListingBody }), async (req, res) => {
  const l = await svc.updateListingByStaff(db, String(req.params.id), req.body.data, req.body.organizationId, req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status });
});
adminContentRouter.post('/listings/:id/status', validate({ params: idParams, body: s.statusBody }), async (req, res) => {
  const l = await svc.setListingStatus(db, String(req.params.id), req.body.action, req.body.reason, req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status });
});
adminContentRouter.post('/listings/:id/photos', validate({ params: idParams }), upload.array('photos', 10), async (req, res) => {
  const l = await getListingOr404(db, String(req.params.id));
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  const photos = await addPhotos(db, l, files.map((f) => f.buffer));
  await auditChange(db, { actorId: req.auth!.userId, action: 'listing.photos_added_by_staff', targetType: 'listing', targetId: l.id, ip: req.ip, extra: { count: photos.length } });
  res.status(201).json({ items: photos.map((p) => ({ id: p.id, position: p.position })) });
});
adminContentRouter.delete('/listings/:id/photos/:photoId', validate({ params: z.object({ id: z.uuid(), photoId: z.uuid() }) }), async (req, res) => {
  const l = await getListingOr404(db, String(req.params.id));
  await deletePhoto(db, l, String(req.params.photoId));
  await auditChange(db, { actorId: req.auth!.userId, action: 'listing.photo_deleted_by_staff', targetType: 'listing', targetId: l.id, ip: req.ip, extra: { photoId: req.params.photoId } });
  res.status(204).end();
});
adminContentRouter.post('/listings/:id/photos/order', validate({ params: idParams, body: z.strictObject({ ids: z.array(z.uuid()).min(1).max(20) }) }), async (req, res) => {
  const l = await getListingOr404(db, String(req.params.id));
  await reorderPhotos(db, l, req.body.ids);
  await auditChange(db, { actorId: req.auth!.userId, action: 'listing.photos_reordered_by_staff', targetType: 'listing', targetId: l.id, ip: req.ip });
  res.status(204).end();
});
/** Suppression : corbeille 30 jours (restaurable). */
adminContentRouter.delete('/listings/:id', validate({ params: idParams, body: s.trashBody }), async (req, res) => {
  const l = await svc.trashListing(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status, inTrash: true });
});
adminContentRouter.post('/listings/:id/restore', validate({ params: idParams }), async (req, res) => {
  const l = await svc.restoreListing(db, String(req.params.id), req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status });
});
adminContentRouter.post('/listings/bulk', validate({ body: s.bulkBody }), async (req, res) => {
  const { ids, action } = req.body as z.infer<typeof s.bulkBody>;
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of ids) {
    try {
      if (action === 'trash') await svc.trashListing(db, id, undefined, req.auth!.userId, req.ip);
      else if (action === 'restore') await svc.restoreListing(db, id, req.auth!.userId, req.ip);
      else await svc.setListingStatus(db, id, action, undefined, req.auth!.userId, req.ip);
      results.push({ id, ok: true });
    } catch (err) {
      results.push({ id, ok: false, error: err instanceof AppError ? err.message : 'Erreur inattendue.' });
    }
  }
  res.json({ done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results });
});

// ----------------------------------------------------------------- Formations
adminContentRouter.get('/courses', validate({ query: s.courseQuery }), async (req, res) => {
  res.json(await svc.listCourses(db, req.validatedQuery as s.CourseQuery));
});
adminContentRouter.get('/courses/export.csv', validate({ query: s.courseQuery }), async (req, res) => {
  const q = req.validatedQuery as s.CourseQuery;
  await auditChange(db, { actorId: req.auth!.userId, action: 'academy.courses_exported', targetType: 'academy_export', targetId: '00000000-0000-0000-0000-000000000000', ip: req.ip, extra: { filters: q } });
  sendCsv(res, 'formations', await svc.coursesCsv(db, q));
});
adminContentRouter.get('/courses/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.getCourseForStaff(db, String(req.params.id)));
});
adminContentRouter.post('/courses', validate({ body: s.staffCreateCourseBody }), async (req, res) => {
  res.status(201).json(await svc.createCourseForOrganization(db, req.body, req.auth!.userId, req.ip));
});
adminContentRouter.patch('/courses/:id', validate({ params: idParams, body: s.staffUpdateCourseBody }), async (req, res) => {
  res.json(await svc.updateCourseByStaff(db, String(req.params.id), req.body, req.auth!.userId, req.ip));
});
adminContentRouter.post('/courses/:id/status', validate({ params: idParams, body: s.statusBody }), async (req, res) => {
  res.json(await svc.setCourseStatus(db, String(req.params.id), req.body.action, req.body.reason, req.auth!.userId, req.ip));
});
adminContentRouter.delete('/courses/:id', validate({ params: idParams, body: s.trashBody }), async (req, res) => {
  const c = await svc.trashCourse(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip);
  res.json({ id: c.id, status: c.status, inTrash: true });
});
adminContentRouter.post('/courses/:id/restore', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.restoreCourse(db, String(req.params.id), req.auth!.userId, req.ip));
});
adminContentRouter.post('/courses/bulk', validate({ body: s.bulkBody }), async (req, res) => {
  const { ids, action } = req.body as z.infer<typeof s.bulkBody>;
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of ids) {
    try {
      if (action === 'trash') await svc.trashCourse(db, id, undefined, req.auth!.userId, req.ip);
      else if (action === 'restore') await svc.restoreCourse(db, id, req.auth!.userId, req.ip);
      else await svc.setCourseStatus(db, id, action, undefined, req.auth!.userId, req.ip);
      results.push({ id, ok: true });
    } catch (err) {
      results.push({ id, ok: false, error: err instanceof AppError ? err.message : 'Erreur inattendue.' });
    }
  }
  res.json({ done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results });
});
// Sessions : mêmes règles que pour l'organisme (dates futures, capacité ≥ places prises, inscrits prévenus en cas d'annulation)
adminContentRouter.post('/courses/:id/sessions', validate({ params: idParams, body: createSessionSchema }), async (req, res) => {
  res.status(201).json(await createSession(db, req.auth!.userId, String(req.params.id), req.body));
});
adminContentRouter.patch('/sessions/:id', validate({ params: idParams, body: updateSessionSchema }), async (req, res) => {
  res.json(await updateSession(db, req.auth!.userId, String(req.params.id), req.body));
});
adminContentRouter.post('/sessions/:id/cancel', validate({ params: idParams, body: cancelSessionSchema }), async (req, res) => {
  res.json(await cancelSession(db, req.auth!.userId, String(req.params.id), req.body.reason));
});

// ----------------------------------------------------------------- Pages CMS (articles, guides, pages ville…)
adminContentRouter.delete('/pages/:id', validate({ params: idParams, body: s.trashBody }), async (req, res) => {
  res.json({ ...(await svc.trashPage(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip)), inTrash: true });
});
adminContentRouter.post('/pages/:id/restore', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.restorePage(db, String(req.params.id), req.auth!.userId, req.ip));
});

// ----------------------------------------------------------------- Corbeille et historique
adminContentRouter.get('/trash', validate({ query: s.trashQuery }), async (req, res) => {
  res.json(await svc.listTrash(db, req.validatedQuery as z.infer<typeof s.trashQuery>));
});
adminContentRouter.post('/trash/:id/restore', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.restoreFromTrash(db, String(req.params.id), req.auth!.userId, req.ip));
});
/** Suppression définitive (irréversible) : super admin uniquement. */
adminContentRouter.delete('/trash/:id', purgeRight, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.purgeFromTrash(db, String(req.params.id), req.auth!.userId, req.ip));
});
adminContentRouter.get('/history', validate({ query: s.historyQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof s.historyQuery>;
  res.json(await svc.history(db, q.targetType, q.targetId));
});
