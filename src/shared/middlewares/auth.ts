import type { RequestHandler } from 'express';
import { db } from '../../db/client.js';
import { ACCESS_COOKIE } from '../../modules/auth/cookies.js';
import { isSessionActive, verifyAccess } from '../../modules/auth/session.service.js';
import { AppError } from '../utils/AppError.js';

/**
 * Exige une session valide. Le jeton d'accès est vérifié, puis la session en base :
 * une déconnexion ou un compte désactivé coupe l'accès immédiatement.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[ACCESS_COOKIE];
  if (typeof token !== 'string' || !token) return next(AppError.unauthorized());
  try {
    const claims = await verifyAccess(token);
    if (!(await isSessionActive(db, claims.sessionId, claims.userId))) return next(AppError.unauthorized('Session expirée. Reconnectez-vous.'));
    req.auth = claims;
    next();
  } catch {
    next(new AppError(401, 'TOKEN_EXPIRED', 'Session expirée.'));
  }
};

/** Identifie l'utilisateur s'il est connecté, sans l'exiger (pages publiques personnalisées). */
export const optionalAuth: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[ACCESS_COOKIE];
  if (typeof token !== 'string' || !token) return next();
  try {
    const claims = await verifyAccess(token);
    if (await isSessionActive(db, claims.sessionId, claims.userId)) req.auth = claims;
  } catch {
    /* visiteur anonyme */
  }
  next();
};
