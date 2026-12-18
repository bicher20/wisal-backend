import { createHmac } from 'node:crypto';
import { env } from '../../config/env.js';
import { safeEqual } from '../../shared/utils/crypto.js';

/**
 * Désinscription en un clic (RFC 8058) : jeton signé = adresse encodée + HMAC (clé dérivée de TOKEN_PEPPER).
 * Sans expiration (un lien d'un vieil e-mail doit encore marcher) ; il ne permet que de se désinscrire.
 */
const sign = (email: string) => createHmac('sha256', env.TOKEN_PEPPER).update(`wisal-unsubscribe:${email}`).digest('base64url').slice(0, 32);

export function unsubscribeToken(email: string): string {
  const addr = email.trim().toLowerCase();
  return `${Buffer.from(addr).toString('base64url')}.${sign(addr)}`;
}

export function verifyUnsubscribeToken(token: string): string | null {
  const [enc, sig] = token.split('.');
  if (!enc || !sig) return null;
  let addr: string;
  try {
    addr = Buffer.from(enc, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!addr.includes('@') || addr.length > 320) return null;
  return safeEqual(sig, sign(addr)) ? addr : null;
}

const apiBase = () => (env.API_PUBLIC_URL ?? `http://localhost:${env.PORT}`).replace(/\/$/, '');
export const unsubscribeLink = (email: string) => `${apiBase()}/api/emails/unsubscribe?t=${unsubscribeToken(email)}`;
