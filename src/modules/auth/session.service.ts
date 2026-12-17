import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { jwtVerify, SignJWT } from 'jose';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { sessions, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateToken, hashToken } from '../../shared/utils/crypto.js';
import { audit } from '../audit/audit.service.js';
import { ACCESS_TTL_SEC, REFRESH_TTL_SEC } from './cookies.js';

const secret = new TextEncoder().encode(env.JWT_SECRET);
const ISSUER = 'wisal';

export type Tokens = { accessToken: string; refreshToken: string; sessionId: string };
type Ctx = { ip?: string | undefined; userAgent?: string | undefined };

async function signAccess(userId: string, sessionId: string, kind: 'customer' | 'staff'): Promise<string> {
  return new SignJWT({ sid: sessionId, kind })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_SEC}s`)
    .sign(secret);
}

export async function verifyAccess(token: string): Promise<{ userId: string; sessionId: string; kind: 'customer' | 'staff' }> {
  const { payload } = await jwtVerify(token, secret, { issuer: ISSUER, algorithms: ['HS256'] });
  if (!payload.sub || typeof payload.sid !== 'string') throw new Error('jeton incomplet');
  return { userId: payload.sub, sessionId: payload.sid, kind: payload.kind === 'staff' ? 'staff' : 'customer' };
}

export async function createSession(
  db: DbOrTx,
  user: { id: string; kind: 'customer' | 'staff' },
  ctx: Ctx,
  familyId: string = randomUUID(),
): Promise<Tokens> {
  const refreshToken = generateToken(48);
  const [row] = await db
    .insert(sessions)
    .values({
      userId: user.id,
      familyId,
      refreshTokenHash: hashToken(refreshToken),
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent?.slice(0, 400) ?? null,
      expiresAt: new Date(Date.now() + REFRESH_TTL_SEC * 1000),
    })
    .returning({ id: sessions.id });
  const sessionId = row!.id;
  return { accessToken: await signAccess(user.id, sessionId, user.kind), refreshToken, sessionId };
}

/**
 * Rotation du jeton de renouvellement. Réutilisation d'un ancien jeton = vol probable :
 * toute la famille de sessions est révoquée.
 */
export async function rotateSession(db: Db, refreshToken: string, ctx: Ctx): Promise<Tokens & { userId: string }> {
  const tokenHash = hashToken(refreshToken);
  const expired = () => AppError.unauthorized('Session expirée. Reconnectez-vous.');
  // La transaction renvoie un résultat au lieu de lever : une révocation pour réutilisation doit être validée (commit)
  const outcome = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ session: sessions, user: { id: users.id, kind: users.kind, status: users.status } })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.refreshTokenHash, tokenHash))
      .for('update');
    if (!row) return { kind: 'invalid' as const };
    const { session, user } = row;

    if (session.revokedAt) {
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.familyId, session.familyId), isNull(sessions.revokedAt)));
      await audit(tx, { actorId: user.id, action: 'auth.refresh_reuse_detected', targetType: 'session', targetId: session.id, ip: ctx.ip });
      return { kind: 'reuse' as const };
    }
    if (session.expiresAt < new Date() || user.status !== 'active') return { kind: 'invalid' as const };

    const next = await createSession(tx, user, ctx, session.familyId);
    await tx
      .update(sessions)
      .set({ revokedAt: new Date(), replacedById: next.sessionId, lastUsedAt: new Date() })
      .where(eq(sessions.id, session.id));
    return { kind: 'ok' as const, tokens: { ...next, userId: user.id } };
  });
  if (outcome.kind !== 'ok') throw expired();
  return outcome.tokens;
}

/** Vérifie qu'une session est toujours valide (révocation immédiate, compte désactivé). */
export async function isSessionActive(db: DbOrTx, sessionId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt), eq(users.status, 'active')));
  return Boolean(row);
}

export async function revokeSession(db: DbOrTx, sessionId: string): Promise<void> {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
}

export async function revokeSessionByRefresh(db: DbOrTx, refreshToken: string): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.refreshTokenHash, hashToken(refreshToken)), isNull(sessions.revokedAt)));
}

export async function revokeAllSessions(db: DbOrTx, userId: string): Promise<void> {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}
