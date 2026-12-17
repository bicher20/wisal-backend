import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';

/** Code OTP à 6 chiffres, générateur cryptographique. */
export function generateOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/** Jeton opaque (renouvellement de session, CSRF). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Empreinte HMAC-SHA256 avec un secret serveur : un vol de la base ne révèle ni OTP ni jetons. */
export function hashToken(value: string): string {
  return createHmac('sha256', env.TOKEN_PEPPER).update(value).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Code de parrainage lisible : 8 caractères sans ambiguïté (pas de 0/O, 1/I). */
export function generateReferralCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[randomInt(0, alphabet.length)];
  return out;
}
