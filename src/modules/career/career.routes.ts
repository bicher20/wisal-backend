import { Router } from 'express';
import multer from 'multer';
import { isExistenceProbe } from '../../shared/middlewares/probe.js';
import { and, asc, desc, eq, gte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { campusEvents, listings } from '../../db/schema.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { authLimiter } from '../../shared/middlewares/rateLimit.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { uniqueSlug } from '../../shared/utils/slug.js';
import { audit } from '../audit/audit.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { MAX_DOCUMENT_BYTES, signedLink } from '../documents/documents.service.js';
import { createLead } from '../leads/leads.service.js';
import * as listingsSvc from '../listings/listings.service.js';
import { deleteListing, republishListing } from '../listings/listings.delete.js';
import * as trashSvc from '../admin-content/admin-content.catalog.js';
import { getSetting } from '../settings/settings.service.js';
import {
  APPLICATION_STATUSES,
  applicationStatusSchema,
  applySchema,
  assistSchema,
  BENEFITS,
  CAMPUS_EVENT_KINDS,
  campusEventPatch,
  campusEventSchema,
  CONTRACT_TYPES,
  createJobSchema,
  EXPERIENCE_LEVELS,
  LANGUAGES,
  profileSchema,
  PROFESSIONS,
  recruiterGrantSchema,
  SALARY_PERIODS,
  SCHEDULES,
  searchCandidatesQuery,
  searchJobsQuery,
  SPECIALTIES,
  updateJobSchema,
} from './career.schema.js';
import * as svc from './career.service.js';
import { jobsForCandidate, matchingCandidates } from './career.matching.js';
import { listLabels, refreshContentCache } from '../content/content.service.js';
import * as careerAdmin from './career.admin.js';
import * as tagsSvc from '../tags/tags.service.js';
import { termLabels } from '../taxonomy/taxonomy.cache.js';

export const careerRouter = Router();
const idParams = z.object({ id: z.uuid() });
const cvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 5 } });

/** Multipart facultatif : JSON ou formulaire avec un fichier `cv`. */
const optionalCv: ReturnType<typeof cvUpload.single> = (req, res, next) => (req.is('multipart/form-data') ? cvUpload.single('cv')(req, res, next) : next());

async function loadEditableJob(id: string, userId: string) {
  const l = await listingsSvc.getListingOr404(db, id);
  if (l.rubric !== 'career') throw AppError.notFound('Offre introuvable.');
  await listingsSvc.assertCanEdit(l, userId);
  return l;
}

// ------------------------------------------------------------ Public
careerRouter.get('/meta', async (_req, res) => {
  // Libellés modifiables dans l'admin (Contenus > Libellés et listes)
  await refreshContentCache(db);
  res.json({
    contractTypes: termLabels('career.contract', CONTRACT_TYPES),
    professions: termLabels('career.profession', PROFESSIONS),
    experienceLevels: listLabels('option.experience', EXPERIENCE_LEVELS),
    schedules: listLabels('option.horaires', SCHEDULES),
    salaryPeriods: listLabels('option.periode_salaire', SALARY_PERIODS),
    specialties: listLabels('option.specialites', SPECIALTIES),
    languages: listLabels('option.langues', LANGUAGES),
    benefits: listLabels('option.avantages', BENEFITS),
    applicationStatuses: listLabels('statut.candidature', APPLICATION_STATUSES),
    campusEventKinds: termLabels('campus.event_kind', CAMPUS_EVENT_KINDS),
    cvUnlockCost: (await getSetting(db, 'credits.costs')).cvUnlock,
  });
});

careerRouter.get('/jobs', validate({ query: searchJobsQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof searchJobsQuery>;
  res.set('Cache-Control', 'public, max-age=60');
  res.json(
    await listingsSvc.searchListings(db, 'career', {
      city: q.city,
      transaction: q.transaction,
      category: q.category,
      q: q.q,
      detailsEquals: { experienceLevel: q.experienceLevel, schedule: q.schedule },
      tags: q.tag,
      sort: q.sort === 'salary_desc' ? 'price_desc' : 'recent',
      page: q.page,
      perPage: q.perPage,
    }).then(withJobTags),
  );
});

/** Ajoute les tags (puces cliquables) aux cartes d'offres. */
async function withJobTags<T extends { items: { id: string }[]; featured?: { id: string }[] }>(r: T): Promise<T> {
  const ids = [...r.items.map((i) => i.id), ...(r.featured ?? []).map((i) => i.id)];
  const map = await tagsSvc.tagsOf(db, 'listing', ids);
  return { ...r, items: r.items.map((i) => ({ ...i, tags: map.get(i.id) ?? [] })), ...(r.featured ? { featured: r.featured.map((i) => ({ ...i, tags: map.get(i.id) ?? [] })) } : {}) };
}

const specialtyKeys = (list: string[] | undefined) => list?.map((k) => `career.specialty:${k}`);

/** Offres pour vous : offres publiées classées par tags communs avec le profil candidat (spécialités, compétences). */
careerRouter.get('/jobs/for-me', requireAuth, validate({ query: z.object({ limit: z.coerce.number().int().min(1).max(12).default(6) }) }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json({ items: await tagsSvc.suggestFor(db, 'candidate', req.auth!.userId, 'listing', (req.validatedQuery as { limit: number }).limit) });
});

careerRouter.get('/jobs/:slug', optionalAuth, validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{3,120}$/) }) }), async (req, res) => {
  const job = await listingsSvc.getListingBySlug(db, 'career', String(req.params.slug), req.auth?.userId, { countView: !isExistenceProbe(req) });
  // Date de fin de l'offre : JobPosting.validThrough (Google retire l'offre des résultats à cette date)
  const [row] = await db.select({ expiresAt: listings.expiresAt }).from(listings).where(eq(listings.id, job.id));
  res.json({ ...job, expiresAt: row?.expiresAt ?? null, tags: await tagsSvc.tagsOfOne(db, 'listing', job.id) });
});

// ------------------------------------------------------------ Candidat
careerRouter.get('/profile', requireAuth, async (req, res) => {
  const p = await svc.getProfile(db, req.auth!.userId);
  res.json({ profile: p, cv: p ? await svc.cvMeta(db, p.cvDocumentId) : null, tags: p ? await tagsSvc.tagsOfOne(db, 'candidate', p.userId) : [] });
});

careerRouter.put('/profile', requireAuth, validate({ body: profileSchema }), async (req, res) => {
  const { tags: tagSlugs, ...input } = req.body as z.infer<typeof profileSchema>;
  // Tags choisis dans la liste ; sinon (ancien formulaire) compétences libres rapprochées du vocabulaire existant
  const chosen = tagSlugs ? await tagsSvc.resolveUserTags(db, 'candidate', tagSlugs) : await tagsSvc.matchExisting(db, 'candidate', input.skills);
  if (tagSlugs) input.skills = chosen.filter((t) => t.facet === 'skill').map((t) => t.labelFr);
  const p = await svc.upsertProfile(db, req.auth!.userId, input);
  await tagsSvc.setContentTags(db, 'candidate', p.userId, { manual: chosen, derivedKeys: specialtyKeys(input.specialties) });
  res.json({ profile: p, cv: await svc.cvMeta(db, p.cvDocumentId), tags: await tagsSvc.tagsOfOne(db, 'candidate', p.userId) });
});

careerRouter.post('/profile/cv', requireAuth, cvUpload.single('cv'), async (req, res) => {
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  res.status(201).json(await svc.setProfileCv(db, req.auth!.userId, req.file));
});

careerRouter.delete('/profile/cv', requireAuth, async (req, res) => {
  await svc.removeProfileCv(db, req.auth!.userId);
  res.status(204).end();
});

careerRouter.get('/profile/cv/link', requireAuth, async (req, res) => {
  const p = await svc.getProfile(db, req.auth!.userId);
  if (!p?.cvDocumentId) throw AppError.notFound('Aucun CV sur votre profil.');
  res.json(signedLink(p.cvDocumentId, req.auth!.userId));
});

careerRouter.get('/profile/unlocks', requireAuth, async (req, res) => {
  res.json({ items: await svc.myUnlocks(db, req.auth!.userId) });
});

careerRouter.post('/jobs/:id/apply', requireAuth, authLimiter, validate({ params: idParams }), optionalCv, async (req, res) => {
  const body = applySchema.parse({ coverLetter: typeof req.body?.coverLetter === 'string' && req.body.coverLetter.trim() ? req.body.coverLetter : undefined });
  res.status(201).json(await svc.apply(db, req.auth!.userId, String(req.params.id), { coverLetter: body.coverLetter, file: req.file }));
});

careerRouter.get('/jobs/:id/my-application', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json({ application: await svc.myApplicationFor(db, req.auth!.userId, String(req.params.id)) });
});

careerRouter.get('/applications', requireAuth, async (req, res) => {
  res.json({ items: await svc.myApplications(db, req.auth!.userId) });
});

careerRouter.post('/applications/:id/withdraw', requireAuth, validate({ params: idParams }), async (req, res) => {
  await svc.withdraw(db, req.auth!.userId, String(req.params.id));
  res.status(204).end();
});

// ------------------------------------------------------------ Recruteur : offres
careerRouter.get('/my-jobs', requireAuth, async (req, res) => {
  res.json({ items: await svc.manageableJobs(db, req.auth!.userId) });
});

careerRouter.post('/my-jobs', requireAuth, validate({ body: createJobSchema }), async (req, res) => {
  await svc.assertRecruiter(db, req.auth!.userId);
  const { tags: tagSlugs, ...data } = req.body as z.infer<typeof createJobSchema>;
  const chosen = await tagsSvc.resolveUserTags(db, 'listing', tagSlugs ?? []);
  const l = await listingsSvc.createListing(db, 'career', req.auth!.userId, data);
  await tagsSvc.setContentTags(db, 'listing', l.id, { manual: chosen, derivedKeys: specialtyKeys(data.details.specialties) ?? [] });
  res.status(201).json({ id: l.id, slug: l.slug, status: l.status });
});

careerRouter.get('/my-jobs/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditableJob(String(req.params.id), req.auth!.userId);
  res.json({ ...(await listingsSvc.getListingBySlug(db, 'career', l.slug, req.auth!.userId)), tags: await tagsSvc.tagsOfOne(db, 'listing', l.id) });
});

careerRouter.patch('/my-jobs/:id', requireAuth, validate({ params: idParams, body: updateJobSchema }), async (req, res) => {
  const l = await loadEditableJob(String(req.params.id), req.auth!.userId);
  const { tags: tagSlugs, ...patch } = req.body as z.infer<typeof updateJobSchema>;
  const chosen = tagSlugs ? await tagsSvc.resolveUserTags(db, 'listing', tagSlugs) : undefined;
  const u = await listingsSvc.updateListing(db, l, patch, req.auth!.userId);
  await tagsSvc.setContentTags(db, 'listing', l.id, { manual: chosen, derivedKeys: specialtyKeys(patch.details?.specialties) });
  res.json({ id: u.id, status: u.status });
});

careerRouter.post('/my-jobs/:id/submit', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditableJob(String(req.params.id), req.auth!.userId);
  const u = await listingsSvc.submitListing(db, l, req.auth!.userId, { requirePhoto: false });
  res.json({ id: u.id, status: u.status });
});

careerRouter.post('/my-jobs/:id/renew', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditableJob(String(req.params.id), req.auth!.userId);
  res.json(await listingsSvc.renewListing(db, l, req.auth!.userId));
});

careerRouter.post('/my-jobs/:id/archive', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditableJob(String(req.params.id), req.auth!.userId);
  const u = await listingsSvc.archiveListing(db, l, req.auth!.userId);
  res.json({ id: u.id, status: u.status });
});

careerRouter.post('/my-jobs/:id/republish', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await loadEditableJob(String(req.params.id), req.auth!.userId);
  const u = await listingsSvc.submitListing(db, await republishListing(db, l, req.auth!.userId), req.auth!.userId, { requirePhoto: false });
  res.json({ id: u.id, status: u.status });
});

/** Suppression définitive d'une offre sans candidature (propriétaire uniquement) ; sinon 409 : la retirer. */
careerRouter.delete('/my-jobs/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await listingsSvc.getListingOr404(db, String(req.params.id));
  if (l.rubric !== 'career') throw AppError.notFound('Offre introuvable.');
  await deleteListing(db, l.id, req.auth!.userId, req.ip);
  res.status(204).end();
});

// ------------------------------------------------------------ Recruteur : candidatures
careerRouter.get(
  '/my-jobs/:id/applications',
  requireAuth,
  validate({ params: idParams, query: z.object({ status: z.enum(Object.keys(APPLICATION_STATUSES) as [keyof typeof APPLICATION_STATUSES]).optional() }) }),
  async (req, res) => {
    const l = await listingsSvc.getListingOr404(db, String(req.params.id));
    const q = req.validatedQuery as { status?: keyof typeof APPLICATION_STATUSES };
    res.json(await svc.jobApplicationsFor(db, l, req.auth!.userId, q.status));
  },
);

// #52 : profils de la CVthèque correspondant à l'offre (tags communs, ville, expérience, métier), version anonyme
careerRouter.get('/my-jobs/:id/matches', requireAuth, validate({ params: idParams }), async (req, res) => {
  const l = await listingsSvc.getListingOr404(db, String(req.params.id));
  res.json(await matchingCandidates(db, l, req.auth!.userId));
});

// #52 : « Offres pour vous » du candidat, d'après son profil
careerRouter.get('/recommended-jobs', requireAuth, async (req, res) => {
  res.json(await jobsForCandidate(db, req.auth!.userId));
});

careerRouter.get('/received/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.applicationForRecruiter(db, String(req.params.id), req.auth!.userId));
});

careerRouter.post('/received/:id/status', requireAuth, validate({ params: idParams, body: applicationStatusSchema }), async (req, res) => {
  res.json(await svc.setApplicationStatus(db, String(req.params.id), req.auth!.userId, req.body.status, req.body.note));
});

careerRouter.get('/received/:id/cv-link', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.applicationCvLink(db, String(req.params.id), req.auth!.userId));
});

// ------------------------------------------------------------ Recruteur : CVthèque
careerRouter.get('/candidates', requireAuth, validate({ query: searchCandidatesQuery }), async (req, res) => {
  res.json(await svc.searchCandidates(db, req.auth!.userId, req.validatedQuery as z.infer<typeof searchCandidatesQuery>));
});

careerRouter.get('/candidates/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.candidateForRecruiter(db, req.auth!.userId, String(req.params.id)));
});

careerRouter.post('/candidates/:id/unlock', requireAuth, authLimiter, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.unlockCandidate(db, req.auth!.userId, String(req.params.id), req.ip));
});

careerRouter.get('/candidates/:id/cv-link', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.candidateCvLinkForRecruiter(db, req.auth!.userId, String(req.params.id)));
});

// ------------------------------------------------------------ Recruteur : équipe et accompagnement
careerRouter.get('/organizations/:id/recruiters', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json({ items: await svc.listRecruiters(db, req.auth!.userId, String(req.params.id)) });
});

careerRouter.post('/organizations/:id/recruiters', requireAuth, validate({ params: idParams, body: recruiterGrantSchema }), async (req, res) => {
  await svc.grantRecruiter(db, req.auth!.userId, String(req.params.id), req.body.userId);
  res.status(201).json({ ok: true });
});

careerRouter.delete('/organizations/:id/recruiters/:userId', requireAuth, validate({ params: z.object({ id: z.uuid(), userId: z.uuid() }) }), async (req, res) => {
  await svc.revokeRecruiter(db, req.auth!.userId, String(req.params.id), String(req.params.userId));
  res.status(204).end();
});

/** Recrutement accompagné : la structure confie sa recherche à l'équipe Wisal (lead CRM). */
careerRouter.post('/assist', requireAuth, authLimiter, validate({ body: assistSchema }), async (req, res) => {
  await svc.assertRecruiter(db, req.auth!.userId);
  let data: Record<string, unknown> = {};
  let city: string | undefined;
  if (req.body.jobId) {
    const l = await loadEditableJob(req.body.jobId, req.auth!.userId);
    data = { jobId: l.id, jobTitle: l.title, jobSlug: l.slug };
    city = l.city;
  }
  const lead = await createLead(db, req.auth!.userId, { rubric: 'career', type: 'recrutement_accompagne', message: req.body.message, city, data, source: {}, partnerConsent: false });
  res.status(201).json({ reference: lead.reference });
});

// ------------------------------------------------------------ Campus (public)
export const campusRouter = Router();

campusRouter.get('/events', validate({ query: z.object({ city: z.string().trim().max(80).optional(), past: z.enum(['true', 'false']).default('false') }) }), async (req, res) => {
  const q = req.validatedQuery as { city?: string; past: 'true' | 'false' };
  const now = new Date();
  const upcoming = or(gte(campusEvents.startsAt, now), and(sql`${campusEvents.endsAt} is not null`, gte(campusEvents.endsAt, now)));
  const rows = await db
    .select()
    .from(campusEvents)
    .where(
      and(
        eq(campusEvents.status, 'published'),
        q.past === 'true' ? sql`not (${upcoming})` : upcoming,
        q.city ? sql`lower(${campusEvents.city}) = ${q.city.toLowerCase()}` : undefined,
      ),
    )
    .orderBy(q.past === 'true' ? desc(campusEvents.startsAt) : asc(campusEvents.startsAt))
    .limit(100);
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ items: rows.map(({ createdById: _c, ...e }) => e) });
});

campusRouter.get('/events/:slug', validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{3,140}$/) }) }), async (req, res) => {
  const [e] = await db.select().from(campusEvents).where(and(eq(campusEvents.slug, String(req.params.slug)), eq(campusEvents.status, 'published')));
  if (!e) throw AppError.notFound('Événement introuvable.');
  const { createdById: _c, ...pub } = e;
  res.json(pub);
});

// ------------------------------------------------------------ Campus (équipe Wisal)
export const adminCampusRouter = Router();
adminCampusRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));

adminCampusRouter.get('/events', async (_req, res) => {
  const trashId = sql<string | null>`(select t.id from content_trash t where t.target_type = 'campus_event' and t.target_id = "campus_events"."id")`;
  res.json({ items: await db.select({ e: campusEvents, trashId }).from(campusEvents).orderBy(desc(campusEvents.startsAt)).limit(500).then((rows) => rows.map((r) => ({ ...r.e, trashId: r.trashId }))) });
});

adminCampusRouter.post('/events', validate({ body: campusEventSchema }), async (req, res) => {
  const [e] = await db
    .insert(campusEvents)
    .values({ ...req.body, slug: uniqueSlug(`${req.body.title} ${req.body.city}`), venue: req.body.venue ?? null, endsAt: req.body.endsAt ?? null, organizer: req.body.organizer ?? null, externalUrl: req.body.externalUrl ?? null, createdById: req.auth!.userId })
    .returning();
  await audit(db, { actorId: req.auth!.userId, action: 'campus.event_created', targetType: 'campus_event', targetId: e!.id });
  res.status(201).json(e);
});

adminCampusRouter.patch('/events/:id', validate({ params: idParams, body: campusEventPatch }), async (req, res) => {
  const [e] = await db.update(campusEvents).set(req.body).where(eq(campusEvents.id, String(req.params.id))).returning();
  if (!e) throw AppError.notFound('Événement introuvable.');
  if (e.endsAt && e.endsAt < e.startsAt) throw AppError.badRequest('INVALID_DATES', 'La fin doit suivre le début.');
  await audit(db, { actorId: req.auth!.userId, action: 'campus.event_updated', targetType: 'campus_event', targetId: e.id });
  res.json(e);
});

/** Suppression : corbeille 30 jours (restaurable depuis la corbeille commune ou ici). */
adminCampusRouter.delete('/events/:id', validate({ params: idParams, body: z.strictObject({ reason: z.string().trim().min(3).max(500).optional() }) }), async (req, res) => {
  const e = await trashSvc.trashCampusEvent(db, String(req.params.id), req.body?.reason, req.auth!.userId, req.ip);
  res.json({ id: e.id, status: e.status, inTrash: true });
});
adminCampusRouter.post('/events/:id/restore', validate({ params: idParams }), async (req, res) => {
  const e = await trashSvc.restoreCampusEvent(db, String(req.params.id), req.auth!.userId, req.ip);
  res.json({ id: e.id, status: e.status });
});


/** Équipe Wisal : déverrouillages de CV et recruteurs des structures (lecture, pagination complète). */
export const adminCareerRouter = Router();
adminCareerRouter.use(requireAuth, requireRelation('can_supervise_career', () => PLATFORM));
const careerAdminQuery = z.object({
  q: z.string().trim().min(2).max(100).optional(),
  organizationId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(10).max(100).default(20),
});
adminCareerRouter.get('/cv-unlocks', validate({ query: careerAdminQuery }), async (req, res) => {
  res.json(await careerAdmin.listCvUnlocks(db, req.validatedQuery as careerAdmin.CareerAdminQuery));
});
adminCareerRouter.get('/recruiters', validate({ query: careerAdminQuery }), async (req, res) => {
  res.json(await careerAdmin.listRecruiters(db, req.validatedQuery as careerAdmin.CareerAdminQuery));
});
