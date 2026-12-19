import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { notifications } from '../../db/schema.js';
import { CONTENT_INDEX } from '../content/content.registry.js';
import { refreshContentCache, textOf } from '../content/content.service.js';

export type NewNotification = { userId: string; type: string; title: string; body?: string; link?: string };

/**
 * Titre et texte d'une notification (cloche ou centre de notifications de l'équipe), rédigés par l'équipe dans
 * Contenus → Libellés et listes → Notifications (clés `notif.<nom>.titre` et `notif.<nom>.texte`), variables {x}.
 * Le texte est facultatif (clé absente : pas de texte).
 */
export async function notifText(db: DbOrTx, name: string, vars: Record<string, string | number> = {}): Promise<{ title: string; body?: string }> {
  await refreshContentCache(db);
  const title = textOf(`notif.${name}.titre`, vars);
  const bodyKey = `notif.${name}.texte`;
  return CONTENT_INDEX.has(bodyKey) ? { title, body: textOf(bodyKey, vars) } : { title };
}

/** Même chose pour le centre de notifications de l'équipe : { title, summary }. */
export async function teamText(db: DbOrTx, name: string, vars: Record<string, string | number> = {}): Promise<{ title: string; summary: string }> {
  const t = await notifText(db, name, vars);
  return { title: t.title, summary: t.body ?? '' };
}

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
