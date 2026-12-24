import type { RequestHandler } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { ACCESS_COOKIE } from '../../modules/auth/cookies.js';
import { verifyAccess } from '../../modules/auth/session.service.js';
import { termsRequired } from '../../modules/auth/terms.js';
import { getSetting } from '../../modules/settings/settings.service.js';
import { sessionUnavailable } from './auth.js';
import { AppError } from '../utils/AppError.js';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Chemins d'écriture toujours permis (relatifs à /api) : connexion et compte (dont l'acceptation des conditions,
 * la déconnexion, le changement de mot de passe) et la suppression du compte (droit à l'effacement, loi 09-08 :
 * jamais conditionné à l'acceptation de nouvelles conditions).
 */
const ALLOWED = [/^\/auth\//, /^\/account\/?$/, /^\/account\/password$/, /^\/account\/sessions\//];

/**
 * #62 (19/12/2026) : un client qui doit (ré)accepter les conditions d'utilisation ne peut rien écrire tant qu'il ne
 * l'a pas fait. Le blocage côté site (redirection vers /conditions/accepter) ne suffit pas : l'API refuse aussi
 * (403 TERMS_REQUIRED). Lecture, visiteurs sans session et équipe Wisal : non concernés.
 */
export const requireTermsForWrites: RequestHandler = async (req, _res, next) => {
  if (!WRITE_METHODS.has(req.method) || ALLOWED.some((r) => r.test(req.path))) return next();
  const token = req.cookies?.[ACCESS_COOKIE];
  if (typeof token !== 'string' || !token) return next();
  let userId: string;
  try {
    userId = (await verifyAccess(token)).userId;
  } catch {
    return next(); // jeton invalide ou expiré : la route décide (401 si elle exige une session)
  }
  try {
    const [u] = await db.select({ kind: users.kind, termsAcceptedAt: users.termsAcceptedAt, termsVersion: users.termsVersion }).from(users).where(eq(users.id, userId));
    if (u && termsRequired(u, await getSetting(db, 'legal.termsVersion'))) {
      return next(new AppError(403, 'TERMS_REQUIRED', 'Acceptez les conditions d’utilisation pour continuer.'));
    }
    next();
  } catch (err) {
    next(sessionUnavailable(err));
  }
};
