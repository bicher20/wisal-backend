import type { Request, Response } from 'express';
import type { z } from 'zod';
import { db } from '../../db/client.js';
import { generateToken } from '../../shared/utils/crypto.js';
import * as service from './auth.service.js';
import { CHALLENGE_COOKIE, clearAuthCookies, clearChallengeCookie, DEVICE_COOKIE, REFRESH_COOKIE, setAuthCookies, setChallengeCookie, setCsrfCookie, setDeviceCookie } from './cookies.js';
import { signLoginChallenge, verifyLoginChallenge, markSessionMfa } from './session.service.js';
import { enableTotp, setupTotp } from '../mfa/mfa.service.js';
import { dureeUniforme } from './duree.js';
import type { refreshQuery } from './auth.schema.js';
import { signGoogleSignup, verifyGoogleCredential, verifyGoogleSignup } from './google.js';
import { REFRESH_RETRY_MS, RefreshAgain, renewedAlready, revokeAllSessions, revokeSession, revokeSessionByRefresh, rotateSession } from './session.service.js';
import { sessionUnavailable } from '../../shared/middlewares/auth.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';

const ctx = (req: Request) => ({ ip: req.ip, userAgent: req.get('user-agent') });

export async function csrf(_req: Request, res: Response) {
  const token = generateToken(24);
  setCsrfCookie(res, token);
  // `idempotency` : cette API accepte l'en-tête Idempotency-Key. Une version plus ancienne le refuse (CORS) : l'écran ne l'envoie que sur ce signe
  res.json({ csrfToken: token, idempotency: true });
}

export async function register(req: Request, res: Response) {
  res.status(202).json(await service.register(db, req.body, ctx(req)));
}

export async function resendVerification(req: Request, res: Response) {
  res.status(202).json(await dureeUniforme(() => service.resendVerification(db, req.body.email)));
}

export async function verifyEmail(req: Request, res: Response) {
  const { user, tokens, deviceToken } = await dureeUniforme(() => service.verifyEmail(db, req.body.email, req.body.code, ctx(req)), { succes: false });
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
  setDeviceCookie(res, deviceToken);
  res.json({ user: service.publicUser(user) });
}

export async function login(req: Request, res: Response) {
  const result = await service.login(db, req.body.email, req.body.password, { ...ctx(req), deviceToken: req.cookies?.[DEVICE_COOKIE] });
  if (result.kind === 'challenge') {
    setChallengeCookie(res, await signLoginChallenge(result.user, result.step));
    res.status(202).json({ step: result.step });
    return;
  }
  setAuthCookies(res, result.tokens.accessToken, result.tokens.refreshToken);
  res.json({ user: service.publicUser(result.user) });
}

/** Compte visé par le défi de connexion (cookie signé), ou undefined s'il est absent ou invalide (clé de limite de débit). */
export async function challengeUserId(req: Request): Promise<string | undefined> {
  const token = req.cookies?.[CHALLENGE_COOKIE];
  if (typeof token !== 'string' || !token) return undefined;
  return verifyLoginChallenge(token).then((c) => c.userId, () => undefined);
}

async function readChallenge(req: Request) {
  const token = req.cookies?.[CHALLENGE_COOKIE];
  if (typeof token !== 'string' || !token) throw AppError.unauthorized('Étape de connexion expirée. Recommencez.');
  try {
    return await verifyLoginChallenge(token);
  } catch {
    throw AppError.unauthorized('Étape de connexion expirée. Recommencez.');
  }
}

export async function loginVerify(req: Request, res: Response) {
  const challenge = await readChallenge(req);
  const { user, tokens, deviceToken } = await service.completeLogin(db, challenge, req.body.code, ctx(req));
  clearChallengeCookie(res);
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
  if (deviceToken) setDeviceCookie(res, deviceToken);
  res.json({ user: service.publicUser(user) });
}

export async function loginResend(req: Request, res: Response) {
  const challenge = await readChallenge(req);
  if (challenge.step !== 'email_otp') throw AppError.badRequest('NOT_EMAIL_STEP', 'Utilisez votre application d’authentification.');
  res.status(202).json(await service.resendLoginOtp(db, challenge.userId));
}

export async function loginCodeRequest(req: Request, res: Response) {
  res.status(202).json(await dureeUniforme(() => service.requestLoginCode(db, req.body.email, ctx(req))));
}

export async function loginCodeVerify(req: Request, res: Response) {
  const result = await dureeUniforme(() => service.verifyLoginCode(db, req.body.email, req.body.code, ctx(req)), { succes: false });
  if (result.kind === 'challenge') {
    // Équipe Wisal : la double authentification reste obligatoire (même étape que /login → /login/verify)
    setChallengeCookie(res, await signLoginChallenge(result.user, result.step));
    res.status(202).json({ step: result.step });
    return;
  }
  setAuthCookies(res, result.tokens.accessToken, result.tokens.refreshToken);
  setDeviceCookie(res, result.deviceToken);
  res.json({ user: service.publicUser(result.user) });
}

export async function mfaSetup(req: Request, res: Response) {
  res.json(await setupTotp(db, req.auth!.userId));
}

export async function mfaEnable(req: Request, res: Response) {
  const result = await enableTotp(db, req.auth!.userId, req.body.code);
  // La session courante a prouvé le second facteur
  await markSessionMfa(db, req.auth!.sessionId);
  res.json(result);
}

export async function refresh(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE];
  try {
    if (typeof token !== 'string' || !token) throw AppError.unauthorized('Session expirée. Reconnectez-vous.');
    // `reprise` : le navigateur recommence après un renouvellement croisé, avec ses cookies du moment
    const second = (req.validatedQuery as z.infer<typeof refreshQuery>).reprise !== undefined;
    if (second && (await renewedAlready(db, token, ctx(req)))) return void res.json({ ok: true });
    const tokens = await rotateSession(db, token, ctx(req), !second);
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof RefreshAgain) {
      await new Promise((ok) => setTimeout(ok, REFRESH_RETRY_MS));
      // 307 : même méthode et mêmes en-têtes, mais les cookies sont relus par le navigateur ; ni le site ni l'admin n'ont à changer
      return void res.redirect(307, 'refresh?reprise=1');
    }
    // Session finie : cookies effacés, le visiteur continue sans jeton expiré. Panne : gardés, la session est peut-être bonne
    if (!(err instanceof AppError)) throw sessionUnavailable(err);
    if (err.status === 401) clearAuthCookies(res);
    throw err;
  }
}

export async function logout(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE];
  // Effacés d'abord : base coupée, la réponse est 503 (session pas encore fermée côté serveur), mais ce navigateur est déconnecté (T4)
  clearAuthCookies(res);
  if (typeof token === 'string' && token) await revokeSessionByRefresh(db, token);
  if (req.auth) await revokeSession(db, req.auth.sessionId);
  res.status(204).end();
}

export async function logoutAll(req: Request, res: Response) {
  await revokeAllSessions(db, req.auth!.userId);
  await audit(db, { actorId: req.auth!.userId, action: 'auth.logout_all', ip: req.ip });
  clearAuthCookies(res);
  res.status(204).end();
}

export async function forgotPassword(req: Request, res: Response) {
  res.status(202).json(await dureeUniforme(() => service.forgotPassword(db, req.body.email)));
}

export async function resetPassword(req: Request, res: Response) {
  res.json(await dureeUniforme(() => service.resetPassword(db, req.body.email, req.body.code, req.body.password, ctx(req)), { succes: false }));
}

export async function me(req: Request, res: Response) {
  res.json(await service.getProfile(db, req.auth!.userId));
}

export async function acceptTerms(req: Request, res: Response) {
  res.json(await service.acceptTerms(db, req.auth!.userId, req.ip));
}

export async function google(req: Request, res: Response) {
  const profile = await verifyGoogleCredential(req.body.credential);
  const result = await service.loginWithGoogle(db, profile, ctx(req));
  if (result.kind === 'complete_profile') {
    res.status(202).json({ step: 'complete_profile', token: await signGoogleSignup(profile), profile: { email: profile.email, firstName: service.nameFromGoogle(profile.givenName), lastName: service.nameFromGoogle(profile.familyName) } });
    return;
  }
  setAuthCookies(res, result.tokens.accessToken, result.tokens.refreshToken);
  setDeviceCookie(res, result.deviceToken);
  res.json({ user: service.publicUser(result.user) });
}

export async function googleComplete(req: Request, res: Response) {
  const { token, ...rest } = req.body;
  const profile = await verifyGoogleSignup(token);
  const { user, tokens, deviceToken } = await service.completeGoogleSignup(db, profile, rest, ctx(req));
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
  setDeviceCookie(res, deviceToken);
  res.status(201).json({ user: service.publicUser(user) });
}
