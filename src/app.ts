import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pino } from 'pino';
import { pinoHttp } from 'pino-http';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { env } from './config/env.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { healthRouter } from './modules/health/health.routes.js';
import { adminOrganizationsRouter } from './modules/organizations/organizations.routes.js';
import { crmRouter, leadsRouter } from './modules/leads/leads.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { adminSettingsRouter } from './modules/settings/settings.routes.js';
import { immoRouter } from './modules/immo/immo.routes.js';
import { moderationRouter } from './modules/moderation/moderation.routes.js';
import { favoritesRouter } from './modules/listings/favorites.routes.js';
import { adminTransferRouter, transferRouter } from './modules/transfer/transfer.routes.js';
import { filesRouter } from './modules/documents/files.routes.js';
import { financeRouter } from './modules/finance/finance.routes.js';
import { adminEquipRouter, equipRouter } from './modules/equip/equip.routes.js';
import { accountRouter, adminVerificationsRouter } from './modules/account/account.routes.js';
import { adminCmsRouter, cmsRouter } from './modules/cms/cms.routes.js';
import { adminContentRouter as adminDictionaryRouter, contentCacheMiddleware, contentRouter } from './modules/content/content.routes.js';
import { adminImagesRouter } from './modules/uploads/origine.routes.js';
import { adminMediathequeRouter } from './modules/mediatheque/mediatheque.routes.js';
import { adminVisuelsRouter } from './modules/visuels/visuels.routes.js';
import { adminStockageRouter, publicUploadsRouter } from './modules/stockage/stockage.routes.js';
import { adminMediaRouter, mediaRouter } from './modules/media/media.routes.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { adminDesignBuildRouter, inspirationsRouter, projectsRouter, prosRouter } from './modules/designbuild/designbuild.routes.js';
import { adminCreditsRouter, creditsRouter } from './modules/credits/credits.routes.js';
import { adminChatRouter, chatRouter } from './modules/chat/chat.routes.js';
import { alertsRouter } from './modules/alerts/alerts.routes.js';
import { newsletterRouter } from './modules/newsletter/newsletter.routes.js';
import { adminAdsRouter, adsRouter } from './modules/ads/ads.routes.js';
import { adminCampusRouter, adminCareerRouter, campusRouter, careerRouter } from './modules/career/career.routes.js';
import { academyRouter, adminAcademyRouter } from './modules/academy/academy.routes.js';
import { adminGeoRouter, geoRouter } from './modules/geo/geo.routes.js';
import { adminGeocodingRouter, geocodingRouter } from './modules/geo/geocoding.routes.js';
import { adminSeoRouter, seoRouter } from './modules/seo/seo.routes.js';
import { csrfProtection } from './shared/middlewares/csrf.js';
import { adminTeamNotificationsRouter } from './modules/team-notifications/team-notifications.routes.js';
import { adminPromotionsRouter, promotionEventsRouter, promotionsRouter } from './modules/promotions/promotions.routes.js';
import { adminLabRouter, labRouter } from './modules/lab/lab.routes.js';
import { errorHandler, notFound } from './shared/middlewares/errorHandler.js';
import { globalLimiter } from './shared/middlewares/rateLimit.js';
import { logger, safeError, safeLogUrl, safeRequestId } from './shared/utils/logger.js';
import { adminPaymentsRouter, cmiPublicRouter, paymentsRouter } from './modules/payments/payments.routes.js';
import { adminSupplyRouter, supplyRouter } from './modules/supply/supply.routes.js';
import { adminCrmLabelsRouter, adminTagsRouter, tagsRouter } from './modules/tags/tags.routes.js';
import { adminTaxonomyRouter, taxonomyRouter } from './modules/taxonomy/taxonomy.routes.js';
import { adminContentRouter } from './modules/admin-content/admin-content.routes.js';
import { adminAutomationsRouter, listingRenewRouter, notificationPreferencesRouter } from './modules/automations/automations.routes.js';
import { adminEmailsRouter, emailAssetsRouter, resendWebhookRouter, unsubscribeRouter } from './modules/emails/emails.routes.js';
import { adminDemoRouter } from './modules/demo/demo.routes.js';
import { revalidateOnWrite, RUBRIC_WRITE_TAGS } from './shared/revalidate.js';
import { adminAccountsRouter, adminJournalRouter, adminOpsRouter } from './modules/admin-content/admin-ops.routes.js';
import { siteRouter } from './modules/site/site.routes.js';
import { ENTETE_CLE, ENTETE_REJOUE } from './shared/envoi-unique.js';
import { requireTermsForWrites } from './shared/middlewares/terms.js';
import { cabinetProjectsRouter } from './modules/projets/projets.routes.js';
import { searchRouter } from './modules/search/search.routes.js';
import { adminPartnersRouter, consentsRouter } from './modules/consents/consents.routes.js';
import { invitationsRouter } from './modules/organizations/invitations.routes.js';
import { adminStatsRouter, statsPublicRouter } from './modules/stats/stats.routes.js';
import { serverEventsMiddleware } from './modules/stats/stats.collect.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  // Derrière Caddy : nombre exact de proxys de confiance (TRUST_PROXY_HOPS, 1 en production).
  // L'IP du visiteur est l'adresse ajoutée par ce proxy ; un X-Forwarded-For forgé par le client est ignoré.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  app.use(
    pinoHttp({
      logger,
      // Identifiant fourni par le client accepté seulement s'il est court et sans caractère spécial (pas d'injection dans les journaux)
      genReqId: (req) => safeRequestId(req.headers['x-request-id']) ?? randomUUID(),
      serializers: {
        err: safeError,
        req: pino.stdSerializers.wrapRequestSerializer((r) => {
          r.url = safeLogUrl(r.url) ?? r.url;
          return r;
        }),
      },
      autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
    }),
  );
  app.use(helmet());
  app.use(
    cors({
      origin: [env.WEB_URL, env.ADMIN_URL],
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Request-Id', 'X-Cart-Token', 'X-Wisal-Page', ENTETE_CLE], // X-Wisal-Internal n'est jamais envoyé par un navigateur
      exposedHeaders: [ENTETE_REJOUE, 'Retry-After'],
      maxAge: 600,
    }),
  );
  // Webhook Resend : corps brut indispensable à la vérification de la signature (Svix), donc avant express.json
  app.use('/api/webhooks/resend', resendWebhookRouter);
  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());

  app.use('/health', healthRouter);

  // Développement : l'API sert elle-même les médias publics (en production, Caddy les sert sur media.<domaine>)
  if (env.NODE_ENV === 'development') {
    app.use(
      '/media',
      helmet.crossOriginResourcePolicy({ policy: 'cross-origin' }),
      // Sous-titres d'une vidéo (<track>, lecteur en crossorigin="anonymous") : CORS pour le site local, comme media.<domaine>
      (req, res, next) => {
        const o = req.headers.origin;
        if (o && /^http:\/\/localhost:\d+$/.test(o)) res.setHeader('Access-Control-Allow-Origin', o).setHeader('Vary', 'Origin');
        next();
      },
      express.static(path.resolve(env.STORAGE_LOCAL_ROOT, 'public'), { index: false, dotfiles: 'deny', fallthrough: false }),
    );
  }

  // Mesure de l'encart « À la une » (sendBeacon) : hors CSRF, voir promotions.routes.ts.
  // sendBeacon part en « no-cors » depuis le site : avec la politique CORP « same-origin » de helmet, le navigateur
  // bloque la réponse et affiche une erreur en console sur chaque page avec l'encart. La réponse ne contient aucune donnée.
  app.use('/api/promotions/events', helmet.crossOriginResourcePolicy({ policy: 'cross-origin' }), promotionEventsRouter);
  // Banque (CMI) : rappels et retours signés, sans cookie ni jeton CSRF — montés avant la protection CSRF
  app.use('/api/payments/cmi', cmiPublicRouter);
  // E-mails : logo public (repli CID si injoignable) et désinscription en un clic (RFC 8058, sans cookie ni jeton CSRF)
  app.use('/email-assets', emailAssetsRouter);
  app.use('/api/emails/unsubscribe', unsubscribeRouter);
  // Mesure d'audience (sendBeacon du site, sans jeton CSRF ni réponse lue) : configuration publique et collecte
  app.use('/api/stats', helmet.crossOriginResourcePolicy({ policy: 'cross-origin' }), statsPublicRouter);

  const api = express.Router();
  // Libellés modifiables (dictionnaire) : cache mémoire rafraîchi toutes les 30 s au plus, jamais bloquant
  api.use(contentCacheMiddleware);
  // Conversions fiables (lead, commande, candidature…) envoyées à la mesure d'audience après une réponse réussie
  api.use(serverEventsMiddleware);
  api.use(globalLimiter);
  api.use(csrfProtection);
  // #62 : conditions d'utilisation à (ré)accepter → aucune écriture côté API (hors connexion, compte et suppression)
  api.use(requireTermsForWrites);
  api.use('/auth', authRouter);
  api.use('/admin/organizations', adminOrganizationsRouter);
  api.use('/leads', leadsRouter);
  api.use('/notifications', notificationsRouter);
  api.use('/admin/crm', crmRouter);
  api.use('/consents', consentsRouter);
  api.use('/invitations', invitationsRouter);
  api.use('/admin/partners', adminPartnersRouter);
  api.use('/admin/settings', adminSettingsRouter);
  api.use('/admin/moderation', moderationRouter);
  api.use('/immo', immoRouter);
  api.use('/search', searchRouter);
  api.use('/favorites', favoritesRouter);
  api.use('/cabinet-projects', cabinetProjectsRouter);
  api.use('/transfer', transferRouter);
  api.use('/admin/transfer', adminTransferRouter);
  api.use('/files', filesRouter);
  api.use('/finance', financeRouter);
  api.use('/equip', revalidateOnWrite(RUBRIC_WRITE_TAGS.equip), equipRouter);
  api.use('/admin/equip', revalidateOnWrite(RUBRIC_WRITE_TAGS.equip), adminEquipRouter);
  api.use('/account/notification-preferences', notificationPreferencesRouter);
  api.use('/account/listings', listingRenewRouter);
  api.use('/account', accountRouter);
  api.use('/admin/verifications', adminVerificationsRouter);
  api.use('/cms', cmsRouter);
  api.use('/admin/cms', adminCmsRouter);
  api.use('/media', mediaRouter);
  api.use('/admin/media', adminMediaRouter);
  api.use('/credits', creditsRouter);
  api.use('/admin/credits', adminCreditsRouter);
  api.use('/chat', chatRouter);
  api.use('/admin/chat', adminChatRouter);
  api.use('/alerts', alertsRouter);
  api.use('/newsletter', newsletterRouter);
  api.use('/ads', adsRouter);
  api.use('/admin/ads', adminAdsRouter);
  api.use('/admin/team-notifications', adminTeamNotificationsRouter);
  api.use('/admin/promotions', adminPromotionsRouter);
  api.use('/promotions', promotionsRouter);
  api.use('/career', careerRouter);
  api.use('/campus', campusRouter);
  api.use('/admin/campus', revalidateOnWrite(RUBRIC_WRITE_TAGS.campus), adminCampusRouter);
  api.use('/admin/career', adminCareerRouter);
  api.use('/admin/demo-data', adminDemoRouter);
  api.use('/academy', revalidateOnWrite(RUBRIC_WRITE_TAGS.academy), academyRouter);
  api.use('/admin/academy', revalidateOnWrite(RUBRIC_WRITE_TAGS.academy), adminAcademyRouter);
  api.use('/lab', revalidateOnWrite(RUBRIC_WRITE_TAGS.lab), labRouter);
  api.use('/admin/lab', adminLabRouter);
  // Géo : quartiers (PostGIS) puis adresses et cartes (Google d'abord, bascule vers la carte Wisal) sur le même préfixe.
  // Admin : les réglages cartes (droit can_access_admin) passent avant les contours de quartiers (droit can_edit_content).
  api.use('/geo', geoRouter);
  api.use('/geo', geocodingRouter);
  api.use('/admin/geo', adminGeocodingRouter);
  api.use('/admin/geo', adminGeoRouter);
  api.use('/pros', revalidateOnWrite(RUBRIC_WRITE_TAGS.designbuild), prosRouter);
  api.use('/projects', projectsRouter);
  api.use('/inspirations', inspirationsRouter);
  api.use('/admin/designbuild', revalidateOnWrite(RUBRIC_WRITE_TAGS.designbuild), adminDesignBuildRouter);
  api.use('/supply', supplyRouter);
  api.use('/admin/supply', revalidateOnWrite(RUBRIC_WRITE_TAGS.supply), adminSupplyRouter);
  api.use('/payments', paymentsRouter);
  api.use('/admin/payments', adminPaymentsRouter);
  api.use('/seo', seoRouter);
  api.use('/admin/seo', adminSeoRouter);
  api.use('/tags', tagsRouter);
  api.use('/admin/tags', adminTagsRouter);
  api.use('/admin/crm-labels', adminCrmLabelsRouter);
  api.use('/taxonomy', taxonomyRouter);
  api.use('/admin/taxonomy', adminTaxonomyRouter);
  api.use('/admin/content', adminContentRouter);
  api.use('/admin/emails', adminEmailsRouter);
  api.use('/content', contentRouter);
  // Libellés et listes du site (dictionnaire) ; /admin/content = contenus des rubriques (autre module)
  api.use('/admin/dictionary', adminDictionaryRouter);
  api.use('/admin/images', adminImagesRouter);
  api.use('/admin/mediatheque', adminMediathequeRouter);
  api.use('/admin/visuels', adminVisuelsRouter);
  api.use('/admin/stockage', adminStockageRouter);
  api.use('/uploads', publicUploadsRouter);
  api.use('/admin/automations', adminAutomationsRouter);
  api.use('/admin/accounts', adminAccountsRouter);
  api.use('/admin/ops', adminOpsRouter);
  api.use('/admin/journal', adminJournalRouter);
  api.use('/site', siteRouter);
  api.use('/admin/stats', adminStatsRouter);
  api.use('/admin', adminRouter);
  app.use('/api', api);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
