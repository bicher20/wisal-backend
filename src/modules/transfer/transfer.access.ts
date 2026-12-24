import { and, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { accessRequests, users, type Listing } from '../../db/schema.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, userRef } from '../authz/authz.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';

type AccessStatus = typeof accessRequests.$inferSelect.status;

export const roomRef = (listingId: string) => `data_room:${listingId}`;

/**
 * Dossier consultable par les repreneurs approuvés : cession en ligne, ou en simple vérification d'une annonce en ligne
 * (texte ou photo corrigés). Expirée, dépubliée ou renvoyée en correction : accès suspendu, sans toucher ni à la demande ni
 * aux droits ; il revient seul à la remise en ligne. Une annonce soumise de nouveau n'a plus de date d'expiration
 * (submitListing) : elle reste suspendue jusqu'à l'approbation.
 */
export const roomOpen = (l: Pick<Listing, 'status' | 'expiresAt'>) => ['published', 'pending_review'].includes(l.status) && !!l.expiresAt && l.expiresAt > new Date();

/**
 * Annonces d'avant le 23/12/2026, que le code d'alors n'a ni suspendues ni fermées : le journal le dit, sans migration.
 * - soumise de nouveau (retirée, dépubliée ou renvoyée en correction) et pas encore approuvée : dossier suspendu ;
 * - accord antérieur au dernier retrait de l'annonce : il ne compte plus, la demande vaut « pré-qualifiée ».
 * Sans effet sur les annonces traitées par le code actuel (submitListing efface la date, closeAllAccess change la demande).
 */
export const resubmittedSql = sql<boolean>`(select o.status = 'pending_review' and coalesce((select a.action from audit_logs a where a.target_type = 'listing' and a.target_id = o.id::text and a.action in ('listing.submitted', 'listing.approved', 'listing.auto_published', 'listing.publish_by_staff') order by a.created_at desc limit 1) = 'listing.submitted', false) from listings o where o.id = access_requests.listing_id)`;
export const requestStatusSql = sql<AccessStatus>`(case when access_requests.status = 'approved' and exists (select 1 from audit_logs a where a.target_type = 'listing' and a.target_id = access_requests.listing_id::text and a.action in ('listing.archived', 'listing.archive_by_staff', 'listing.trashed') and a.created_at > access_requests.decided_at) then 'prequalified'::access_request_status else access_requests.status end)`;

/** Prévient le repreneur accepté : lien vers le dossier s'il est consultable ; sinon, dit qu'il le sera à la remise en ligne. */
export async function notifyAccepted(tx: DbOrTx, l: Pick<Listing, 'id' | 'title' | 'status' | 'expiresAt'>, buyerId: string) {
  const open = roomOpen(l);
  await notify(tx, {
    userId: buyerId,
    type: open ? 'transfer.access_granted' : 'transfer.access_suspended',
    title: (await notifText(tx, open ? 'cession_dossier_accorde' : 'cession_dossier_accepte_suspendu')).title,
    body: l.title,
    link: open ? `/transfer/dossier/${l.id}` : undefined,
  });
}

/** Agit pour l'équipe Wisal : compte de l'équipe, sauf sur sa propre annonce. Tout autre éditeur (membre de la structure) agit pour le cédant. */
export async function actsForTeam(db: DbOrTx, l: Pick<Listing, 'ownerId'>, actorId: string): Promise<boolean> {
  if (l.ownerId === actorId) return false;
  const [u] = await db.select({ kind: users.kind }).from(users).where(eq(users.id, actorId));
  return u?.kind === 'staff';
}

/** Dernière étape journalisée d'une demande : distingue une fermeture d'un refus pour les demandes d'avant `revoked_at` (24/12/2026). */
export const lastStepSql = sql<string | null>`(select a.action from audit_logs a where a.target_type = 'access_request' and a.target_id = access_requests.id::text and a.action like 'transfer.access%' order by a.created_at desc limit 1)`;
const revokedSql = sql<boolean>`(access_requests.status = 'declined' and (access_requests.revoked_at is not null or coalesce(${lastStepSql} = 'transfer.access_revoked', false)))`;
/** Accès fermé côté cédant (même règle que actsForTeam). Auteur inconnu : ni l'un ni l'autre ne peut défaire la décision de l'autre. */
const closedBySellerSql = sql<boolean>`(select o.owner_id = access_requests.decided_by_id or exists (select 1 from users c where c.id = access_requests.decided_by_id and c.kind <> 'staff') from listings o where o.id = access_requests.listing_id)`;
export const closureSql = { revoked: revokedSql, bySeller: sql<boolean>`coalesce(${closedBySellerSql}, false)` };

/** Qui a fermé un accès ouvert (`declined`) ; vide pour un refus, ou si l'auteur n'est pas connu. */
export const closedBySql = sql<'seller' | 'team' | null>`(case when ${revokedSql} then case ${closedBySellerSql} when true then 'seller' when false then 'team' end end)`;

/** Demande que ce lecteur peut rouvrir : l'équipe, toute fermeture ; le cédant, seulement les siennes. Jamais sur une cession retirée (A19, E7). */
export const reopenableSql = (viewerId: string) =>
  sql<boolean>`(${revokedSql} and exists (select 1 from listings x where x.id = access_requests.listing_id and x.status <> 'archived') and (${closureSql.bySeller} or exists (select 1 from users v, listings o where v.id = ${viewerId}::uuid and v.kind = 'staff' and o.id = access_requests.listing_id and o.owner_id <> v.id)))`;

/**
 * Cession retirée (archivée, vendue, mise à la corbeille) : tous les accès ouverts au dossier sont fermés (décision du
 * 23/12/2026, pratique des data rooms). La demande revient à « pré-qualifiée » : documents, engagement et journal sont
 * conservés, et le cédant peut redonner son accord après une remise en ligne. À appeler dans la transaction qui change le
 * statut de l'annonce, après cette écriture (elle verrouille l'annonce : aucun accord ne peut passer entre les deux).
 */
export async function closeAllAccess(tx: DbOrTx, l: Pick<Listing, 'id' | 'rubric' | 'title'>, actorId: string | null) {
  if (l.rubric !== 'transfer') return;
  const closed = await tx
    .update(accessRequests)
    .set({ status: 'prequalified', decidedById: null, decidedAt: null, revokedAt: new Date() })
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
