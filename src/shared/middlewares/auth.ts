import type { RequestHandler } from 'express';
import { db } from '../../db/client.js';
import { ACCESS_COOKIE } from '../../modules/auth/cookies.js';
import { getActiveSession, verifyAccess } from '../../modules/auth/session.service.js';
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
    const session = await getActiveSession(db, claims.sessionId, claims.userId);
    if (!session) return next(AppError.unauthorized('Session expirée. Reconnectez-vous.'));
    req.auth = { userId: claims.userId, sessionId: claims.sessionId, kind: session.kind, mfa: session.mfa };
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
    const session = await getActiveSession(db, claims.sessionId, claims.userId);
    if (session) req.auth = { userId: claims.userId, sessionId: claims.sessionId, kind: session.kind, mfa: session.mfa };
  } catch {
    /* visiteur anonyme */
  }
  next();
};
