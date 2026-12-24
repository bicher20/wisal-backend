import { and, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { listings, type Listing } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { closeAllAccess } from '../transfer/transfer.access.js';

/**
 * Annonce en attente d'une décision de l'équipe (R3, décision du 23/12/2026) : cession rattachée à une structure sans que son
 * auteur l'ait choisi, et dont l'auteur est parti. Ni lui ni la structure n'y accèdent jusque-là : révéler une vente à un employeur
 * est irréversible, une attente ne l'est pas. État porté par `held_at` et `held_organization_id` ; l'auteur reste `owner_id`.
 */
type Held = Pick<Listing, 'heldAt' | 'heldOrganizationId' | 'ownerId'>;
export type Hold = { organizationId: string | null; memberId: string };

export const holdOf = (l: Held): Hold | null => (l.heldAt ? { organizationId: l.heldOrganizationId, memberId: l.ownerId } : null);
/** Annonces qui ne sont pas en attente (listes de l'espace client). */
export const notHeld: SQL = isNull(listings.heldAt);
/** Colonnes d'une annonce tranchée. */
export const NOT_HELD = { heldAt: null, heldOrganizationId: null };

export function assertNotHeld(l: Held): void {
  if (holdOf(l)) throw AppError.conflict('LISTING_ON_HOLD', 'Cette annonce attend une décision de l’équipe Wisal : attribuez-la d’abord à la structure ou à la personne.');
}

/** Accès à une annonce en attente : la modération seulement, même si les droits retirés ne le sont pas encore dans OpenFGA. */
export async function assertHeldAccess(userId: string): Promise<void> {
  if (!(await check(userId, 'can_manage_content', PLATFORM))) throw AppError.forbidden('Cette annonce est en cours de vérification par l’équipe Wisal.');
}

/** Met en attente : hors ligne, repreneurs et dossier fermés, plus aucun droit de la personne ni de la structure. Rien n'est effacé. */
export async function holdListings(tx: DbOrTx, items: Pick<Listing, 'id' | 'rubric' | 'title'>[], organizationId: string, memberId: string): Promise<void> {
  if (!items.length) return;
  await tx
    .update(listings)
    .set({ status: 'archived', organizationId: null, heldAt: new Date(), heldOrganizationId: organizationId, updatedAt: sql`${listings.updatedAt}` })
    .where(and(inArray(listings.id, items.map((l) => l.id)), notHeld));
  for (const l of items) {
    await enqueueTuples(tx, { deletes: [{ user: userRef(memberId), relation: 'owner', object: `listing:${l.id}` }, { user: orgRef(organizationId), relation: 'organization', object: `listing:${l.id}` }] });
    await closeAllAccess(tx, l, null);
    await audit(tx, { action: 'listing.held', targetType: 'listing', targetId: l.id, meta: { organizationId, memberId } });
  }
}
