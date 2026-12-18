import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import {
  adminCourseQuery,
  AUDIENCES,
  cancelSessionSchema,
  catalogQuery,
  createCourseSchema,
  createSessionSchema,
  decisionSchema,
  FORMATS,
  LANGUAGES,
  LEVELS,
  registerSchema,
  registrationStatusSchema,
  THEMES,
  updateCourseSchema,
  updateSessionSchema,
  type CatalogQuery,
} from './academy.schema.js';
import * as svc from './academy.service.js';

const idParams = z.object({ id: z.uuid() });

// ------------------------------------------------------------ Public
export const academyRouter = Router();

academyRouter.get('/meta', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ themes: THEMES, formats: FORMATS, audiences: AUDIENCES, levels: LEVELS, languages: LANGUAGES, cities: await svc.upcomingCities(db) });
});

academyRouter.get('/courses', validate({ query: catalogQuery }), async (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await svc.searchCourses(db, req.validatedQuery as CatalogQuery));
});

academyRouter.get('/courses/:slug', optionalAuth, validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{2,200}$/) }) }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await svc.getCourse(db, String(req.params.slug), req.auth?.userId));
});

academyRouter.get('/sitemap', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.json({ items: await svc.sitemapEntries(db) });
});

// ------------------------------------------------------------ Participant
/** Formation payante réglée en ligne : `payment` contient le formulaire signé à poster vers la page du CMI. */
academyRouter.post('/sessions/:id/register', requireAuth, validate({ params: idParams, body: registerSchema }), async (req, res) => {
  const r = await svc.registerToSession(db, req.auth!.userId, String(req.params.id), req.body);
  res.status(201).json({ id: r.registration.id, status: r.registration.status, paymentDueAt: r.registration.paymentDueAt, payment: r.payment });
});

academyRouter.post('/courses/:id/enroll', requireAuth, validate({ params: idParams, body: registerSchema }), async (req, res) => {
  const r = await svc.enrollElearning(db, req.auth!.userId, String(req.params.id), req.body);
  res.status(201).json({ id: r.registration.id, status: r.registration.status, paymentDueAt: r.registration.paymentDueAt, payment: r.payment });
});

/** Nouveau paiement par carte d'une inscription en attente de paiement (refus, onglet fermé, place libérée). */
academyRouter.post('/registrations/:id/pay', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.status(201).json(await svc.payRegistration(db, req.auth!.userId, String(req.params.id)));
});

academyRouter.get('/my-registrations', requireAuth, async (req, res) => {
  res.json({ items: await svc.myRegistrations(db, req.auth!.userId) });
});

academyRouter.post('/registrations/:id/cancel', requireAuth, validate({ params: idParams }), async (req, res) => {
  const r = await svc.setRegistrationStatus(db, req.auth!.userId, String(req.params.id), 'cancelled');
  res.json({ id: r.id, status: r.status });
});

// ------------------------------------------------------------ Organisateur (organisme de formation, ou équipe Wisal pour ses formations)
academyRouter.get('/manage/organizations', requireAuth, async (req, res) => {
  res.json({ items: await svc.myTrainingOrganizations(db, req.auth!.userId) });
});

academyRouter.get('/manage/courses', requireAuth, async (req, res) => {
  res.json({ items: await svc.myCourses(db, req.auth!.userId) });
});

academyRouter.post('/manage/courses', requireAuth, validate({ body: createCourseSchema }), async (req, res) => {
  const c = await svc.createCourse(db, req.auth!.userId, req.body);
  res.status(201).json(c);
});

academyRouter.get('/manage/courses/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.managedCourseDetail(db, req.auth!.userId, String(req.params.id)));
});

academyRouter.patch('/manage/courses/:id', requireAuth, validate({ params: idParams, body: updateCourseSchema }), async (req, res) => {
  res.json(await svc.updateCourse(db, req.auth!.userId, String(req.params.id), req.body));
});

academyRouter.post('/manage/courses/:id/submit', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.submitCourse(db, req.auth!.userId, String(req.params.id)));
});

academyRouter.post('/manage/courses/:id/archive', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.archiveCourse(db, req.auth!.userId, String(req.params.id)));
});

academyRouter.post('/manage/courses/:id/sessions', requireAuth, validate({ params: idParams, body: createSessionSchema }), async (req, res) => {
  res.status(201).json(await svc.createSession(db, req.auth!.userId, String(req.params.id), req.body));
});

academyRouter.patch('/manage/sessions/:id', requireAuth, validate({ params: idParams, body: updateSessionSchema }), async (req, res) => {
  res.json(await svc.updateSession(db, req.auth!.userId, String(req.params.id), req.body));
});

academyRouter.post('/manage/sessions/:id/cancel', requireAuth, validate({ params: idParams, body: cancelSessionSchema }), async (req, res) => {
  res.json(await svc.cancelSession(db, req.auth!.userId, String(req.params.id), req.body.reason));
});

academyRouter.get('/manage/sessions/:id/registrations', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await svc.sessionRegistrations(db, req.auth!.userId, String(req.params.id)));
});

academyRouter.get('/manage/sessions/:id/registrations.csv', requireAuth, validate({ params: idParams }), async (req, res) => {
  const csv = await svc.sessionRegistrationsCsv(db, req.auth!.userId, String(req.params.id));
  res.set('Cache-Control', 'private, no-store');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="inscrits-${String(req.params.id).slice(0, 8)}.csv"`);
  res.send(csv);
});

academyRouter.post('/manage/registrations/:id/status', requireAuth, validate({ params: idParams, body: registrationStatusSchema }), async (req, res) => {
  const r = await svc.setRegistrationStatus(db, req.auth!.userId, String(req.params.id), req.body.status);
  res.json({ id: r.id, status: r.status });
});

// ------------------------------------------------------------ Modération (équipe Wisal)
export const adminAcademyRouter = Router();
adminAcademyRouter.use(requireAuth, requireRelation('can_moderate', () => PLATFORM));

adminAcademyRouter.get('/courses', validate({ query: adminCourseQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof adminCourseQuery>;
  res.json({ items: await svc.listForReview(db, q.status, q.limit, q.offset) });
});

const adminSessionsQuery = z.object({
  status: z.enum(['scheduled', 'cancelled']).optional(),
  when: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
  courseId: z.uuid().optional(),
  q: z.string().trim().min(2).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
/** Toutes les sessions (toutes formations, tous statuts) avec remplissage et paiements : vue d'ensemble de l'équipe. */
adminAcademyRouter.get('/sessions', validate({ query: adminSessionsQuery }), async (req, res) => {
  res.json(await svc.listSessionsForAdmin(db, req.validatedQuery as z.infer<typeof adminSessionsQuery>));
});

adminAcademyRouter.post('/courses/:id/decision', validate({ params: idParams, body: decisionSchema }), async (req, res) => {
  res.json(await svc.decide(db, req.auth!.userId, String(req.params.id), req.body.decision, req.body.reason, req.ip));
});
