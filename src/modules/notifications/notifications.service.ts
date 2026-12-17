import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { notifications } from '../../db/schema.js';

export type NewNotification = { userId: string; type: string; title: string; body?: string; link?: string };

export async function notify(db: DbOrTx, items: NewNotification | NewNotification[]): Promise<void> {
  const list = Array.isArray(items) ? items : [items];
  if (list.length === 0) return;
  await db.insert(notifications).values(list.map((n) => ({ ...n, body: n.body ?? null, link: n.link ?? null })));
}

export async function listNotifications(db: DbOrTx, userId: string, limit = 30) {
  const items = await db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
  const [unread] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return { items, unread: unread?.n ?? 0 };
}

export async function markRead(db: DbOrTx, userId: string, ids: string[] | 'all'): Promise<void> {
  const where =
    ids === 'all'
      ? and(eq(notifications.userId, userId), isNull(notifications.readAt))
      : and(eq(notifications.userId, userId), inArray(notifications.id, ids));
  await db.update(notifications).set({ readAt: new Date() }).where(where);
}
