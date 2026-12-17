import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose';
import { env } from '../../config/env.js';
import { AppError } from '../../shared/utils/AppError.js';

export type GoogleProfile = { sub: string; email: string; givenName?: string | undefined; familyName?: string | undefined };

const jwks = createRemoteJWKSet(new URL(env.GOOGLE_JWKS_URL));

/** Vérifie le jeton d'identité Google (signature, émetteur, audience = notre identifiant client, email vérifié). */
export async function verifyGoogleCredential(credential: string): Promise<GoogleProfile> {
  if (!env.GOOGLE_CLIENT_ID) throw new AppError(503, 'GOOGLE_DISABLED', 'La connexion Google n’est pas encore disponible.');
  try {
    const { payload } = await jwtVerify(credential, jwks, { issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: env.GOOGLE_CLIENT_ID });
    if (typeof payload.sub !== 'string' || typeof payload.email !== 'string' || payload.email_verified !== true) throw new Error('email non vérifié');
    return {
      sub: payload.sub,
      email: payload.email.toLowerCase(),
      givenName: typeof payload.given_name === 'string' ? payload.given_name : undefined,
      familyName: typeof payload.family_name === 'string' ? payload.family_name : undefined,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw AppError.badRequest('GOOGLE_INVALID', 'Connexion Google invalide. Réessayez.');
  }
}

const secret = new TextEncoder().encode(env.JWT_SECRET);

/** Profil Google en attente de complément (15 min), transmis au front puis renvoyé. */
export async function signGoogleSignup(p: GoogleProfile): Promise<string> {
  return new SignJWT({ purpose: 'google_signup', email: p.email, given: p.givenName ?? null, family: p.familyName ?? null })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(p.sub)
    .setIssuer('wisal')
    .setExpirationTime('15m')
    .sign(secret);
}

export async function verifyGoogleSignup(token: string): Promise<GoogleProfile> {
  try {
    const { payload } = await jwtVerify(token, secret, { issuer: 'wisal', algorithms: ['HS256'] });
    if (payload.purpose !== 'google_signup' || !payload.sub || typeof payload.email !== 'string') throw new Error();
    return { sub: payload.sub, email: payload.email, givenName: (payload.given as string) ?? undefined, familyName: (payload.family as string) ?? undefined };
  } catch {
    throw AppError.unauthorized('Inscription Google expirée. Recommencez.');
  }
}
