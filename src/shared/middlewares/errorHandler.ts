import type { ErrorRequestHandler, RequestHandler } from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import { isProd } from '../../config/env.js';
import { errorMessage } from '../../modules/content/content.service.js';
import { panneBase, refusBase } from '../../db/panne.js';
import { AppError, indisponible } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { vmsg } from '../validation/zod-fr.js';

export const notFound: RequestHandler = (_req, _res, next) => {
  next(AppError.notFound('Route introuvable.'));
};

/** Texte affiché : celui rédigé par l'équipe dans l'admin (Messages d'erreur), sinon le texte du code. */
function shownMessage(err: AppError, acceptLanguage: string | undefined): string {
  try {
    return errorMessage(err.template, err.vars, acceptLanguage?.trim().toLowerCase().startsWith('ar') ? 'ar' : 'fr');
  } catch {
    return err.message;
  }
}

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ code: err.code, message: shownMessage(err, req.headers['accept-language']), details: err.details });
    return;
  }
  if (err instanceof ZodError) {
    // parcours-09 / admin-07 : messages en français (voir shared/validation/zod-fr.ts), champ concerné dans `details`
    // (tableau des erreurs : path, message, code) et `fields` ({ « chemin.du.champ » : premier message }).
    const fields: Record<string, string> = {};
    for (const i of err.issues) {
      const key = i.path.map(String).join('.');
      fields[key] ??= i.message;
    }
    const first = err.issues[0];
    const message =
      err.issues.length === 1 && first ? vmsg('Données invalides : {detail}', { detail: first.message }) : vmsg('Données invalides : {n} champs à corriger.', { n: Object.keys(fields).length });
    res.status(400).json({ code: 'VALIDATION_ERROR', message, details: err.issues.map((i) => ({ code: i.code, path: i.path, message: i.message })), fields });
    return;
  }
  if (err instanceof multer.MulterError) {
    // Le même message sert aux photos et aux documents : il indique les deux plafonds
    const e = AppError.badRequest('UPLOAD_ERROR', err.code === 'LIMIT_FILE_SIZE' ? 'Fichier trop lourd (10 Mo maximum pour une photo, 25 Mo pour un document).' : err.code === 'LIMIT_FILE_COUNT' ? 'Trop de fichiers en une fois (10 maximum).' : 'Envoi de fichier invalide.');
    res.status(400).json({ code: e.code, message: shownMessage(e, req.headers['accept-language']) });
    return;
  }
  // JSON mal formé envoyé par le client
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ code: 'INVALID_JSON', message: 'Corps de requête invalide.' });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Requête trop volumineuse.' });
    return;
  }
  // Autres refus d'Express lui-même (adresse mal encodée, jeu de caractères inconnu) : erreur du client, pas une panne (A06-13).
  // Seulement les siens (`expose`, ou URIError du routeur) : le 401 ou le 404 d'un service tiers reste une erreur interne.
  const status: unknown = err?.status;
  if ((err?.expose === true || err instanceof URIError) && typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ code: 'BAD_REQUEST', message: 'Requête invalide.' });
    return;
  }
  if (panneBase(err)) {
    logger.error({ err, reqId: req.id }, 'Base indisponible');
    const e = indisponible();
    res.status(e.status).json({ code: e.code, message: shownMessage(e, req.headers['accept-language']) });
    return;
  }
  const refus = refusBase(err);
  if (refus) {
    // Journalisé quand même : la validation de la route devrait l'avoir vu avant la base
    logger.warn({ err, reqId: req.id }, 'Donnée refusée par la base');
    const e = refus === 'valeur' ? AppError.badRequest('INVALID_VALUE', 'Une valeur envoyée n’est pas acceptée. Vérifiez votre saisie.') : AppError.conflict('LINKED_ITEM_MISSING', 'Un élément lié à cette demande n’existe pas ou plus. Rechargez la page.');
    res.status(e.status).json({ code: e.code, message: shownMessage(e, req.headers['accept-language']) });
    return;
  }
  logger.error({ err, reqId: req.id }, 'Erreur non gérée');
  res.status(500).json({
    code: 'INTERNAL_ERROR',
    message: 'Erreur interne. Réessayez plus tard.',
    ...(isProd ? {} : { details: String(err?.message ?? err) }),
  });
};
