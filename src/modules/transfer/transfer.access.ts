import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { accessRequests, type Listing } from '../../db/schema.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, userRef } from '../authz/authz.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';

export const roomRef = (listingId: string) => `data_room:${listingId}`;

/**
 * Dossier consultable par les repreneurs approuvés : cession en ligne, ou en simple vérification d'une annonce en ligne
 * (texte ou photo corrigés). Expirée, dépubliée ou renvoyée en correction : accès suspendu, sans toucher ni à la demande ni
 * aux droits ; il revient seul à la remise en ligne. Une annonce soumise de nouveau n'a plus de date d'expiration
 * (submitListing) : elle reste suspendue jusqu'à l'approbation.
 */
export const roomOpen = (l: Pick<Listing, 'status' | 'expiresAt'>) => ['published', 'pending_review'].includes(l.status) && !!l.expiresAt && l.expiresAt > new Date();

/**
 * Cession retirée (archivée, vendue, mise à la corbeille) : tous les accès ouverts au dossier sont fermés (décision du
 * 23/12/2026, pratique des data rooms). La demande revient à « pré-qualifiée » : documents, engagement et journal sont
 * conservés, et le cédant peut redonner son accord après une remise en ligne. À appeler dans la transaction qui change le
 * statut de l'annonce, après cette écriture (elle verrouille l'annonce : aucun accord ne peut passer entre les deux).
 */
export async function closeAllAccess(tx: DbOrTx, l: Pick<Listing, 'id' | 'rubric' | 'title'>, actorId: string) {
  if (l.rubric !== 'transfer') return;
  const closed = await tx
    .update(accessRequests)
    .set({ status: 'prequalified', decidedById: null, decidedAt: null })
    .where(and(eq(accessRequests.listingId, l.id), eq(accessRequests.status, 'approved')))
    .returning({ id: accessRequests.id, buyerId: accessRequests.buyerId });
  if (!closed.length) return;
  await enqueueTuples(tx, { deletes: closed.map((r) => ({ user: userRef(r.buyerId), relation: 'viewer', object: roomRef(l.id) })) });
  const { title } = await notifText(tx, 'cession_dossier_ferme');
  for (const r of closed) {
    await notify(tx, { userId: r.buyerId, type: 'transfer.access_revoked', title, body: l.title });
    await audit(tx, { actorId, action: 'transfer.access_revoked', targetType: 'access_request', targetId: r.id, meta: { listingId: l.id, buyerId: r.buyerId, reason: 'listing_withdrawn' } });
  }
}
