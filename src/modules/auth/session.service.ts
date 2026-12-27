import { createHmac, randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { jwtVerify, SignJWT } from 'jose';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, sessions, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateToken, hashToken, safeEqual } from '../../shared/utils/crypto.js';
import { audit } from '../audit/audit.service.js';
import { ACCESS_TTL_SEC, REFRESH_TTL_SEC } from './cookies.js';

const secret = new TextEncoder().encode(env.JWT_SECRET);
const ISSUER = 'wisal';

export type Tokens = { accessToken: string; refreshToken: string; sessionId: string };
type Ctx = { ip?: string | undefined; userAgent?: string | undefined };

/** Un jeton tout juste remplacé reste accepté ce temps-là : la réponse a pu se perdre (délai, onglet fermé, coupure). */
export const REFRESH_GRACE_SEC = 30;
/** Attente avant de faire recommencer un renouvellement croisé : la réponse de l'autre onglet a le temps d'arriver au navigateur. */
export const REFRESH_RETRY_MS = 500;
/** Réponses perdues admises par connexion sur 24 h. Au-delà : un voleur suit peut-être la session à chaque renouvellement (B5, E1). */
export const REFRESH_REPLAYS_PER_DAY = 3;

const storedAgent = (ctx: Ctx) => ctx.userAgent?.slice(0, 400) ?? null;

/**
 * Jeton de renouvellement de la session `sessionId`, déduit du jeton qu'elle remplace et du secret du serveur : si la
 * réponse se perd, le même jeton peut être rendu une seconde fois sans être conservé et sans ouvrir une autre session.
 */
const successorToken = (previous: string, sessionId: string) => createHmac('sha256', env.JWT_SECRET).update(`refresh:${sessionId}:${previous}`).digest('base64url');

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
  mfaVerifiedAt: Date | null = null,
  replaces?: string,
): Promise<Tokens> {
  // Ouverture : une désactivation simultanée attend, ou est déjà visible ici. Sinon la session revivrait à la réactivation du compte
  if (!replaces && (await lockUser(db, user.id))?.status !== 'active') throw AppError.unauthorized('Session expirée. Reconnectez-vous.');
  const id = randomUUID();
  const refreshToken = replaces ? successorToken(replaces, id) : generateToken(48);
  const [row] = await db
    .insert(sessions)
    .values({
      id,
      userId: user.id,
      familyId,
      refreshTokenHash: hashToken(refreshToken),
      ip: ctx.ip ?? null,
      userAgent: storedAgent(ctx),
      expiresAt: new Date(Date.now() + REFRESH_TTL_SEC * 1000),
      mfaVerifiedAt,
    })
    .returning({ id: sessions.id });
  const sessionId = row!.id;
  return { accessToken: await signAccess(user.id, sessionId, user.kind), refreshToken, sessionId };
}

/**
 * Session d'un jeton de renouvellement, sous verrou : le compte d'abord, puis la session, dans cet ordre partout. Une
 * révocation attend donc un renouvellement en cours et voit la session qu'il vient de créer (B5, E9).
 */
async function lockByToken(tx: DbOrTx, tokenHash: string) {
  const [found] = await tx.select({ userId: sessions.userId }).from(sessions).where(eq(sessions.refreshTokenHash, tokenHash));
  const user = found && (await lockUser(tx, found.userId));
  if (!user) return null;
  const [session] = await tx.select().from(sessions).where(eq(sessions.refreshTokenHash, tokenHash)).for('update');
  return session ? { session, user } : null;
}

// rien-en-dur: mode de verrou PostgreSQL, jamais affiché
const lockUser = async (tx: DbOrTx, userId: string) => (await tx.select({ id: users.id, kind: users.kind, status: users.status }).from(users).where(eq(users.id, userId)).for('no key update'))[0];

/**
 * Renouvellements croisés du site et de l'admin (deux origines, mêmes cookies, pas de verrou commun) : le second présente le jeton que le
 * premier vient de remplacer. À ce premier essai, AUCUN jeton n'est rendu : la réponse demande de recommencer, et le navigateur renvoie alors
 * ses cookies du moment, donc le jeton neuf (`renewedAlready`). Qui n'a que l'ancien (voleur, réponse perdue) le présente encore : il est
 * compté et limité par `replayed`, comme avant.
 */
export class RefreshAgain extends Error {}

/** Session ouverte par un renouvellement il y a moins de 30 s et toujours bonne : rien à renouveler, et aucun jeton n'est rendu. */
export async function renewedAlready(db: Db, refreshToken: string, ctx: Ctx): Promise<boolean> {
  const [s] = await db
    .select({ createdAt: sessions.createdAt, userAgent: sessions.userAgent })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.refreshTokenHash, hashToken(refreshToken)), isNull(sessions.revokedAt), eq(users.status, 'active')));
  return Boolean(s && Date.now() - s.createdAt.getTime() <= REFRESH_GRACE_SEC * 1000 && s.userAgent === storedAgent(ctx));
}

/**
 * Rotation du jeton de renouvellement. Réutilisation d'un ancien jeton = vol probable :
 * toute la famille de sessions est révoquée. Seule exception : voir `replayed`.
 */
export async function rotateSession(db: Db, refreshToken: string, ctx: Ctx, firstTry = false): Promise<Tokens & { userId: string }> {
  const tokenHash = hashToken(refreshToken);
  const expired = () => AppError.unauthorized('Session expirée. Reconnectez-vous.');
  // La transaction renvoie un résultat au lieu de lever : une révocation pour réutilisation doit être validée (commit)
  const outcome = await db.transaction(async (tx) => {
    const row = await lockByToken(tx, tokenHash);
    if (!row) return { kind: 'invalid' as const };
    const { session, user } = row;

    if (session.revokedAt) {
      const again = await replayed(tx, session, user, refreshToken, ctx, firstTry);
      if (again === 'retry') return { kind: 'retry' as const };
      if (again) return { kind: 'ok' as const, tokens: { ...again, userId: user.id } };
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.familyId, session.familyId), isNull(sessions.revokedAt)));
      await audit(tx, { actorId: user.id, action: 'auth.refresh_reuse_detected', targetType: 'session', targetId: session.id, ip: ctx.ip });
      return { kind: 'reuse' as const };
    }
    if (session.expiresAt < new Date() || user.status !== 'active') return { kind: 'invalid' as const };

    const next = await createSession(tx, user, ctx, session.familyId, session.mfaVerifiedAt, refreshToken);
    await tx
      .update(sessions)
      .set({ revokedAt: new Date(), replacedById: next.sessionId, lastUsedAt: new Date() })
      .where(eq(sessions.id, session.id));
    return { kind: 'ok' as const, tokens: { ...next, userId: user.id } };
  });
  if (outcome.kind === 'retry') throw new RefreshAgain();
  if (outcome.kind !== 'ok') throw expired();
  return outcome.tokens;
}

/**
 * Jeton remplacé il y a moins de 30 secondes, par le même navigateur, et dont le remplaçant n'a encore jamais servi à un
 * renouvellement ni été révoqué : la réponse s'est perdue, le même remplaçant est rendu. Aucune session n'est créée.
 * Dans tous les autres cas (déconnexion, compte désactivé, remplaçant déjà utilisé, délai passé, trop de rejeux) : null.
 * Rejeux comptés dans le journal d'audit, par connexion et par renouvellement : plusieurs requêtes simultanées pour un même
 * renouvellement (admin actuel) n'en font qu'un.
 */
async function replayed(tx: DbOrTx, session: typeof sessions.$inferSelect, user: { id: string; kind: 'customer' | 'staff'; status: string }, refreshToken: string, ctx: Ctx, firstTry: boolean): Promise<Tokens | 'retry' | null> {
  if (!session.replacedById || !session.revokedAt || user.status !== 'active') return null;
  if (Date.now() - session.revokedAt.getTime() > REFRESH_GRACE_SEC * 1000) return null;
  const [next] = await tx.select().from(sessions).where(eq(sessions.id, session.replacedById)).for('update');
  if (!next || next.revokedAt || next.expiresAt < new Date() || next.userAgent !== storedAgent(ctx)) return null;
  const token = successorToken(refreshToken, next.id);
  if (!safeEqual(hashToken(token), next.refreshTokenHash)) return null;
  if (firstTry) return 'retry';
  const seen = await tx
    .selectDistinct({ id: sql<string>`${auditLogs.meta}->>'sessionId'` })
    .from(auditLogs)
    .where(and(eq(auditLogs.targetType, 'session_family'), eq(auditLogs.targetId, next.familyId), eq(auditLogs.action, 'auth.refresh_replayed'), gt(auditLogs.createdAt, new Date(Date.now() - 24 * 3600_000))));
  if (!seen.some((x) => x.id === next.id)) {
    const trace = { actorId: user.id, targetType: 'session_family', targetId: next.familyId, meta: { sessionId: next.id }, ip: ctx.ip };
    if (seen.length >= REFRESH_REPLAYS_PER_DAY) {
      await audit(tx, { ...trace, action: 'auth.refresh_replay_limit' });
      return null;
    }
    await audit(tx, { ...trace, action: 'auth.refresh_replayed' });
  }
  return { accessToken: await signAccess(user.id, next.id, user.kind), refreshToken: token, sessionId: next.id };
}

/**
 * Session toujours valide ? (révocation immédiate, compte désactivé). Le type de compte et l'état
 * de la double authentification sont lus en base, jamais dans le jeton.
 */
export async function getActiveSession(db: DbOrTx, sessionId: string, userId: string): Promise<{ kind: 'customer' | 'staff'; mfa: boolean } | null> {
  const [row] = await db
    .select({ kind: users.kind, mfaVerifiedAt: sessions.mfaVerifiedAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt), eq(users.status, 'active')));
  return row ? { kind: row.kind, mfa: Boolean(row.mfaVerifiedAt) } : null;
}

export async function markSessionMfa(db: DbOrTx, sessionId: string): Promise<void> {
  await db.update(sessions).set({ mfaVerifiedAt: new Date() }).where(eq(sessions.id, sessionId));
}

// ---------------------------------------------------------------- Étape intermédiaire de connexion (code email ou TOTP)

export type LoginStep = 'email_otp' | 'totp';

/** Empreinte du mot de passe avec lequel l'étape a commencé : changé depuis, l'étape ne vaut plus rien. */
export const passwordMark = (passwordHash: string) => hashToken(`login_challenge:${passwordHash}`).slice(0, 32);

export async function signLoginChallenge(user: { id: string; passwordHash: string }, step: LoginStep): Promise<string> {
  return new SignJWT({ purpose: 'login_challenge', step, pwd: passwordMark(user.passwordHash) })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(secret);
}

export async function verifyLoginChallenge(token: string): Promise<{ userId: string; step: LoginStep; passwordMark: string }> {
  const { payload } = await jwtVerify(token, secret, { issuer: ISSUER, algorithms: ['HS256'] });
  if (payload.purpose !== 'login_challenge' || !payload.sub || (payload.step !== 'email_otp' && payload.step !== 'totp') || typeof payload.pwd !== 'string') throw new Error('défi invalide');
  return { userId: payload.sub, step: payload.step, passwordMark: payload.pwd };
}

export async function revokeSession(db: DbOrTx, sessionId: string): Promise<void> {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
}

/** Déconnexion : toute la famille du jeton. Son remplaçant peut exister sans que le navigateur l'ait reçu. */
export async function revokeSessionByRefresh(db: DbOrTx, refreshToken: string): Promise<void> {
  await db.transaction(async (tx) => {
    const row = await lockByToken(tx, hashToken(refreshToken));
    if (row) await revokeFamily(tx, row.session.userId, row.session.familyId);
  });
}

/** Révoque une connexion entière : la session en cours et celles qui l'ont remplacée. */
export async function revokeFamily(db: DbOrTx, userId: string, familyId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
  });
}

export async function revokeAllSessions(db: DbOrTx, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  });
}
