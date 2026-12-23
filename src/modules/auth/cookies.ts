import type { CookieOptions, Response } from 'express';
import { env, isProd } from '../../config/env.js';

export const ACCESS_COOKIE = 'wisal_at';
export const REFRESH_COOKIE = 'wisal_rt';
export const CSRF_COOKIE = 'wisal_csrf';
export const DEVICE_COOKIE = 'wisal_dev';
export const CHALLENGE_COOKIE = 'wisal_lc';
export const DEVICE_TTL_SEC = 180 * 24 * 3600; // 180 jours

export const ACCESS_TTL_SEC = 15 * 60; // 15 min
export const REFRESH_TTL_SEC = 30 * 24 * 3600; // 30 jours

const base: CookieOptions = {
  secure: isProd,
  sameSite: 'lax',
  domain: env.COOKIE_DOMAIN,
};

export function setAuthCookies(res: Response, accessToken: string, refreshToken: string): void {
  // Le cookie vit plus longtemps que le jeton (15 min) : l'API voit un jeton expiré et répond « à renouveler », au lieu de prendre un client pour un visiteur
  res.cookie(ACCESS_COOKIE, accessToken, { ...base, httpOnly: true, path: '/', maxAge: REFRESH_TTL_SEC * 1000 });
  // Le jeton de renouvellement n'est envoyé qu'aux routes d'authentification
  res.cookie(REFRESH_COOKIE, refreshToken, { ...base, httpOnly: true, path: '/api/auth', maxAge: REFRESH_TTL_SEC * 1000 });
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE, { ...base, path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...base, path: '/api/auth' });
}

/** Cookie CSRF lisible par le front (pas httpOnly), renvoyé dans l'en-tête X-CSRF-Token. */
export function setCsrfCookie(res: Response, token: string): void {
  res.cookie(CSRF_COOKIE, token, { ...base, httpOnly: false, path: '/', maxAge: REFRESH_TTL_SEC * 1000 });
}

/** Appareil de confiance (évite le code email à chaque connexion depuis cet appareil). */
export function setDeviceCookie(res: Response, token: string): void {
  res.cookie(DEVICE_COOKIE, token, { ...base, httpOnly: true, path: '/api/auth', maxAge: DEVICE_TTL_SEC * 1000 });
}

/** Étape intermédiaire de connexion (10 minutes). */
export function setChallengeCookie(res: Response, token: string): void {
  res.cookie(CHALLENGE_COOKIE, token, { ...base, httpOnly: true, path: '/api/auth', maxAge: 10 * 60 * 1000 });
}

export function clearChallengeCookie(res: Response): void {
  res.clearCookie(CHALLENGE_COOKIE, { ...base, path: '/api/auth' });
}
