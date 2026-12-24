import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { emailTemplateSchema } from '../cms/cms.schema.js';
import * as listingsSvc from '../listings/listings.service.js';
import { PREF_KEYS, RULES_BY_KEY } from './automations.catalog.js';
import { backupStatus } from './automations.ops.js';
import * as svc from './automations.service.js';

/**
 * Écran admin « Automatisations » : lecture pour toute l'équipe, réglages par les responsables des notifications
 * (relation can_manage_notifications, super admin compris).
 */
export const adminAutomationsRouter = Router();
adminAutomationsRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));
const manage = requireRelation('can_manage_notifications', () => PLATFORM);

const keyParams = z.object({ key: z.string().regex(/^[a-z0-9_]{2,60}$/).refine((k) => k in RULES_BY_KEY, 'Automatisation inconnue.') });
const idParams = z.object({ id: z.uuid() });
const text = (max: number) => z.string().trim().max(max);

adminAutomationsRouter.get('/', async (_req, res) => {
  res.json(await svc.listRules(db));
});

adminAutomationsRouter.get('/settings', async (_req, res) => {
  res.json({ ...(await svc.getGlobalSettings(db)), backup: await backupStatus() });
});
adminAutomationsRouter.put('/settings/:key', manage, validate({ params: z.object({ key: z.enum(['guards', 'welcomeTips']) }), body: z.record(z.string(), z.unknown()) }), async (req, res) => {
  try {
    res.json(await svc.setGlobalSetting(db, req.params.key as 'guards' | 'welcomeTips', req.body, req.auth!.userId, req.ip));
  } catch (err) {
    // erreur-dynamique : message de validation technique (Zod) de l'écran Automatisations
    if (err instanceof z.ZodError) throw AppError.badRequest('INVALID_SETTINGS', err.issues.map((i) => `${i.path.join('.')} : ${i.message}`).join(' ; '));
    throw err;
  }
});

adminAutomationsRouter.get('/newsletter', async (_req, res) => {
  res.json({ items: await svc.listNewsletterDrafts(db) });
});
adminAutomationsRouter.put('/newsletter/:id', manage, validate({ params: idParams, body: emailTemplateSchema }), async (req, res) => {
  res.json(await svc.updateNewsletterDraft(db, String(req.params.id), req.body, req.auth!.userId));
});
adminAutomationsRouter.post('/newsletter/:id/:decision', manage, validate({ params: z.object({ id: z.uuid(), decision: z.enum(['approve', 'discard', 'send']) }) }), async (req, res) => {
  res.json(await svc.decideNewsletterDraft(db, String(req.params.id), req.params.decision as 'approve' | 'discard' | 'send', req.auth!.userId));
});

adminAutomationsRouter.get('/:key', validate({ params: keyParams }), async (req, res) => {
  res.json(await svc.getRule(db, String(req.params.key)));
});

const patchBody = z.strictObject({
  enabled: z.boolean().optional(),
  channel: z.enum(['email', 'bell', 'both', 'none']).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  bellTitle: text(200).min(3).nullable().optional(),
  bellBody: text(500).nullable().optional(),
});
adminAutomationsRouter.patch('/:key', manage, validate({ params: keyParams, body: patchBody }), async (req, res) => {
  res.json(await svc.updateRule(db, String(req.params.key), req.body, req.auth!.userId, req.ip));
});
adminAutomationsRouter.delete('/:key', manage, validate({ params: keyParams }), async (req, res) => {
  res.json(await svc.resetRule(db, String(req.params.key), req.auth!.userId, req.ip));
});

adminAutomationsRouter.put('/:key/template', manage, validate({ params: keyParams, body: emailTemplateSchema }), async (req, res) => {
  await svc.saveTemplate(db, String(req.params.key), req.body.subject, req.body.body, req.auth!.userId);
  res.status(204).end();
});
adminAutomationsRouter.delete('/:key/template', manage, validate({ params: keyParams }), async (req, res) => {
  await svc.resetTemplate(db, String(req.params.key), req.auth!.userId);
  res.status(204).end();
});
// E-mails supplémentaires d'une règle (seconde tentative, dernier rappel)
const variantParams = keyParams.extend({ variant: z.string().regex(/^[a-z_]{2,30}$/) });
adminAutomationsRouter.put('/:key/template/:variant', manage, validate({ params: variantParams, body: emailTemplateSchema }), async (req, res) => {
  await svc.saveTemplate(db, String(req.params.key), req.body.subject, req.body.body, req.auth!.userId, String(req.params.variant));
  res.status(204).end();
});
adminAutomationsRouter.delete('/:key/template/:variant', manage, validate({ params: variantParams }), async (req, res) => {
  await svc.resetTemplate(db, String(req.params.key), req.auth!.userId, String(req.params.variant));
  res.status(204).end();
});

const previewBody = z.strictObject({ subject: text(150).optional(), body: z.string().max(10_000).optional(), bellTitle: text(200).optional(), bellBody: text(500).optional(), variant: z.string().regex(/^[a-z_]{2,30}$/).optional() });
adminAutomationsRouter.post('/:key/preview', validate({ params: keyParams, body: previewBody }), async (req, res) => {
  res.json(await svc.previewRule(db, String(req.params.key), req.body));
});

adminAutomationsRouter.get('/:key/sends', validate({ params: keyParams }), async (req, res) => {
  res.json({ items: await svc.recentSends(db, String(req.params.key)) });
});

/** Exécution immédiate (test, rattrapage) : mêmes garde-fous que la tâche planifiée (aucun sujet relancé deux fois). */
adminAutomationsRouter.post('/:key/run', manage, validate({ params: keyParams }), async (req, res) => {
  const r = await svc.runRule(db, String(req.params.key));
  if (!r) throw AppError.conflict('MANAGED_ELSEWHERE', 'Cette automatisation est déclenchée par un autre module.');
  res.json(r);
});

// ------------------------------------------------------------------ Préférences de l'utilisateur

export const notificationPreferencesRouter = Router();
notificationPreferencesRouter.use(requireAuth);
const channelPrefs = z.strictObject({ email: z.boolean().optional(), inApp: z.boolean().optional() });
const prefsBody = z.strictObject({
  categories: z.strictObject(Object.fromEntries(PREF_KEYS.map((k) => [k, channelPrefs.optional()])) as Record<string, z.ZodOptional<typeof channelPrefs>>).default({}),
  /** Lever la désinscription en un clic (reprendre les e-mails non essentiels). */
  resumeEmails: z.boolean().optional(),
});

notificationPreferencesRouter.get('/', async (req, res) => {
  res.json(await svc.getPreferences(db, req.auth!.userId));
});
notificationPreferencesRouter.put('/', validate({ body: prefsBody }), async (req, res) => {
  res.json(await svc.setPreferences(db, req.auth!.userId, req.body.categories, { resumeEmails: req.body.resumeEmails }));
});

// ------------------------------------------------------------------ Renouvellement en un clic (lien des rappels)

/**
 * Lien « Renouveler mon annonce » des rappels d'expiration (toutes rubriques) : la page /espace/annonces?renouveler=<id>
 * affiche l'annonce et un bouton unique. Jamais de renouvellement par simple ouverture du lien (les antivirus ouvrent les liens).
 */
export const listingRenewRouter = Router();
listingRenewRouter.use(requireAuth);
listingRenewRouter.get('/:id', validate({ params: idParams }), async (req, res) => {
  const l = await listingsSvc.getListingOr404(db, String(req.params.id), req.auth!.userId);
  await listingsSvc.assertCanEdit(l, req.auth!.userId);
  res.json({ id: l.id, title: l.title, rubric: l.rubric, status: l.status, expiresAt: l.expiresAt, renewable: ['published', 'expired'].includes(l.status) && Boolean(l.publishedAt) });
});
listingRenewRouter.post('/:id/renew', validate({ params: idParams }), async (req, res) => {
  const l = await listingsSvc.getListingOr404(db, String(req.params.id), req.auth!.userId);
  await listingsSvc.assertCanEdit(l, req.auth!.userId);
  const u = await listingsSvc.renewListing(db, l, req.auth!.userId);
  res.json({ id: u.id, status: u.status, expiresAt: u.expiresAt });
});
