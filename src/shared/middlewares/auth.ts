import type { RequestHandler } from 'express';
import { errors } from 'jose';
import { db } from '../../db/client.js';
import { ACCESS_COOKIE } from '../../modules/auth/cookies.js';
import { getActiveSession, verifyAccess } from '../../modules/auth/session.service.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { requestContext } from '../utils/requestContext.js';

/**
 * Panne (base coupée) pendant la vérification : 503, l'accès reste refusé. Jamais 401, que le site et l'admin prennent pour une
 * fin de session : ils déconnecteraient une personne dont la session est bonne (S9).
 */
export function sessionUnavailable(err: unknown): AppError {
  logger.error({ err }, 'Session non vérifiée : service indisponible');
  return new AppError(503, 'SERVICE_UNAVAILABLE', 'Service momentanément indisponible. Réessayez dans quelques instants.');
}

/**
 * Exige une session valide. Le jeton d'accès est vérifié, puis la session en base :
 * une déconnexion ou un compte désactivé coupe l'accès immédiatement. 401 : jeton absent, faux, expiré ou session révoquée.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[ACCESS_COOKIE];
  if (typeof token !== 'string' || !token) return next(AppError.unauthorized());
  const claims = await verifyAccess(token).catch(() => null);
  if (!claims) return next(new AppError(401, 'TOKEN_EXPIRED', 'Session expirée.'));
  try {
    const session = await getActiveSession(db, claims.sessionId, claims.userId);
    if (!session) return next(AppError.unauthorized('Session expirée. Reconnectez-vous.'));
    req.auth = { userId: claims.userId, sessionId: claims.sessionId, kind: session.kind, mfa: session.mfa };
  } catch (err) {
    return next(sessionUnavailable(err));
  }
  requestContext.run({ userId: req.auth.userId, kind: req.auth.kind, mfa: req.auth.mfa }, next);
};

/**
 * Identifie l'utilisateur s'il est connecté, sans l'exiger (pages publiques personnalisées). Jeton authentique mais expiré :
 * 401 TOKEN_EXPIRED, le site renouvelle la session et recommence. Sinon un client connecté serait servi comme un visiteur
 * (panier vide, commande sans compte). Jeton absent ou illisible, session révoquée : visiteur.
 */
export const optionalAuth: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[ACCESS_COOKIE];
  if (typeof token !== 'string' || !token) return next();
  let claims: Awaited<ReturnType<typeof verifyAccess>> | undefined;
  try {
    claims = await verifyAccess(token);
  } catch (err) {
    // jose vérifie la signature avant la date : un jeton forgé n'arrive jamais ici comme « expiré »
    if (err instanceof errors.JWTExpired) return next(new AppError(401, 'TOKEN_EXPIRED', 'Session expirée.'));
  }
  try {
    const session = claims && (await getActiveSession(db, claims.sessionId, claims.userId));
    if (claims && session) req.auth = { userId: claims.userId, sessionId: claims.sessionId, kind: session.kind, mfa: session.mfa };
  } catch (err) {
    return next(sessionUnavailable(err));
  }
  if (req.auth) requestContext.run({ userId: req.auth.userId, kind: req.auth.kind, mfa: req.auth.mfa }, next);
  else next();
};
