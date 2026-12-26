import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { otpCodes } from '../../db/schema.js';
import { CODE_VALIDITE_MIN } from '../../shared/email/policy.js';
import { repriseEnvoi } from '../../shared/envoi-contexte.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateOtp, hashToken, safeEqual } from '../../shared/utils/crypto.js';
import { fmt } from '../../shared/utils/message.js';

export type Purpose = 'verify_email' | 'reset_password' | 'login' | 'login_code';

export const OTP_TTL_MIN = CODE_VALIDITE_MIN;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SEC = 60;
/**
 * Plafond d'essais ratés par compte et par usage sur 24 h glissantes, tous codes confondus.
 * Sans lui, un attaquant qui change d'adresse IP à chaque requête redemande un code toutes les minutes
 * (5 essais chacun) : ~7 000 essais par jour sur un code à 6 chiffres, soit ~0,7 % de chances par jour
 * de prendre le compte via « mot de passe oublié ». Avec 20 essais par jour : 0,002 %.
 */
export const OTP_MAX_FAILED_PER_DAY = 20;

/** Crée un code (les précédents du même usage sont invalidés). Retourne le code en clair, à envoyer par email uniquement. */
export async function issueOtp(db: DbOrTx, userId: string, purpose: Purpose): Promise<string> {
  const [last] = await db
    .select({ createdAt: otpCodes.createdAt, consumedAt: otpCodes.consumedAt })
    .from(otpCodes)
    .where(and(eq(otpCodes.userId, userId), eq(otpCodes.purpose, purpose)))
    .orderBy(desc(otpCodes.createdAt))
    .limit(1);
  // Délai anti-spam seulement si le dernier code est encore utilisable : un code déjà utilisé ne doit pas bloquer l'envoi d'un nouveau
  if (!repriseEnvoi() && last && !last.consumedAt && Date.now() - last.createdAt.getTime() < OTP_RESEND_COOLDOWN_SEC * 1000) {
    throw AppError.tooMany(fmt('Patientez {secondes} secondes avant de demander un nouveau code.', { secondes: OTP_RESEND_COOLDOWN_SEC }));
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

/** Essais ratés de cet usage sur 24 h glissantes, tous codes confondus. */
async function failedToday(db: DbOrTx, userId: string, purpose: Purpose): Promise<number> {
  const [failed] = await db
    .select({ n: sql<number>`coalesce(sum(${otpCodes.attempts}), 0)::int` })
    .from(otpCodes)
    .where(and(eq(otpCodes.userId, userId), eq(otpCodes.purpose, purpose), gt(otpCodes.createdAt, new Date(Date.now() - 24 * 3600 * 1000))));
  return failed?.n ?? 0;
}

/** Plafond quotidien atteint : tout code de cet usage serait refusé. */
export const otpBlocked = async (db: DbOrTx, userId: string, purpose: Purpose) => (await failedToday(db, userId, purpose)) >= OTP_MAX_FAILED_PER_DAY;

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
  if (await otpBlocked(db, userId, purpose)) {
    throw new AppError(429, 'OTP_LOCKED', 'Trop d’essais aujourd’hui pour ce code. Réessayez demain ou contactez l’équipe Wisal.');
  }
  // Essai réservé AVANT la comparaison, de façon atomique : des requêtes simultanées ne peuvent pas dépasser 5 essais par code
  const [reserved] = await db
    .update(otpCodes)
    .set({ attempts: sql`${otpCodes.attempts} + 1` })
    .where(and(eq(otpCodes.id, otp.id), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, new Date()), sql`${otpCodes.attempts} < ${OTP_MAX_ATTEMPTS}`))
    .returning({ id: otpCodes.id });
  if (!reserved) {
    throw AppError.badRequest('OTP_LOCKED', 'Trop d’essais. Demandez un nouveau code.');
  }
  const ok = safeEqual(otp.codeHash, hashToken(`${purpose}:${userId}:${code}`));
  if (!ok) throw invalid;
  // Usage unique, atomique : deux requêtes simultanées avec le bon code n'ouvrent pas deux sessions.
  // L'essai réussi n'est pas compté dans le plafond quotidien.
  const [consumed] = await db
    .update(otpCodes)
    .set({ consumedAt: new Date(), attempts: sql`${otpCodes.attempts} - 1` })
    .where(and(eq(otpCodes.id, otp.id), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, new Date())))
    .returning({ id: otpCodes.id });
  if (!consumed) throw invalid;
}
