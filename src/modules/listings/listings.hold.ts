import { and, inArray, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { listings, type Listing } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { closeAllAccess } from '../transfer/transfer.access.js';

/**
 * Annonce en attente d'une décision de l'équipe (R3, décision du 23/12/2026) : cession rattachée à une structure sans que son
 * auteur l'ait choisi, et dont l'auteur est parti. Ni lui ni la structure n'y accèdent jusque-là : révéler une vente à un employeur
 * est irréversible, une attente ne l'est pas. L'état est porté par `details`, clé réservée que les formulaires n'acceptent pas.
 */
const KEY = 'decisionEnAttente';
export type Hold = { organizationId: string; memberId: string; since: string };

export const holdOf = (l: Pick<Listing, 'details'>): Hold | null => ((l.details as Record<string, unknown> | null)?.[KEY] as Hold | undefined) ?? null;
/** Annonces qui ne sont pas en attente (listes de l'espace client). */
export const notHeld: SQL = sql`not (${listings.details} ? ${KEY})`;
/** `details` sans la marque d'attente. */
export const withoutHold = (l: Pick<Listing, 'details'>): Record<string, unknown> => Object.fromEntries(Object.entries((l.details ?? {}) as Record<string, unknown>).filter(([k]) => k !== KEY));

export function assertNotHeld(l: Pick<Listing, 'details'>): void {
  if (holdOf(l)) throw AppError.conflict('LISTING_ON_HOLD', 'Cette annonce attend une décision de l’équipe Wisal : attribuez-la d’abord à la structure ou à la personne.');
}

/** Accès à une annonce en attente : la modération seulement, même si les droits retirés ne le sont pas encore dans OpenFGA. */
export async function assertHeldAccess(userId: string): Promise<void> {
  if (!(await check(userId, 'can_manage_content', PLATFORM))) throw AppError.forbidden('Cette annonce est en cours de vérification par l’équipe Wisal.');
}

/** Met en attente : hors ligne, repreneurs et dossier fermés, plus aucun droit de la personne ni de la structure. Rien n'est effacé. */
export async function holdListings(tx: DbOrTx, items: Pick<Listing, 'id' | 'rubric' | 'title'>[], organizationId: string, memberId: string): Promise<void> {
  if (!items.length) return;
  const hold: Hold = { organizationId, memberId, since: new Date().toISOString() };
  await tx
    .update(listings)
    .set({ status: 'archived', organizationId: null, details: sql`${listings.details} || ${JSON.stringify({ [KEY]: hold })}::jsonb`, updatedAt: sql`${listings.updatedAt}` })
    .where(and(inArray(listings.id, items.map((l) => l.id)), notHeld));
  for (const l of items) {
    await enqueueTuples(tx, { deletes: [{ user: userRef(memberId), relation: 'owner', object: `listing:${l.id}` }, { user: orgRef(organizationId), relation: 'organization', object: `listing:${l.id}` }] });
    await closeAllAccess(tx, l, null);
    await audit(tx, { action: 'listing.held', targetType: 'listing', targetId: l.id, meta: { organizationId, memberId } });
  }
}
