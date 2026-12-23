import { and, eq, isNotNull, notExists, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { listings, memberships, organizationRecruiters } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, orgRef, userRef } from '../authz/authz.service.js';

const recruiterTuple = (userId: string, orgId: string) => ({ user: userRef(userId), relation: 'recruiter', object: orgRef(orgId) });

/** OpenFGA refuse plus de 100 droits par écriture : deux par annonce. */
const LOT = 40;

/** Annonces de la structure publiées par `userId` : elles passent au propriétaire de la structure, avec le droit « owner ». */
async function handOverListings(tx: DbOrTx, orgId: string, userId: string, ownerId: string): Promise<string[]> {
  // Date de modification inchangée : le contenu de l'annonce n'a pas bougé
  const moved = await tx
    .update(listings)
    .set({ ownerId, updatedAt: sql`${listings.updatedAt}` })
    .where(and(eq(listings.organizationId, orgId), eq(listings.ownerId, userId)))
    .returning({ id: listings.id });
  const ids = moved.map((l) => l.id);
  for (let i = 0; i < ids.length; i += LOT) {
    const tuples = (who: string) => ids.slice(i, i + LOT).map((id) => ({ user: userRef(who), relation: 'owner', object: `listing:${id}` }));
    await enqueueTuples(tx, { deletes: tuples(userId), writes: tuples(ownerId) });
  }
  return ids;
}

/**
 * Membres de la structure, lus sous verrou et toujours dans le même ordre. À appeler avant tout changement de rôle ou retrait :
 * les droits à retirer se déduisent de l'état lu ici ; un état périmé laisserait un droit ouvert dans OpenFGA (B3, E7).
 */
export const lockMembers = (tx: DbOrTx, orgId: string) => tx.select().from(memberships).where(eq(memberships.organizationId, orgId)).orderBy(memberships.userId).for('update');

/**
 * Départ d'un membre, seul chemin de retrait (espace client et équipe Wisal). Tout ce que la personne tenait de la structure
 * tombe dans la même transaction : adhésion, droit de recruteur, annonces publiées pour la structure (candidatures, CV et
 * dossier de cession compris). Ses annonces personnelles ne changent pas.
 */
export async function detachMember(tx: DbOrTx, orgId: string, userId: string): Promise<{ role: string; listings: string[] }> {
  // Verrou sur toutes les adhésions : un transfert de propriété simultané ne laisse pas la structure sans propriétaire
  const members = await lockMembers(tx, orgId);
  const member = members.find((m) => m.userId === userId);
  if (!member) throw AppError.notFound('Membre introuvable.');
  if (member.role === 'owner') throw AppError.badRequest('OWNER_REMOVAL', 'Le propriétaire ne peut pas être retiré : transférez d’abord la propriété.');
  await tx.delete(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
  const recruiter = await tx.delete(organizationRecruiters).where(and(eq(organizationRecruiters.organizationId, orgId), eq(organizationRecruiters.userId, userId))).returning({ id: organizationRecruiters.userId });
  await enqueueTuples(tx, { deletes: [{ user: userRef(userId), relation: member.role, object: orgRef(orgId) }, ...(recruiter.length ? [recruiterTuple(userId, orgId)] : [])] });
  const owner = members.find((m) => m.role === 'owner') ?? members.find((m) => m.role === 'admin' && m.userId !== userId);
  return { role: member.role, listings: owner ? await handOverListings(tx, orgId, userId, owner.userId) : [] };
}

export type DepartedReport = { recruiters: number; listings: number; withoutOwner: string[] };

/**
 * Reprise des départs d'avant le 23/12/2026 : droits de recruteur et annonces restés à des personnes qui ne sont plus
 * membres. Idempotent. `apply: false` compte sans rien écrire. `withoutOwner` : annonces d'une structure sans propriétaire,
 * à traiter à la main dans l'admin (Structures > Membres).
 */
export async function repairDepartedMembers(db: Db, opts: { apply: boolean }): Promise<DepartedReport> {
  const memberOf = (orgId: typeof listings.organizationId | typeof organizationRecruiters.organizationId, userId: typeof listings.ownerId | typeof organizationRecruiters.userId) =>
    db.select({ x: sql`1` }).from(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
  const recruiters = await db.select().from(organizationRecruiters).where(notExists(memberOf(organizationRecruiters.organizationId, organizationRecruiters.userId)));
  const orphans = await db
    .select({ id: listings.id, orgId: listings.organizationId, userId: listings.ownerId })
    .from(listings)
    .where(and(isNotNull(listings.organizationId), notExists(memberOf(listings.organizationId, listings.ownerId))));
  const report: DepartedReport = { recruiters: recruiters.length, listings: 0, withoutOwner: [] };

  if (opts.apply)
    for (const r of recruiters)
      await db.transaction(async (tx) => {
        await tx.delete(organizationRecruiters).where(and(eq(organizationRecruiters.organizationId, r.organizationId), eq(organizationRecruiters.userId, r.userId)));
        await enqueueTuples(tx, { deletes: [recruiterTuple(r.userId, r.organizationId)] });
        await audit(tx, { action: 'organization.departed_repaired', targetType: 'organization', targetId: r.organizationId, meta: { memberId: r.userId, recruiter: true } });
      });

  const pairs = new Map(orphans.map((o) => [`${o.orgId}|${o.userId}`, { orgId: o.orgId!, userId: o.userId }]));
  for (const { orgId, userId } of pairs.values()) {
    const ids = orphans.filter((o) => o.orgId === orgId && o.userId === userId).map((o) => o.id);
    await db.transaction(async (tx) => {
      const [owner] = await tx.select().from(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.role, 'owner'))).limit(1).for('share');
      if (!owner) {
        report.withoutOwner.push(...ids);
        return;
      }
      report.listings += ids.length;
      if (!opts.apply) return;
      const moved = await handOverListings(tx, orgId, userId, owner.userId);
      await audit(tx, { action: 'organization.departed_repaired', targetType: 'organization', targetId: orgId, meta: { memberId: userId, listings: moved } });
    });
  }
  return report;
}
