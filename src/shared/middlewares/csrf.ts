import type { RequestHandler } from 'express';
import { AppError } from '../utils/AppError.js';
import { safeEqual } from '../utils/crypto.js';
import { CSRF_COOKIE } from '../../modules/auth/cookies.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Double soumission : le cookie `wisal_csrf` (lisible par le front) doit être renvoyé
 * dans l'en-tête `X-CSRF-Token` pour toute requête qui modifie des données.
 * Complète SameSite=Lax et la liste blanche CORS.
 */
export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();
  const cookie = req.cookies?.[CSRF_COOKIE];
  const header = req.get('x-csrf-token');
  if (typeof cookie !== 'string' || !header || !safeEqual(cookie, header)) {
    return next(new AppError(403, 'CSRF_INVALID', 'Jeton de sécurité manquant ou invalide. Rechargez la page.'));
  }
  next();
};
