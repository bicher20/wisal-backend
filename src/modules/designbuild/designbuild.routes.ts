/**
 * Wisal Design (conception) et Wisal Build (travaux).
 * - /api/pros : annuaire public, fiche, espace professionnel (fiche, portfolio, demandes transmises, devis) ;
 * - /api/projects : demandes de projet (brief / devis travaux), avec ou sans compte, suivi par le praticien ;
 * - /api/inspirations : galerie publique ;
 * - /api/admin/designbuild : équipe Wisal (transmission, statut, modération des fiches, galerie).
 */
import { termLabels } from '../taxonomy/taxonomy.cache.js';
import { listLabels, refreshContentCache } from '../content/content.service.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { optionalAuth, requireAuth } from '../../shared/middlewares/auth.js';
import { guestContactEmailLimiter, guestContactIpLimiter } from '../../shared/middlewares/rateLimit.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { check, PLATFORM, requireRelation } from '../authz/authz.service.js';
import { getDocument, MAX_DOCUMENT_BYTES, signedLink, storeDocument } from '../documents/documents.service.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import { SIZE_RULES } from './designbuild.constants.js';
import { promisedCallback } from '../leads/leads.parcours.js';
import * as s from './designbuild.schema.js';
import * as svc from './designbuild.service.js';
import { grantSchema } from '../consents/consents.schema.js';

const idParams = z.object({ id: z.uuid() });
const pieceParams = z.object({ id: z.uuid(), docId: z.uuid() });
const docUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 10 } });
const photoUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_IMAGE_BYTES, files: 10, fields: 12 } });

const guestOnly =
  (mw: RequestHandler): RequestHandler =>
  (req, res, next) =>
    req.auth ? next() : mw(req, res, next);

// ================================================================ Annuaire + espace pro

export const prosRouter = Router();

prosRouter.get('/meta', async (_req, res) => {
  await refreshContentCache(db);
  res.json({ designServices: termLabels('design.service', s.DESIGN_SERVICES), buildTrades: termLabels('build.trade', s.BUILD_TRADES), timelines: listLabels('option.delai_projet', s.TIMELINES), premises: listLabels('option.local_projet', s.PREMISES_STATUS), priceUnits: listLabels('option.unite_prix_pro', s.PRICE_UNITS), sizeRules: SIZE_RULES });
});

prosRouter.get('/', validate({ query: s.searchProsQuery }), async (req, res) => {
  res.json(await svc.searchPros(db, req.validatedQuery as z.infer<typeof s.searchProsQuery>));
});

// Espace pro (avant /:slug pour ne pas capturer « me »)
prosRouter.get('/me/profiles', requireAuth, async (req, res) => {
  res.json({ items: await svc.myProfiles(db, req.auth!.userId) });
});
prosRouter.post('/me/profiles', requireAuth, validate({ body: s.createProfileSchema }), async (req, res) => {
  res.status(201).json(await svc.createProfile(db, req.auth!.userId, req.body));
});
prosRouter.patch('/me/profiles/:id', requireAuth, validate({ params: idParams, body: s.updateProfileSchema }), async (req, res) => {
  res.json(await svc.updateProfile(db, req.auth!.userId, String(req.params.id), req.body));
});
prosRouter.post('/me/profiles/:id/submit', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.submitProfile(db, req.auth!.userId, String(req.params.id)));
});
prosRouter.post('/me/profiles/:id/photos', requireAuth, validate({ params: idParams }), photoUpload.array('photos', 10), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  const captions = ([] as string[]).concat((req.body?.captions as string | string[] | undefined) ?? []);
  const added = await svc.addProPhotos(db, req.auth!.userId, String(req.params.id), files.map((f, i) => ({ buffer: f.buffer, caption: captions[i]?.slice(0, 160) || undefined })));
  res.status(201).json(added); // { items, status } : « pending » si la fiche publiée repart en vérification
});
prosRouter.delete('/me/profiles/:id/photos/:photoId', requireAuth, validate({ params: z.object({ id: z.uuid(), photoId: z.uuid() }) }), async (req, res) => {
  await svc.deleteProPhoto(db, req.auth!.userId, String(req.params.id), String(req.params.photoId));
  res.status(204).end();
});

prosRouter.get('/me/requests', requireAuth, async (req, res) => {
  res.json({ items: await svc.listProRequests(db, req.auth!.userId) });
});
prosRouter.get('/me/requests/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.getProRequest(db, req.auth!.userId, String(req.params.id)));
});
/** Devis : multipart (champs + fichier « file » PDF facultatif). */
prosRouter.post('/me/requests/:id/quote', requireAuth, validate({ params: idParams }), docUpload.single('file'), async (req, res) => {
  const parsed = s.quoteSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw parsed.error;
  const forwardId = String(req.params.id);
  const file = req.file;
  const quote = await svc.submitQuote(db, req.auth!.userId, forwardId, parsed.data, file
    ? async () => {
        if (file.mimetype !== 'application/pdf') throw AppError.badRequest('UNSUPPORTED_FILE', 'Le devis doit être un PDF.');
        const doc = await storeDocument(db, { contextType: 'project_quote', contextId: forwardId, buffer: file.buffer, originalName: file.originalname, uploadedById: req.auth!.userId });
        if (doc.mime !== 'application/pdf') throw AppError.badRequest('UNSUPPORTED_FILE', 'Le devis doit être un PDF.');
        return doc.id;
      }
    : undefined);
  res.status(201).json(quote);
});
/** PDF du devis retiré par le professionnel (envoyé par erreur). */
prosRouter.delete('/me/requests/:id/documents/:docId', requireAuth, validate({ params: pieceParams }), async (req, res) => {
  await svc.removeQuoteDocument(db, req.auth!.userId, String(req.params.id), String(req.params.docId));
  res.status(204).end();
});
prosRouter.post('/me/requests/:id/decline', requireAuth, validate({ params: idParams, body: s.declineSchema }), async (req, res) => {
  await svc.declineRequest(db, req.auth!.userId, String(req.params.id), req.body.reason);
  res.status(204).end();
});

prosRouter.get('/:slug', validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{3,120}$/) }) }), async (req, res) => {
  res.json(await svc.getPublicPro(db, String(req.params.slug)));
});

// ================================================================ Demandes de projet

export const projectsRouter = Router();

/**
 * Brief de conception / demande de devis travaux, avec ou sans compte.
 * Visiteur : { name, email, phone } + champ piège `website`, limité par IP et par email ; pas de pièces jointes.
 * Réponse : 201 { id, reference } (id seulement utile au demandeur connecté).
 */
projectsRouter.post(
  '/',
  optionalAuth,
  guestOnly(guestContactIpLimiter),
  (req, res, next) => validate({ body: req.auth ? s.createProjectSchema : s.guestCreateProjectSchema })(req, res, next),
  guestOnly(guestContactEmailLimiter),
  async (req, res) => {
    if (req.auth) {
      const r = await svc.createProject(db, req.auth.userId, req.body);
      res.status(201).json({ id: r.id, reference: r.reference, callbackBy: r.callbackBy });
      return;
    }
    const { name, email, phone, website, ...input } = req.body as z.infer<typeof s.guestCreateProjectSchema>;
    if (website) {
      const reference = `WSL-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      res.status(202).json({ id: randomUUID(), reference, callbackBy: await promisedCallback(db, { createdAt: new Date() }) });
      return;
    }
    const r = await svc.createProject(db, { name, email, phone }, input as s.CreateProjectInput);
    res.status(201).json({ id: r.id, reference: r.reference, callbackBy: r.callbackBy });
  },
);

projectsRouter.get('/mine', requireAuth, async (req, res) => {
  res.json({ items: await svc.listMyProjects(db, req.auth!.userId) });
});
projectsRouter.get('/mine/:id', requireAuth, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.getMyProject(db, req.auth!.userId, String(req.params.id)));
});
projectsRouter.post('/mine/:id/cancel', requireAuth, validate({ params: idParams }), async (req, res) => {
  await svc.cancelMyProject(db, req.auth!.userId, String(req.params.id));
  res.status(204).end();
});
/** Proposition retenue : renvoie le projet à jour. Répétée avec le même devis : sans effet. */
projectsRouter.post('/mine/:id/choose', requireAuth, validate({ params: idParams, body: s.chooseSchema }), async (req, res) => {
  res.json(await svc.chooseQuote(db, req.auth!.userId, String(req.params.id), req.body.forwardId));
});
projectsRouter.post('/mine/:id/documents', requireAuth, validate({ params: idParams }), docUpload.single('file'), async (req, res) => {
  const row = await svc.assertRequester(db, req.auth!.userId, String(req.params.id));
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  const doc = await storeDocument(db, { contextType: 'project_request', contextId: row.r.id, buffer: req.file.buffer, originalName: req.file.originalname, uploadedById: req.auth!.userId });
  res.status(201).json({ id: doc.id, filename: doc.filename, mime: doc.mime, sizeBytes: doc.sizeBytes });
});

const consentParams = z.object({ id: z.uuid(), forwardId: z.uuid() });
projectsRouter.post('/mine/:id/professionals/:forwardId/consent', requireAuth, validate({ params: consentParams, body: grantSchema.pick({ consentVersion: true }) }), async (req, res) => {
  await svc.setProfessionalConsent(db, req.auth!.userId, String(req.params.id), String(req.params.forwardId), req.body.consentVersion);
  res.status(204).end();
});
projectsRouter.delete('/mine/:id/professionals/:forwardId/consent', requireAuth, validate({ params: consentParams }), async (req, res) => {
  await svc.setProfessionalConsent(db, req.auth!.userId, String(req.params.id), String(req.params.forwardId), null);
  res.status(204).end();
});
projectsRouter.delete('/mine/:id/documents/:docId', requireAuth, validate({ params: pieceParams }), async (req, res) => {
  await svc.removeProjectDocument(db, req.auth!.userId, String(req.params.id), String(req.params.docId));
  res.status(204).end();
});

/** Lien signé (5 min) vers une pièce du projet ou un devis PDF, après contrôle des droits. */
projectsRouter.get('/documents/:id/link', requireAuth, validate({ params: idParams }), async (req, res) => {
  const doc = await getDocument(db, String(req.params.id)).catch(() => null);
  if (!doc || (doc.contextType !== 'project_request' && doc.contextType !== 'project_quote')) throw AppError.notFound('Document introuvable.');
  const isSales = await check(req.auth!.userId, 'can_manage_leads', PLATFORM);
  if (!(await svc.canReadProjectDocument(db, req.auth!.userId, doc, isSales))) throw AppError.notFound('Document introuvable.');
  res.json(signedLink(doc.id, req.auth!.userId));
});

// ================================================================ Galerie d'inspiration

export const inspirationsRouter = Router();
inspirationsRouter.get('/', validate({ query: s.listInspirationsQuery }), async (req, res) => {
  res.json(await svc.listInspirations(db, req.validatedQuery as z.infer<typeof s.listInspirationsQuery>));
});
inspirationsRouter.get('/:slug', validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{3,120}$/) }) }), async (req, res) => {
  res.json(await svc.getInspiration(db, String(req.params.slug)));
});

// ================================================================ Équipe Wisal

export const adminDesignBuildRouter = Router();
adminDesignBuildRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));
const sales = requireRelation('can_manage_leads', () => PLATFORM);
const moderator = requireRelation('can_moderate', () => PLATFORM);
const editor = requireRelation('can_edit_content', () => PLATFORM);

const listQuery = z.object({
  rubric: z.enum(['design', 'build']).optional(),
  status: z.enum(['received', 'forwarded', 'quoted', 'in_progress', 'completed', 'cancelled']).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(50),
});
adminDesignBuildRouter.get('/projects', sales, validate({ query: listQuery }), async (req, res) => {
  res.json(await svc.adminListProjects(db, req.validatedQuery as z.infer<typeof listQuery>));
});
adminDesignBuildRouter.get('/projects/:id', sales, validate({ params: idParams }), async (req, res) => {
  res.json(await svc.adminGetProject(db, String(req.params.id)));
});
adminDesignBuildRouter.post('/projects/:id/forward', sales, validate({ params: idParams, body: s.forwardSchema }), async (req, res) => {
  const items = await svc.forwardProject(db, req.auth!.userId, String(req.params.id), req.body);
  res.status(201).json({ items });
});
adminDesignBuildRouter.post('/projects/:id/status', sales, validate({ params: idParams, body: s.projectStatusSchema }), async (req, res) => {
  await svc.setProjectStatus(db, req.auth!.userId, String(req.params.id), req.body.status, req.body.note, req.body.lostReason);
  res.status(204).end();
});

const profilesQuery = z.object({
  status: z.enum(['draft', 'pending', 'published', 'rejected', 'suspended']).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(50),
});
adminDesignBuildRouter.get('/profiles', moderator, validate({ query: profilesQuery }), async (req, res) => {
  const q = req.validatedQuery as z.infer<typeof profilesQuery>;
  res.json(await svc.adminListProfiles(db, q.status, q.page, q.perPage));
});
/** Recherche de fiches publiées pour choisir les destinataires d'une transmission (équipe commerciale). */
adminDesignBuildRouter.get('/candidates', sales, validate({ query: s.searchProsQuery }), async (req, res) => {
  res.json(await svc.searchPros(db, req.validatedQuery as z.infer<typeof s.searchProsQuery>));
});
adminDesignBuildRouter.post('/profiles/:id/moderate', moderator, validate({ params: idParams, body: s.moderateProfileSchema }), async (req, res) => {
  res.json(await svc.moderateProfile(db, req.auth!.userId, String(req.params.id), req.body));
});

adminDesignBuildRouter.get('/inspirations', editor, async (_req, res) => {
  res.json({ items: await svc.adminListInspirations(db) });
});
adminDesignBuildRouter.post('/inspirations', editor, validate({ body: s.inspirationSchema }), async (req, res) => {
  res.status(201).json(await svc.createInspiration(db, req.auth!.userId, req.body));
});
adminDesignBuildRouter.patch('/inspirations/:id', editor, validate({ params: idParams, body: s.updateInspirationSchema }), async (req, res) => {
  res.json(await svc.updateInspiration(db, req.auth!.userId, String(req.params.id), req.body));
});
adminDesignBuildRouter.post('/inspirations/:id/image', editor, validate({ params: idParams }), photoUpload.single('image'), async (req, res) => {
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucune image reçue.');
  res.json(await svc.setInspirationImage(db, req.auth!.userId, String(req.params.id), req.file.buffer));
});
adminDesignBuildRouter.delete('/inspirations/:id', editor, validate({ params: idParams }), async (req, res) => {
  await svc.deleteInspiration(db, req.auth!.userId, String(req.params.id));
  res.status(204).end();
});
