import { and, count, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, recoveryCodes, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateReferralCode, hashToken } from '../../shared/utils/crypto.js';
import { decryptSecret, encryptSecret, newTotpSecret, otpauthUri, verifyTotp } from '../../shared/utils/totp.js';
import { KEEP_VERSION } from '../organizations/organizations.practice.js';
import { audit } from '../audit/audit.service.js';

/** Étape 1 : secret généré (non actif tant qu'un premier code n'est pas validé). */
export async function setupTotp(db: Db, userId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw AppError.unauthorized();
  if (u.totpEnabledAt) throw AppError.conflict('MFA_ALREADY_ENABLED', 'La double authentification est déjà activée.');
  const secret = newTotpSecret();
  await db.update(users).set({ totpSecretEnc: encryptSecret(secret), totpLastCounter: null, ...KEEP_VERSION }).where(eq(users.id, userId));
  return { secret, otpauthUri: otpauthUri(secret, u.email) };
}

/** Plafond d'échecs du second facteur par compte (toutes adresses IP confondues) sur 15 minutes glissantes. */
export const MFA_MAX_FAILURES = 10;
const MFA_WINDOW_MS = 15 * 60 * 1000;

/**
 * Vérifie un code TOTP (anti-rejeu : un même code ne sert qu'une fois) ou un code de secours.
 * Échecs comptés par compte (journal d'audit) : au-delà de 10 en 15 minutes, refus même avec le bon code,
 * pour qu'un attaquant qui connaît le mot de passe et change d'adresse IP ne puisse pas essayer les codes en masse.
 * Mises à jour conditionnelles : deux requêtes simultanées ne peuvent pas utiliser le même code.
 */
export async function verifySecondFactor(db: DbOrTx, userId: string, code: string, ip?: string): Promise<boolean> {
  const [recent] = await db
    .select({ n: count() })
    .from(auditLogs)
    .where(and(eq(auditLogs.actorId, userId), eq(auditLogs.action, 'auth.mfa_failed'), gt(auditLogs.createdAt, new Date(Date.now() - MFA_WINDOW_MS))));
  if ((recent?.n ?? 0) >= MFA_MAX_FAILURES) {
    throw new AppError(429, 'MFA_LOCKED', 'Trop de codes erronés. Patientez 15 minutes avant de réessayer.');
  }
  const ok = await checkSecondFactor(db, userId, code);
  if (!ok) await audit(db, { actorId: userId, action: 'auth.mfa_failed', targetType: 'user', targetId: userId, ip });
  return ok;
}

async function checkSecondFactor(db: DbOrTx, userId: string, code: string): Promise<boolean> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u?.totpSecretEnc) return false;
  if (/^\d{6}$/.test(code)) {
    const counter = verifyTotp(decryptSecret(u.totpSecretEnc), code);
    if (counter === null) return false;
    const [used] = await db
      .update(users)
      .set({ totpLastCounter: counter, ...KEEP_VERSION })
      .where(and(eq(users.id, userId), or(isNull(users.totpLastCounter), lt(users.totpLastCounter, counter))))
      .returning({ id: users.id });
    return Boolean(used);
  }
  const normalized = code.replace(/[\s-]/g, '').toUpperCase();
  const [rc] = await db
    .update(recoveryCodes)
    .set({ usedAt: sql`now()` })
    .where(and(eq(recoveryCodes.userId, userId), eq(recoveryCodes.codeHash, hashToken(`recovery:${normalized}`)), isNull(recoveryCodes.usedAt)))
    .returning({ id: recoveryCodes.id });
  if (!rc) return false;
  await audit(db, { actorId: userId, action: 'mfa.recovery_code_used', targetType: 'user', targetId: userId });
  return true;
}

/** Étape 2 : le premier code valide active la double authentification ; 10 codes de secours affichés une seule fois. */
export async function enableTotp(db: Db, userId: string, code: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u?.totpSecretEnc) throw AppError.badRequest('MFA_NOT_SETUP', 'Commencez par configurer l’application d’authentification.');
  if (u.totpEnabledAt) throw AppError.conflict('MFA_ALREADY_ENABLED', 'La double authentification est déjà activée.');
  if (!(await verifySecondFactor(db, userId, code))) throw AppError.badRequest('MFA_INVALID', 'Code invalide.');
  const codes = Array.from({ length: 10 }, () => generateReferralCode() + generateReferralCode().slice(0, 2));
  await db.transaction(async (tx) => {
    await tx.update(users).set({ totpEnabledAt: new Date(), ...KEEP_VERSION }).where(eq(users.id, userId));
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    await tx.insert(recoveryCodes).values(codes.map((c) => ({ userId, codeHash: hashToken(`recovery:${c}`) })));
    await audit(tx, { actorId: userId, action: 'mfa.enabled', targetType: 'user', targetId: userId });
  });
  return { recoveryCodes: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) };
}

/** Réinitialisation par un super admin (téléphone perdu) : l'utilisateur devra reconfigurer. */
export async function resetTotp(db: Db, userId: string, actorId: string) {
  await db.transaction(async (tx) => {
    await tx.update(users).set({ totpSecretEnc: null, totpEnabledAt: null, totpLastCounter: null, ...KEEP_VERSION }).where(eq(users.id, userId));
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    await audit(tx, { actorId, action: 'mfa.reset', targetType: 'user', targetId: userId });
  });
}
