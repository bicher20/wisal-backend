import { and, asc, eq, inArray, isNotNull, ne, notExists, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, listings, memberships, organizationRecruiters, organizations, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, orgRef, userRef } from '../authz/authz.service.js';
import { notifText, notify, teamText } from '../notifications/notifications.service.js';
import { recordTeamEvent } from '../team-notifications/team-notifications.service.js';

const recruiterTuple = (userId: string, orgId: string) => ({ user: userRef(userId), relation: 'recruiter', object: orgRef(orgId) });

/** OpenFGA refuse plus de 100 droits par écriture : deux par annonce. */
const LOT = 40;
const lots = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / LOT) }, (_, i) => ids.slice(i * LOT, (i + 1) * LOT));
/** Date de modification inchangée : le contenu de l'annonce n'a pas bougé. */
const KEEP_DATE = { updatedAt: sql`${listings.updatedAt}` };

// ------------------------------------------------------------------ Structure d'une annonce

/** Trace du choix explicite de la structure à la création : seule preuve, plus tard, que l'annonce est bien la sienne. */
const CHOSEN = 'listing.organization_chosen';
export const recordChosenOrganization = (tx: DbOrTx, actorId: string, listingId: string, organizationId: string) => audit(tx, { actorId, action: CHOSEN, targetType: 'listing', targetId: listingId, meta: { organizationId } });

/**
 * Structure au nom de laquelle `userId` publie. `chosen` : choix explicite (null : en son nom), refusé s'il n'administre pas
 * cette structure. Sans choix : la plus ancienne dont il est propriétaire, sinon l'unique qu'il administre, sinon aucune.
 * Adhésion lue sous verrou : un retrait simultané attend, puis voit l'annonce créée (B5, E2 et E3).
 */
export async function publishingOrganization(tx: DbOrTx, userId: string, chosen?: string | null): Promise<string | null> {
  if (chosen === null) return null;
  const mine = await tx
    .select()
    .from(memberships)
    .where(and(eq(memberships.userId, userId), inArray(memberships.role, ['owner', 'admin'])))
    .orderBy(asc(memberships.createdAt), asc(memberships.organizationId))
    .for('share');
  if (chosen) {
    if (!mine.some((m) => m.organizationId === chosen)) throw AppError.forbidden('Vous n’administrez pas cette structure : vous ne pouvez pas publier en son nom.');
    return chosen;
  }
  return mine.find((m) => m.role === 'owner')?.organizationId ?? (mine.length === 1 ? mine[0]!.organizationId : null);
}

type OrgListing = Pick<typeof listings.$inferSelect, 'id' | 'title' | 'rubric' | 'status' | 'slug'>;
export type Doubt = 'cession' | 'possede_une_autre_structure' | 'structure_sans_responsable_actif';

/**
 * Annonces de `userId` rattachées à la structure. Avant le 23/12/2026 le rattachement était automatique : une annonce
 * personnelle a pu être liée à la structure d'un autre. Sans choix explicite, elle est « à la structure » si la personne n'en possède
 * aucune autre, cession comprise (R3) ; sinon le doute lui profite, et `detachMember` prévient les intéressés.
 */
async function listingsOf(tx: DbOrTx, orgId: string, userId: string): Promise<{ listing: OrgListing; doubt: Doubt | null }[]> {
  const rows = await tx
    .select({ id: listings.id, title: listings.title, rubric: listings.rubric, status: listings.status, slug: listings.slug })
    .from(listings)
    .where(and(eq(listings.organizationId, orgId), eq(listings.ownerId, userId)))
    .orderBy(asc(listings.createdAt), asc(listings.id));
  if (!rows.length) return [];
  const [own] = await tx.select({ id: memberships.organizationId }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.role, 'owner'), ne(memberships.organizationId, orgId))).limit(1);
  const traces = await tx
    .select({ id: auditLogs.targetId })
    .from(auditLogs)
    .where(and(eq(auditLogs.targetType, 'listing'), inArray(auditLogs.targetId, rows.map((l) => l.id)), eq(auditLogs.action, CHOSEN), eq(sql`${auditLogs.meta}->>'organizationId'`, orgId)));
  const chosen = new Set(traces.map((t) => t.id));
  return rows.map((listing) => ({ listing, doubt: chosen.has(listing.id) || !own ? null : listing.rubric === 'transfer' ? 'cession' : 'possede_une_autre_structure' }));
}

/** Qui reprend les annonces : le propriétaire de la structure, à défaut son plus ancien administrateur ; compte actif seulement. */
async function heirOf(tx: DbOrTx, orgId: string, leavingId: string) {
  const [heir] = await tx
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.organizationId, orgId), inArray(memberships.role, ['owner', 'admin']), eq(users.status, 'active'), ne(users.id, leavingId)))
    .orderBy(sql`${memberships.role} = 'owner' desc`, asc(memberships.createdAt), asc(memberships.userId))
    .limit(1);
  return heir ?? null;
}

/** Annonces remises au responsable de la structure, avec le droit « owner ». */
async function handOver(tx: DbOrTx, ids: string[], userId: string, heirId: string): Promise<void> {
  for (const lot of lots(ids)) {
    await tx.update(listings).set({ ownerId: heirId, ...KEEP_DATE }).where(inArray(listings.id, lot));
    const tuples = (who: string) => lot.map((id) => ({ user: userRef(who), relation: 'owner', object: `listing:${id}` }));
    await enqueueTuples(tx, { deletes: tuples(userId), writes: tuples(heirId) });
  }
}

/** Annonces gardées par leur auteur : la structure n'y a plus aucun droit, ni son badge. */
async function unlink(tx: DbOrTx, ids: string[], orgId: string): Promise<void> {
  for (const lot of lots(ids)) {
    await tx.update(listings).set({ organizationId: null, ...KEEP_DATE }).where(inArray(listings.id, lot));
    await enqueueTuples(tx, { deletes: lot.map((id) => ({ user: orgRef(orgId), relation: 'organization', object: `listing:${id}` })) });
  }
}

// ------------------------------------------------------------------ Départ d'un membre

/**
 * Membres de la structure, lus sous verrou et toujours dans le même ordre. À appeler avant tout changement de rôle ou retrait :
 * les droits à retirer se déduisent de l'état lu ici ; un état périmé laisserait un droit ouvert dans OpenFGA (B3, E7).
 */
export const lockMembers = (tx: DbOrTx, orgId: string) => tx.select().from(memberships).where(eq(memberships.organizationId, orgId)).orderBy(memberships.userId).for('update');

/**
 * Départ d'un membre, seul chemin de retrait (espace client et équipe Wisal). Tout ce que la personne tenait de la structure
 * tombe dans la même transaction : adhésion, droit de recruteur, annonces publiées pour la structure (candidatures, CV et
 * dossier de cession compris), qui passent à son responsable. Ses annonces personnelles, et celles dont on ne peut pas dire à
 * qui elles sont (voir `listingsOf`), lui restent et sont détachées de la structure.
 * `site` : annonces en ligne détachées, à revalider sur le site après validation.
 */
export async function detachMember(tx: DbOrTx, orgId: string, userId: string): Promise<{ role: string; listings: string[]; kept: string[]; site: { rubric: string; slug: string }[] }> {
  // Verrou sur toutes les adhésions : un transfert de propriété simultané ne laisse pas la structure sans propriétaire
  const members = await lockMembers(tx, orgId);
  const member = members.find((m) => m.userId === userId);
  if (!member) throw AppError.notFound('Membre introuvable.');
  if (member.role === 'owner') throw AppError.badRequest('OWNER_REMOVAL', 'Le propriétaire ne peut pas être retiré : transférez d’abord la propriété.');
  await tx.delete(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
  const recruiter = await tx.delete(organizationRecruiters).where(and(eq(organizationRecruiters.organizationId, orgId), eq(organizationRecruiters.userId, userId))).returning({ id: organizationRecruiters.userId });
  await enqueueTuples(tx, { deletes: [{ user: userRef(userId), relation: member.role, object: orgRef(orgId) }, ...(recruiter.length ? [recruiterTuple(userId, orgId)] : [])] });
  const all = await listingsOf(tx, orgId, userId);
  const heir = await heirOf(tx, orgId, userId);
  const moved = heir ? all.filter((x) => !x.doubt).map((x) => x.listing.id) : [];
  const kept = all.map((x) => x.listing).filter((l) => !moved.includes(l.id));
  if (heir) await handOver(tx, moved, userId, heir.id);
  await unlink(tx, kept.map((l) => l.id), orgId);
  if (kept.length) await reportKept(tx, orgId, userId, heir?.id ?? null, kept);
  return { role: member.role, listings: moved, kept: kept.map((l) => l.id), site: kept.filter((l) => l.status === 'published') };
}

/** Annonces gardées par la personne partie : le responsable de la structure le sait et l'équipe peut trancher (R3). */
async function reportKept(tx: DbOrTx, orgId: string, userId: string, heirId: string | null, kept: OrgListing[]): Promise<void> {
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  const [u] = await tx.select({ firstName: users.firstName, lastName: users.lastName }).from(users).where(eq(users.id, userId));
  const titles = kept.slice(0, 3).map((l) => `« ${l.title.slice(0, 80)} »`).join(', ');
  const vars = { structure: org!.name, membre: `${u!.firstName} ${u!.lastName}`.trim(), annonces: kept.length > 3 ? `${titles} (+${kept.length - 3})` : titles };
  if (heirId) await notify(tx, { userId: heirId, type: 'organization.listings_kept', ...(await notifText(tx, 'structure_annonces_gardees', vars)), link: '/espace/profil' });
  await recordTeamEvent(tx, 'moderation_queue', { ...(await teamText(tx, 'equipe.annonces_gardees', vars)), link: '/utilisateurs', payload: { kind: 'listings_kept', organizationId: orgId, memberId: userId, listings: kept.map((l) => l.id) } });
}

type Person = { id: string; nom: string };
/** Une annonce de la reprise : qui l'a, qui la reprendrait, et pourquoi elle attend une décision. */
export type RepairItem = { annonce: string; titre: string; rubrique: string; statut: string; structure: string; de: Person; vers: Person | null; motif?: Doubt };
export type DepartedReport = { recruteurs: number; transferees: RepairItem[]; aDecider: RepairItem[] };

const person = (u: { id: string; firstName: string; lastName: string }): Person => ({ id: u.id, nom: `${u.firstName} ${u.lastName}`.trim() });

/**
 * Reprise des départs d'avant le 23/12/2026 : droits de recruteur et annonces restés à des personnes qui ne sont plus
 * membres. Idempotent. `apply: false` donne la même liste sans rien écrire. Les cas douteux (`aDecider`) ne sont jamais
 * modifiés : l'équipe tranche dans l'admin.
 */
export async function repairDepartedMembers(db: Db, opts: { apply: boolean }): Promise<DepartedReport> {
  const memberOf = (orgId: typeof listings.organizationId | typeof organizationRecruiters.organizationId, userId: typeof listings.ownerId | typeof organizationRecruiters.userId) =>
    db.select({ x: sql`1` }).from(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
  const recruiters = await db.select().from(organizationRecruiters).where(notExists(memberOf(organizationRecruiters.organizationId, organizationRecruiters.userId)));
  const report: DepartedReport = { recruteurs: recruiters.length, transferees: [], aDecider: [] };

  if (opts.apply)
    for (const r of recruiters)
      await db.transaction(async (tx) => {
        await tx.delete(organizationRecruiters).where(and(eq(organizationRecruiters.organizationId, r.organizationId), eq(organizationRecruiters.userId, r.userId)));
        await enqueueTuples(tx, { deletes: [recruiterTuple(r.userId, r.organizationId)] });
        await audit(tx, { action: 'organization.departed_repaired', targetType: 'organization', targetId: r.organizationId, meta: { memberId: r.userId, recruiter: true } });
      });

  const pairs = await db
    .selectDistinct({ orgId: organizations.id, name: organizations.name, userId: users.id, firstName: users.firstName, lastName: users.lastName })
    .from(listings)
    .innerJoin(organizations, eq(organizations.id, listings.organizationId))
    .innerJoin(users, eq(users.id, listings.ownerId))
    .where(and(isNotNull(listings.organizationId), notExists(memberOf(listings.organizationId, listings.ownerId))))
    .orderBy(asc(organizations.name), asc(users.id));
  for (const p of pairs)
    await db.transaction(async (tx) => {
      await lockMembers(tx, p.orgId);
      const heir = await heirOf(tx, p.orgId, p.userId);
      const items = (await listingsOf(tx, p.orgId, p.userId)).map(({ listing: l, doubt }) => {
        const motif = doubt ?? (heir ? null : ('structure_sans_responsable_actif' as const));
        return { annonce: l.id, titre: l.title, rubrique: l.rubric, statut: l.status, structure: p.name, de: person({ ...p, id: p.userId }), vers: heir && person(heir), ...(motif ? { motif } : {}) };
      });
      const sure = items.filter((x) => !x.motif);
      report.transferees.push(...sure);
      report.aDecider.push(...items.filter((x) => x.motif));
      if (!opts.apply || !heir || !sure.length) return;
      await handOver(tx, sure.map((x) => x.annonce), p.userId, heir.id);
      await audit(tx, { action: 'organization.departed_repaired', targetType: 'organization', targetId: p.orgId, meta: { memberId: p.userId, listings: sure.map((x) => x.annonce) } });
    });
  return report;
}
