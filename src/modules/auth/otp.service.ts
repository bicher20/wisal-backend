import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { otpCodes } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateOtp, hashToken, safeEqual } from '../../shared/utils/crypto.js';

type Purpose = 'verify_email' | 'reset_password' | 'login' | 'login_code';

export const OTP_TTL_MIN = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SEC = 60;

/** Crée un code (les précédents du même usage sont invalidés). Retourne le code en clair, à envoyer par email uniquement. */
export async function issueOtp(db: DbOrTx, userId: string, purpose: Purpose): Promise<string> {
  const [last] = await db
    .select({ createdAt: otpCodes.createdAt, consumedAt: otpCodes.consumedAt })
    .from(otpCodes)
    .where(and(eq(otpCodes.userId, userId), eq(otpCodes.purpose, purpose)))
    .orderBy(desc(otpCodes.createdAt))
    .limit(1);
  // Délai anti-spam seulement si le dernier code est encore utilisable : un code déjà utilisé ne doit pas bloquer l'envoi d'un nouveau
  if (last && !last.consumedAt && Date.now() - last.createdAt.getTime() < OTP_RESEND_COOLDOWN_SEC * 1000) {
    throw AppError.tooMany(`Patientez ${OTP_RESEND_COOLDOWN_SEC} secondes avant de demander un nouveau code.`);
  }
  await db
    .update(otpCodes)
    .set({ consumedAt: new Date() })
    .where(and(eq(otpCodes.userId, userId), eq(otpCodes.purpose, purpose), isNull(otpCodes.consumedAt)));

  const code = generateOtp();
  await db.insert(otpCodes).values({
    userId,
    purpose,
    codeHash: hashToken(`${purpose}:${userId}:${code}`),
    expiresAt: new Date(Date.now() + OTP_TTL_MIN * 60 * 1000),
  });
  return code;
}

/** Vérifie et consomme un code. Usage unique, expiration courte, essais limités. */
export async function consumeOtp(db: DbOrTx, userId: string, purpose: Purpose, code: string): Promise<void> {
  const invalid = AppError.badRequest('OTP_INVALID', 'Code invalide ou expiré.');
  const [otp] = await db
    .select()
    .from(otpCodes)
    .where(and(eq(otpCodes.userId, userId), eq(otpCodes.purpose, purpose), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, new Date())))
    .orderBy(desc(otpCodes.createdAt))
    .limit(1);
  if (!otp) throw invalid;
  if (otp.attempts >= OTP_MAX_ATTEMPTS) {
    throw AppError.badRequest('OTP_LOCKED', 'Trop d’essais. Demandez un nouveau code.');
  }
  const ok = safeEqual(otp.codeHash, hashToken(`${purpose}:${userId}:${code}`));
  if (!ok) {
    await db.update(otpCodes).set({ attempts: otp.attempts + 1 }).where(eq(otpCodes.id, otp.id));
    throw invalid;
  }
  await db.update(otpCodes).set({ consumedAt: new Date() }).where(eq(otpCodes.id, otp.id));
}
