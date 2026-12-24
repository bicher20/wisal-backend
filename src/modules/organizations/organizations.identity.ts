import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { academyCourses, products, proProfiles, staffNotifications } from '../../db/schema.js';
import { teamText } from '../notifications/notifications.service.js';
import { recordTeamEvent } from '../team-notifications/team-notifications.service.js';

/**
 * Identité vérifiée puis modifiée par la personne (H1, décision du 24/12/2026) : elle est à vérifier de nouveau, sans badge ni publication
 * directe. L'identité d'avant est gardée dans l'avis à l'équipe, pas au journal d'audit : elle s'efface avec le compte.
 */
type Target = 'organizationId' | 'userId';
type Identity = Record<string, string | null>;
const KIND = 'identity_changed';

export async function reportIdentityChange(tx: DbOrTx, target: Target, id: string, before: Identity): Promise<void> {
  await recordTeamEvent(tx, 'moderation_queue', { ...(await teamText(tx, 'equipe.identite_modifiee')), link: '/verifications', payload: { kind: KIND, [target]: id, before } });
}

/** Fiche vérifiée qui change sans que rien de vérifié ne change (déménagement d'un fournisseur, premier cabinet) : badge gardé, équipe avisée (X3, X4). */
export async function noticeIdentity(tx: DbOrTx, target: Target, id: string): Promise<void> {
  await recordTeamEvent(tx, 'moderation_queue', { ...(await teamText(tx, 'equipe.identite_a_noter')), link: target === 'userId' ? `/utilisateurs/${id}` : '/verifications', payload: { kind: 'identity_notice', [target]: id } });
}

/**
 * Champs montrés à l'équipe avec une fiche, mais venus d'une autre table : leur changement est aussi une nouvelle version de la fiche en
 * attente, sinon la décision porterait sur ce que personne n'a lu (X1). Structure : nom et badge. Vendeur : nom. Une fiche professionnelle
 * peut être approuvée quel que soit son état : toutes sont suivies (Y4).
 */
export async function touchPending(tx: DbOrTx, target: Target, id: string): Promise<void> {
  const now = { updatedAt: new Date() };
  if (target === 'userId') return void (await tx.update(products).set(now).where(and(eq(products.sellerId, id), eq(products.status, 'pending_review'))));
  await tx.update(proProfiles).set(now).where(eq(proProfiles.organizationId, id));
  await tx.update(academyCourses).set(now).where(and(eq(academyCourses.organizationId, id), eq(academyCourses.status, 'pending_review')));
}

/** Dernière identité vérifiée de chaque fiche : celle d'avant le premier changement qui a suivi la dernière décision. */
export async function verifiedIdentities(db: DbOrTx, target: Target, items: { id: string; decidedAt: Date | null }[]): Promise<Map<string, Identity>> {
  if (!items.length) return new Map();
  const owner = sql<string>`${staffNotifications.payload}->>${target}`;
  const rows = await db
    .select({ id: owner, before: sql<Identity>`${staffNotifications.payload}->'before'`, createdAt: staffNotifications.createdAt })
    .from(staffNotifications)
    .where(and(sql`${staffNotifications.payload}->>'kind' = ${KIND}`, inArray(owner, items.map((i) => i.id)), sql`${staffNotifications.payload} ? 'before'`))
    .orderBy(asc(staffNotifications.createdAt));
  const out = new Map<string, Identity>();
  for (const i of items) {
    const first = rows.find((r) => r.id === i.id && (!i.decidedAt || r.createdAt > i.decidedAt));
    if (first) out.set(i.id, first.before);
  }
  return out;
}
