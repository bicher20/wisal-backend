import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { env, isTest } from '../../config/env.js';
import { db } from '../../db/client.js';
import { LOGO_FILE, logoBuffer } from '../../shared/email/design/assets.js';
import { EMAIL_COLORS as C, EMAIL_IDENTITY as ID, FONT_STACK } from '../../shared/email/design/theme.js';
import { escapeHtml } from '../../shared/email/design/components.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { EMAIL_TEMPLATE_KEYS, emailTemplateSchema } from '../cms/cms.schema.js';
import { setSetting, SETTINGS } from '../settings/settings.service.js';
import * as svc from './emails.service.js';
import { previewKeys, renderDraftPreview, renderPreview } from './emails.previews.js';
import { verifyUnsubscribeToken } from './emails.unsubscribe.js';
import { verifySvix } from './emails.webhook.js';
import { EMAIL_PRIORITIES } from '../../shared/email/policy.js';

// ------------------------------------------------------------------ Logo des e-mails (public, mis en cache)

export const emailAssetsRouter = Router();
emailAssetsRouter.get(`/${LOGO_FILE}`, (_req, res) => {
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  res.send(logoBuffer());
});

// ------------------------------------------------------------------ Webhook Resend (signature Svix, corps brut)

export const resendWebhookRouter = Router();
resendWebhookRouter.post('/', express.raw({ type: '*/*', limit: '256kb' }), async (req, res) => {
  if (!env.RESEND_WEBHOOK_SECRET) throw new AppError(503, 'WEBHOOK_DISABLED', 'Webhook non configuré.');
  const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  const ok = verifySvix(env.RESEND_WEBHOOK_SECRET, { id: req.get('svix-id'), timestamp: req.get('svix-timestamp'), signature: req.get('svix-signature') }, body);
  if (!ok) throw new AppError(401, 'INVALID_SIGNATURE', 'Signature invalide.');
  let event: svc.ResendEvent;
  try {
    event = JSON.parse(body) as svc.ResendEvent;
  } catch {
    throw AppError.badRequest('INVALID_JSON', 'Corps illisible.');
  }
  if (typeof event?.type !== 'string') throw AppError.badRequest('INVALID_EVENT', 'Événement invalide.');
  await svc.handleResendEvent(db, event);
  logger.info({ type: event.type }, 'webhook Resend traité');
  res.status(204).end();
});

// ------------------------------------------------------------------ Désinscription en un clic (hors CSRF : RFC 8058)

const unsubscribeLimiter = rateLimit({ windowMs: 10 * 60_000, limit: isTest ? 1000 : 30, standardHeaders: 'draft-8', legacyHeaders: false });

function page(title: string, message: string, form?: string): string {
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)} — ${ID.brand}</title>
<style>body{margin:0;background:${C.page};font-family:${FONT_STACK};color:${C.text}}main{max-width:480px;margin:64px auto;background:#fff;border:1px solid ${C.border};border-top:4px solid ${C.teal};border-radius:12px;padding:32px}h1{color:${C.navy};font-size:22px;margin:0 0 12px}p{line-height:1.6}button{background:${C.blue};color:#fff;border:0;border-radius:10px;padding:14px 24px;font:inherit;font-weight:700;cursor:pointer}a{color:${C.blue}}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${message}</p>${form ?? ''}<p style="font-size:13px;color:${C.muted}"><a href="${escapeHtml(env.WEB_URL)}">${ID.brand}</a> — édité par ${ID.publisher}, ${ID.city}</p></main></body></html>`;
}

export const unsubscribeRouter = Router();
unsubscribeRouter.use(unsubscribeLimiter);
// GET : page de confirmation (les antivirus de messagerie ouvrent les liens : un GET ne désinscrit jamais)
unsubscribeRouter.get('/', (req, res) => {
  const email = verifyUnsubscribeToken(String(req.query.t ?? ''));
  if (!email) return res.status(400).type('html').send(page('Lien invalide', 'Ce lien de désinscription est incomplet ou invalide.'));
  res.type('html').send(
    page(
      'Se désinscrire',
      `Ne plus recevoir les e-mails non essentiels de Wisal.ma (alertes de recherche, résumés, newsletter, offres) à l’adresse <strong>${escapeHtml(email)}</strong> ? Les e-mails liés à votre compte (codes de connexion, commandes, reçus) continueront d’arriver.`,
      `<form method="post"><input type="hidden" name="t" value="${escapeHtml(String(req.query.t))}"><button type="submit">Confirmer la désinscription</button></form>`,
    ),
  );
});
// POST : clic du client de messagerie (List-Unsubscribe-Post) ou bouton de la page
unsubscribeRouter.post('/', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
  const token = String(req.query.t ?? (req.body as Record<string, unknown> | undefined)?.t ?? '');
  const email = verifyUnsubscribeToken(token);
  if (!email) return res.status(400).type('html').send(page('Lien invalide', 'Ce lien de désinscription est incomplet ou invalide.'));
  await svc.suppress(db, email, 'unsubscribe', 'Désinscription en un clic');
  await audit(db, { actorId: null, action: 'emails.unsubscribed', targetType: 'email_suppression', targetId: email, ip: req.ip });
  res.type('html').send(page('Désinscription confirmée', `Vous ne recevrez plus d’e-mails non essentiels de Wisal.ma à l’adresse <strong>${escapeHtml(email)}</strong>.`));
});

// ------------------------------------------------------------------ Admin : écran « E-mails »

export const adminEmailsRouter = Router();
adminEmailsRouter.use(requireAuth, requireRelation('can_access_admin', () => PLATFORM));
const manage = requireRelation('can_manage_notifications', () => PLATFORM);
const settingsRight = requireRelation('can_manage_settings', () => PLATFORM);

adminEmailsRouter.get('/usage', manage, async (_req, res) => {
  res.json(await svc.usageReport(db));
});

adminEmailsRouter.put('/quota', settingsRight, validate({ body: SETTINGS['emails.quota'].schema.strict() }), async (req, res) => {
  const value = await setSetting(db, 'emails.quota', req.body, req.auth!.userId);
  await audit(db, { actorId: req.auth!.userId, action: 'settings.updated', targetType: 'setting', targetId: 'emails.quota', meta: { value }, ip: req.ip });
  res.json(await svc.usageReport(db));
});

const deliveriesQuery = z.object({
  status: z.enum(svc.DELIVERY_STATUSES).optional(),
  priority: z.enum(EMAIL_PRIORITIES).optional(),
  audience: z.enum(['user', 'team']).optional(),
  template: z.string().max(80).optional(),
  q: z.string().trim().max(120).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});
adminEmailsRouter.get('/deliveries', manage, validate({ query: deliveriesQuery }), async (req, res) => {
  res.json(await svc.listAllDeliveries(db, req.query as unknown as z.infer<typeof deliveriesQuery>));
});

const idParams = z.object({ id: z.uuid() });
adminEmailsRouter.get('/deliveries/:id/content', manage, validate({ params: idParams }), async (req, res) => {
  const { inlineLogoForPreview } = await import('../../shared/email/design/assets.js');
  const p = await svc.deliveryContent(db, String(req.params.id));
  res.json({ ...p, html: inlineLogoForPreview(p.html) });
});

const resendLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: isTest ? 5 : 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { code: 'TOO_MANY_REQUESTS', message: 'Trop de renvois. Réessayez dans quelques minutes.' },
  keyGenerator: (req) => `email-resend:${req.auth?.userId ?? 'anonyme'}`,
});
adminEmailsRouter.post('/deliveries/:id/resend', manage, resendLimiter, validate({ params: idParams }), async (req, res) => {
  res.status(202).json(await svc.resendDelivery(db, String(req.params.id), req.auth!.userId, req.ip));
});

const suppressionsQuery = z.object({ q: z.string().trim().max(120).optional(), limit: z.coerce.number().int().min(1).max(100).default(30), offset: z.coerce.number().int().min(0).default(0) });
adminEmailsRouter.get('/suppressions', manage, validate({ query: suppressionsQuery }), async (req, res) => {
  res.json(await svc.listSuppressions(db, req.query as unknown as z.infer<typeof suppressionsQuery>));
});
const emailBody = z.strictObject({ email: z.string().trim().toLowerCase().pipe(z.email({ message: 'Adresse email invalide.' })) });
adminEmailsRouter.post('/suppressions', manage, validate({ body: emailBody }), async (req, res) => {
  res.status(201).json(await svc.addSuppression(db, req.body.email, req.auth!.userId, req.ip));
});
adminEmailsRouter.post('/suppressions/remove', manage, validate({ body: emailBody }), async (req, res) => {
  await svc.removeSuppression(db, req.body.email, req.auth!.userId, req.ip);
  res.status(204).end();
});

// ---- Aperçus (tout membre de l'équipe : aide à la rédaction des modèles)
adminEmailsRouter.get('/previews', (_req, res) => {
  res.json({ items: previewKeys() });
});
adminEmailsRouter.get('/previews/:key', validate({ params: z.object({ key: z.string().regex(/^(template:)?[a-z_]{2,60}$/) }) }), async (req, res) => {
  const p = await renderPreview(db, String(req.params.key));
  if (!p) throw AppError.notFound('Aperçu indisponible (modèle non modifié : l’e-mail par défaut est utilisé).');
  res.json(p);
});
const templateKey = z.object({ key: z.enum(Object.keys(EMAIL_TEMPLATE_KEYS) as [keyof typeof EMAIL_TEMPLATE_KEYS]) });
adminEmailsRouter.post('/previews/template/:key', validate({ params: templateKey, body: emailTemplateSchema }), async (req, res) => {
  res.json(await renderDraftPreview(String(req.params.key), req.body.subject, req.body.body));
});
