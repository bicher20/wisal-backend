import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Vérification d'un webhook Resend (signature Svix) :
 * contenu signé = « svix-id.svix-timestamp.corps brut », HMAC-SHA256 avec la clé (base64) qui suit « whsec_ ».
 * En-tête svix-signature : une ou plusieurs signatures « v1,<base64> » séparées par des espaces.
 * Horodatage à ± 5 minutes (anti-rejeu).
 */
export const WEBHOOK_TOLERANCE_S = 5 * 60;

export function signSvix(secret: string, id: string, timestamp: string, body: string): string {
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  return createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
}

export function verifySvix(secret: string, headers: { id?: string | undefined; timestamp?: string | undefined; signature?: string | undefined }, body: string, nowS = Math.floor(Date.now() / 1000)): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowS - Number(timestamp)) > WEBHOOK_TOLERANCE_S) return false;
  const expected = Buffer.from(signSvix(secret, id, timestamp, body));
  return signature
    .split(' ')
    .map((s) => s.split(',', 2))
    .some(([v, sig]) => {
      if (v !== 'v1' || !sig) return false;
      const got = Buffer.from(sig);
      return got.length === expected.length && timingSafeEqual(got, expected);
    });
}
