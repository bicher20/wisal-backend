/** Primitives de la corbeille commune (agent ADMIN-CRUD) : partagées par tous les types de contenus. */
import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { contentTrash, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { getSetting } from '../settings/settings.service.js';

const DAY = 24 * 3600_000;

/** Durée de la corbeille en jours (réglage `trash.retentionDays`, 30 par défaut) : seule source de vérité côté API. */
export async function trashDays(db: DbOrTx): Promise<number> {
  return getSetting(db, 'trash.retentionDays');
}

export async function trashOf(db: DbOrTx, targetType: string, targetId: string) {
  const [t] = await db.select().from(contentTrash).where(and(eq(contentTrash.targetType, targetType), eq(contentTrash.targetId, targetId)));
  return t ?? null;
}

/** Annonceur ou vendeur dont le compte a été supprimé : son contenu sort de la corbeille sans revenir en ligne. */
export async function compteSupprime(tx: DbOrTx, userId: string): Promise<boolean> {
  const [u] = await tx.select({ le: users.deletionRequestedAt }).from(users).where(eq(users.id, userId));
  return Boolean(u?.le);
}

export async function putInTrash(tx: DbOrTx, e: { targetType: string; targetId: string; rubric: string; title: string; previousStatus: string; reason?: string | undefined; snapshot: unknown; actorId: string }) {
  if (await trashOf(tx, e.targetType, e.targetId)) throw AppError.conflict('ALREADY_IN_TRASH', 'Ce contenu est déjà dans la corbeille.');
  const days = await trashDays(tx);
  const [t] = await tx
    .insert(contentTrash)
    .values({ targetType: e.targetType, targetId: e.targetId, rubric: e.rubric, title: e.title, previousStatus: e.previousStatus, reason: e.reason ?? null, snapshot: e.snapshot as object, deletedById: e.actorId, purgeAfter: new Date(Date.now() + days * DAY) })
    .returning();
  return t!;
}

