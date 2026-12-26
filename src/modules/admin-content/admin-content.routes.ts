import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { createSessionSchema, cancelSessionSchema, updateSessionSchema } from '../academy/academy.schema.js';
import { cancelSession, createSession, updateSession } from '../academy/academy.service.js';
import { check, PLATFORM, requireRelation } from '../authz/authz.service.js';
import { addPhotos, deletePhoto, getListingOr404, reorderPhotos } from '../listings/listings.service.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import { auditChange } from './admin-content.audit.js';
import * as s from './admin-content.schema.js';
import * as svc from './admin-content.service.js';
import * as pros from './admin-content.pros.js';

/**
 * Contenus des rubriques pour l'équipe Wisal (/api/admin/content) : annonces Immobilier, Cession, Emploi,
 * formations, pages, corbeille, historique. Suppression définitive réservée au super admin.
 *
 * Deux droits (constat tech-01 du 19/12/2026, audit sécurité 18/12 n° 7) :
 * - `can_manage_wisal_content` (rédaction ou modération) : contenus publiés PAR WISAL (pages CMS, formations sans
 *   organisme et leurs sessions, corbeille de ces contenus et du catalogue) ;
 * - `can_manage_content` (modération) : contenus des MEMBRES (annonces, cessions, emploi, fiches pros, formations des
 *   organismes, recherche de comptes et de structures, exports). Le rédacteur n'y a jamais accès.
 */
export const adminContentRouter = Router();
adminContentRouter.use(requireAuth, requireRelation('can_manage_wisal_content', () => PLATFORM));
const purgeRight = requireRelation('can_purge_content', () => PLATFORM);
/** Contenus et données des membres : modération seulement. */
const memberRight = requireRelation('can_manage_content', () => PLATFORM);
const managesMembers = (req: import('express').Request) => check(req.auth!.userId, 'can_manage_content', PLATFORM);
/** Formation d'un organisme (contenu d'un membre) : refusée au rédacteur. */
const guardCourse = async (req: import('express').Request, courseId: string) => {
  if (await managesMembers(req)) return;
  if (!(await svc.isWisalCourse(db, courseId))) throw AppError.forbidden('Formation d’un organisme : réservée à la modération.');
};
/** Types de la corbeille visibles par la rédaction (contenus de Wisal et catalogue). */
const WISAL_TRASH_TYPES = ['cms_page', 'academy_course', 'product', 'supply_product', 'campus_event'];

const idParams = z.object({ id: z.uuid() });
const upload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_IMAGE_BYTES, files: 10, fields: 5 } });

const sendCsv = (res: import('express').Response, name: string, csv: string) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
};

// ----------------------------------------------------------------- Comptes et structures (création au nom de)
adminContentRouter.get('/owners', memberRight, validate({ query: s.ownersQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof s.ownersQuery>;
  res.json({ items: await svc.searchOwners(db, q.q) });
});
adminContentRouter.get('/organizations', memberRight, validate({ query: s.organizationsQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof s.organizationsQuery>;
  res.json({ items: await svc.searchOrganizations(db, q.q, q.type, q.limit) });
});

// ----------------------------------------------------------------- Annonces
adminContentRouter.get('/listings', memberRight, validate({ query: s.listingQuery }), async (req, res) => {
  res.json(await svc.listListings(db, req.validatedQuery as s.ListingQuery));
});
adminContentRouter.get('/listings/export.csv', memberRight, validate({ query: s.listingQuery }), async (req, res) => {
  const q = req.validatedQuery as s.ListingQuery;
  await auditChange(db, { actorId: req.auth!.userId, action: 'listing.exported', targetType: 'listing_export', targetId: '00000000-0000-0000-0000-000000000000', ip: req.ip, extra: { filters: q } });
  sendCsv(res, `annonces${q.rubric ? `-${q.rubric}` : ''}`, await svc.listingsCsv(db, q));
});
adminContentRouter.get('/listings/:id', memberRight, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.getListing(db, String(req.params.id)));
});
adminContentRouter.post('/listings', memberRight, validate({ body: s.createListingBody }), async (req, res) => {
  const l = await svc.createListingForOwner(db, req.body, req.auth!.userId, req.ip);
  res.status(201).json({ id: l.id, slug: l.slug, status: l.status });
});
adminContentRouter.patch('/listings/:id', memberRight, validate({ params: idParams, body: s.updateListingBody }), async (req, res) => {
  const l = await svc.updateListingByStaff(db, String(req.params.id), req.body.data, req.body.organizationId, req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status });
});
adminContentRouter.post('/listings/:id/status', memberRight, validate({ params: idParams, body: s.statusBody }), async (req, res) => {
  const l = await svc.setListingStatus(db, String(req.params.id), req.body.action, req.body.reason, req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status });
});
adminContentRouter.post('/listings/:id/attribution', memberRight, validate({ params: idParams, body: s.attributionBody }), async (req, res) => {
  const l = await svc.decideAttribution(db, String(req.params.id), req.body.to, req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status, ownerId: l.ownerId, organizationId: l.organizationId });
});
adminContentRouter.post('/listings/:id/photos', memberRight, validate({ params: idParams }), upload.array('photos', 10), async (req, res) => {
  const l = await getListingOr404(db, String(req.params.id), req.auth!.userId);
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  const photos = await addPhotos(db, l, files.map((f) => f.buffer));
  await auditChange(db, { actorId: req.auth!.userId, action: 'listing.photos_added_by_staff', targetType: 'listing', targetId: l.id, ip: req.ip, extra: { count: photos.length } });
  res.status(201).json({ items: photos.map((p) => ({ id: p.id, position: p.position })) });
});
adminContentRouter.delete('/listings/:id/photos/:photoId', memberRight, validate({ params: z.object({ id: z.uuid(), photoId: z.uuid() }) }), async (req, res) => {
  const l = await getListingOr404(db, String(req.params.id), req.auth!.userId);
  await deletePhoto(db, l, String(req.params.photoId));
  await auditChange(db, { actorId: req.auth!.userId, action: 'listing.photo_deleted_by_staff', targetType: 'listing', targetId: l.id, ip: req.ip, extra: { photoId: req.params.photoId } });
  res.status(204).end();
});
adminContentRouter.post('/listings/:id/photos/order', memberRight, validate({ params: idParams, body: z.strictObject({ ids: z.array(z.uuid()).min(1).max(20) }) }), async (req, res) => {
  const l = await getListingOr404(db, String(req.params.id), req.auth!.userId);
  await reorderPhotos(db, l, req.body.ids);
  await auditChange(db, { actorId: req.auth!.userId, action: 'listing.photos_reordered_by_staff', targetType: 'listing', targetId: l.id, ip: req.ip });
  res.status(204).end();
});
/** Suppression : corbeille 30 jours (restaurable). */
adminContentRouter.delete('/listings/:id', memberRight, validate({ params: idParams, body: s.trashBody }), async (req, res) => {
  const l = await svc.trashListing(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status, inTrash: true });
});
adminContentRouter.post('/listings/:id/restore', memberRight, validate({ params: idParams }), async (req, res) => {
  const l = await svc.restoreListing(db, String(req.params.id), req.auth!.userId, req.ip);
  res.json({ id: l.id, status: l.status });
});
adminContentRouter.post('/listings/bulk', memberRight, validate({ body: s.bulkBody }), async (req, res) => {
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
  res.json(await svc.listCourses(db, { ...(req.validatedQuery as s.CourseQuery), wisalOnly: !(await managesMembers(req)) }));
});
adminContentRouter.get('/courses/export.csv', validate({ query: s.courseQuery }), async (req, res) => {
  const q = req.validatedQuery as s.CourseQuery;
  await auditChange(db, { actorId: req.auth!.userId, action: 'academy.courses_exported', targetType: 'academy_export', targetId: '00000000-0000-0000-0000-000000000000', ip: req.ip, extra: { filters: q } });
  sendCsv(res, 'formations', await svc.coursesCsv(db, { ...q, wisalOnly: !(await managesMembers(req)) }));
});
adminContentRouter.get('/courses/:id', validate({ params: idParams }), async (req, res) => {
  await guardCourse(req, String(req.params.id));
  res.json(await svc.getCourseForStaff(db, String(req.params.id)));
});
adminContentRouter.post('/courses', validate({ body: s.staffCreateCourseBody }), async (req, res) => {
  if (req.body.organizationId && !(await managesMembers(req))) throw AppError.forbidden('Formation d’un organisme : réservée à la modération.');
  res.status(201).json(await svc.createCourseForOrganization(db, req.body, req.auth!.userId, req.ip));
});
adminContentRouter.patch('/courses/:id', validate({ params: idParams, body: s.staffUpdateCourseBody }), async (req, res) => {
  await guardCourse(req, String(req.params.id));
  if (req.body.organizationId && !(await managesMembers(req))) throw AppError.forbidden('Formation d’un organisme : réservée à la modération.');
  res.json(await svc.updateCourseByStaff(db, String(req.params.id), req.body, req.auth!.userId, req.ip));
});
adminContentRouter.post('/courses/:id/status', validate({ params: idParams, body: s.statusBody }), async (req, res) => {
  await guardCourse(req, String(req.params.id));
  res.json(await svc.setCourseStatus(db, String(req.params.id), req.body.action, req.body.reason, req.auth!.userId, req.ip));
});
adminContentRouter.delete('/courses/:id', validate({ params: idParams, body: s.trashBody }), async (req, res) => {
  await guardCourse(req, String(req.params.id));
  const c = await svc.trashCourse(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip);
  res.json({ id: c.id, status: c.status, inTrash: true });
});
adminContentRouter.post('/courses/:id/restore', validate({ params: idParams }), async (req, res) => {
  await guardCourse(req, String(req.params.id));
  res.json(await svc.restoreCourse(db, String(req.params.id), req.auth!.userId, req.ip));
});
adminContentRouter.post('/courses/bulk', validate({ body: s.bulkBody }), async (req, res) => {
  const { ids, action } = req.body as z.infer<typeof s.bulkBody>;
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of ids) {
    try {
      await guardCourse(req, id);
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
  await guardCourse(req, String(req.params.id));
  res.status(201).json(await createSession(db, req.auth!.userId, String(req.params.id), req.body));
});
adminContentRouter.patch('/sessions/:id', validate({ params: idParams, body: updateSessionSchema }), async (req, res) => {
  if (!(await managesMembers(req))) await guardCourse(req, await svc.courseIdOfSession(db, String(req.params.id)));
  res.json(await updateSession(db, req.auth!.userId, String(req.params.id), req.body));
});
adminContentRouter.post('/sessions/:id/cancel', validate({ params: idParams, body: cancelSessionSchema }), async (req, res) => {
  if (!(await managesMembers(req))) await guardCourse(req, await svc.courseIdOfSession(db, String(req.params.id)));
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
  const q = req.validatedQuery as z.infer<typeof s.trashQuery>;
  res.json(await svc.listTrash(db, { ...q, ...((await managesMembers(req)) ? {} : { wisalOnly: WISAL_TRASH_TYPES }) }));
});
/** Durée de la corbeille (réglage `trash.retentionDays`) : textes de l'admin (« restaurable N jours »). */
adminContentRouter.get('/trash/retention', async (_req, res) => {
  res.json({ days: await svc.trashDays(db) });
});
adminContentRouter.post('/trash/:id/restore', validate({ params: idParams }), async (req, res) => {
  if (!(await managesMembers(req)) && !(await svc.isWisalTrashItem(db, String(req.params.id), WISAL_TRASH_TYPES))) throw AppError.forbidden('Contenu d’un membre : réservé à la modération.');
  res.json(await svc.restoreFromTrash(db, String(req.params.id), req.auth!.userId, req.ip));
});
/** Suppression définitive (irréversible) : super admin uniquement. */
adminContentRouter.delete('/trash/:id', purgeRight, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.purgeFromTrash(db, String(req.params.id), req.auth!.userId, req.ip));
});
adminContentRouter.get('/history', validate({ query: s.historyQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof s.historyQuery>;
  if (!(await managesMembers(req))) {
    const wisal =
      ['cms_page', 'product', 'supply_product', 'campus_event'].includes(q.targetType) ||
      (q.targetType === 'academy_course' && (await svc.isWisalCourse(db, q.targetId))) ||
      (q.targetType === 'academy_session' && (await svc.isWisalCourse(db, await svc.courseIdOfSession(db, q.targetId))));
    if (!wisal) throw AppError.forbidden('Contenu d’un membre : réservé à la modération.');
  }
  res.json(await svc.history(db, q.targetType, q.targetId));
});

// ----------------------------------------------------------------- Aménagement / Travaux : fiches professionnelles (ADMIN-CRUD-2)
const runBulk = async (ids: string[], fn: (id: string) => Promise<unknown>) => {
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of ids) {
    try {
      await fn(id);
      results.push({ id, ok: true });
    } catch (err) {
      results.push({ id, ok: false, error: err instanceof AppError ? err.message : 'Erreur inattendue.' });
    }
  }
  return { done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
};
adminContentRouter.get('/pros', memberRight, validate({ query: pros.proQuery }), async (req, res) => {
  res.json(await pros.listPros(db, req.validatedQuery as pros.ProQuery));
});
adminContentRouter.get('/pros/export.csv', memberRight, validate({ query: pros.proQuery }), async (req, res) => {
  const q = req.validatedQuery as pros.ProQuery;
  await auditChange(db, { actorId: req.auth!.userId, action: 'pro_profile.exported', targetType: 'pro_export', targetId: '00000000-0000-0000-0000-000000000000', ip: req.ip, extra: { filters: q } });
  const { items } = await pros.listPros(db, { ...q, limit: 5000, offset: 0 });
  sendCsv(
    res,
    'fiches-pros',
    svc.toCsv(
      ['Identifiant', 'Structure', 'Rubriques', 'Statut', 'Corbeille', 'Vérifiée', 'Accroche', 'Villes', 'Services', 'Prix min (MAD)', 'Prix max (MAD)', 'Unité', 'Photos', 'Demandes transmises', 'Publiée le', 'Modifiée le', 'Adresse sur le site'],
      items.map((p) => [p.id, p.organizationName, p.rubrics.join(' + '), p.status, p.trashId ? 'oui' : 'non', p.verified ? 'oui' : 'non', p.headline, p.cities.join(', '), p.services.join(', '), p.priceMinMad, p.priceMaxMad, p.priceUnit, p.photos, p.forwards, p.publishedAt, p.updatedAt, `/${p.rubrics[0]}/pro/${p.slug}`]),
    ),
  );
});
adminContentRouter.get('/pros/:id', memberRight, validate({ params: idParams }), async (req, res) => {
  res.json(await pros.getPro(db, String(req.params.id)));
});
adminContentRouter.post('/pros', memberRight, validate({ body: pros.createProBody }), async (req, res) => {
  const p = await pros.createProByStaff(db, req.body, req.auth!.userId, req.ip);
  res.status(201).json({ id: p.id, slug: p.slug, status: p.status, organizationId: p.organizationId });
});
adminContentRouter.patch('/pros/:id', memberRight, validate({ params: idParams, body: pros.updateProBody }), async (req, res) => {
  const p = await pros.updateProByStaff(db, String(req.params.id), req.body.data, req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status });
});
adminContentRouter.post('/pros/:id/status', memberRight, validate({ params: idParams, body: pros.proStatusBody }), async (req, res) => {
  const p = await pros.setProStatus(db, String(req.params.id), req.body.action, req.body.reason, req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status });
});
adminContentRouter.post('/pros/:id/photos', memberRight, validate({ params: idParams }), upload.array('photos', 10), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  const captions = ([] as string[]).concat((req.body?.captions as string | string[] | undefined) ?? []);
  const items = await pros.addProPhotosByStaff(db, String(req.params.id), files.map((f, i) => ({ buffer: f.buffer, caption: captions[i]?.trim().slice(0, 160) || undefined })), req.auth!.userId, req.ip);
  res.status(201).json({ items });
});
adminContentRouter.delete('/pros/:id/photos/:photoId', memberRight, validate({ params: z.object({ id: z.uuid(), photoId: z.uuid() }) }), async (req, res) => {
  await pros.deleteProPhotoByStaff(db, String(req.params.id), String(req.params.photoId), req.auth!.userId, req.ip);
  res.status(204).end();
});
adminContentRouter.post('/pros/:id/photos/order', memberRight, validate({ params: idParams, body: z.strictObject({ ids: z.array(z.uuid()).min(1).max(20) }) }), async (req, res) => {
  await pros.reorderProPhotos(db, String(req.params.id), req.body.ids, req.auth!.userId, req.ip);
  res.status(204).end();
});
adminContentRouter.delete('/pros/:id', memberRight, validate({ params: idParams, body: s.trashBody }), async (req, res) => {
  const p = await pros.trashPro(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status, inTrash: true });
});
adminContentRouter.post('/pros/:id/restore', memberRight, validate({ params: idParams }), async (req, res) => {
  const p = await pros.restorePro(db, String(req.params.id), req.auth!.userId, req.ip);
  res.json({ id: p.id, status: p.status });
});
adminContentRouter.post('/pros/bulk', memberRight, validate({ body: pros.proBulkBody }), async (req, res) => {
  const { ids, action } = req.body as z.infer<typeof pros.proBulkBody>;
  const actor = req.auth!.userId;
  res.json(
    await runBulk(ids, (id) =>
      action === 'trash' ? pros.trashPro(db, id, undefined, actor, req.ip) : action === 'restore' ? pros.restorePro(db, id, actor, req.ip) : pros.setProStatus(db, id, action, undefined, actor, req.ip),
    ),
  );
});
