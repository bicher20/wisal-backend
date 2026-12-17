import type { Request, Response } from 'express';
import { db } from '../../db/client.js';
import { generateToken } from '../../shared/utils/crypto.js';
import * as service from './auth.service.js';
import { clearAuthCookies, REFRESH_COOKIE, setAuthCookies, setCsrfCookie } from './cookies.js';
import { revokeAllSessions, revokeSession, revokeSessionByRefresh, rotateSession } from './session.service.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';

const ctx = (req: Request) => ({ ip: req.ip, userAgent: req.get('user-agent') });

export async function csrf(_req: Request, res: Response) {
  const token = generateToken(24);
  setCsrfCookie(res, token);
  res.json({ csrfToken: token });
}

export async function register(req: Request, res: Response) {
  res.status(202).json(await service.register(db, req.body, ctx(req)));
}

export async function resendVerification(req: Request, res: Response) {
  res.status(202).json(await service.resendVerification(db, req.body.email));
}

export async function verifyEmail(req: Request, res: Response) {
  const { user, tokens } = await service.verifyEmail(db, req.body.email, req.body.code, ctx(req));
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
  res.json({ user: service.publicUser(user) });
}

export async function login(req: Request, res: Response) {
  const { user, tokens } = await service.login(db, req.body.email, req.body.password, ctx(req));
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
  res.json({ user: service.publicUser(user) });
}

export async function refresh(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (typeof token !== 'string' || !token) throw AppError.unauthorized('Session expirée. Reconnectez-vous.');
  try {
    const tokens = await rotateSession(db, token, ctx(req));
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
    res.json({ ok: true });
  } catch (err) {
    clearAuthCookies(res);
    throw err;
  }
}

export async function logout(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (typeof token === 'string' && token) await revokeSessionByRefresh(db, token);
  if (req.auth) await revokeSession(db, req.auth.sessionId);
  clearAuthCookies(res);
  res.status(204).end();
}

export async function logoutAll(req: Request, res: Response) {
  await revokeAllSessions(db, req.auth!.userId);
  await audit(db, { actorId: req.auth!.userId, action: 'auth.logout_all', ip: req.ip });
  clearAuthCookies(res);
  res.status(204).end();
}

export async function forgotPassword(req: Request, res: Response) {
  res.status(202).json(await service.forgotPassword(db, req.body.email));
}

export async function resetPassword(req: Request, res: Response) {
  res.json(await service.resetPassword(db, req.body.email, req.body.code, req.body.password, ctx(req)));
}

export async function me(req: Request, res: Response) {
  res.json(await service.getProfile(db, req.auth!.userId));
}
