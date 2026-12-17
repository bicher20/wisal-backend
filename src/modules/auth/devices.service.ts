import { and, eq, gt } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { trustedDevices } from '../../db/schema.js';
import { generateToken, hashToken } from '../../shared/utils/crypto.js';
import { DEVICE_TTL_SEC } from './cookies.js';

export async function trustDevice(db: DbOrTx, userId: string, userAgent?: string): Promise<string> {
  const token = generateToken(32);
  await db.insert(trustedDevices).values({
    userId,
    tokenHash: hashToken(`device:${token}`),
    userAgent: userAgent?.slice(0, 400) ?? null,
    expiresAt: new Date(Date.now() + DEVICE_TTL_SEC * 1000),
  });
  return token;
}

export async function isTrustedDevice(db: DbOrTx, userId: string, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const [row] = await db
    .select({ id: trustedDevices.id })
    .from(trustedDevices)
    .where(and(eq(trustedDevices.userId, userId), eq(trustedDevices.tokenHash, hashToken(`device:${token}`)), gt(trustedDevices.expiresAt, new Date())));
  if (row) await db.update(trustedDevices).set({ lastSeenAt: new Date() }).where(eq(trustedDevices.id, row.id));
  return Boolean(row);
}

export async function forgetDevices(db: DbOrTx, userId: string): Promise<void> {
  await db.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
}
