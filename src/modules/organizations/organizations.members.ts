import { and, asc, eq, inArray, isNotNull, isNull, ne, notExists, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, contentTrash, listings, memberships, organizationInvitations, organizationRecruiters, organizations, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { holdListings, holdOf, NOT_HELD } from '../listings/listings.hold.js';
import { enqueueTuples, orgRef, userRef } from '../authz/authz.service.js';
import { notifText, notify, teamText } from '../notifications/notifications.service.js';
import { dropShares } from '../projets/projets.attach.js';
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
 * Cession (`confidential`) : jamais rattachée d'office, sinon la structure la lirait à l'insu de son auteur. En son nom s'il possède une
 * structure ou n'en administre aucune ; sinon le choix est exigé (`ORGANIZATION_CHOICE_REQUIRED`, R3).
 * Adhésion lue sous verrou : un retrait simultané attend, puis voit l'annonce créée (B5, E2 et E3).
 */
export async function publishingOrganization(tx: DbOrTx, userId: string, chosen?: string | null, confidential = false): Promise<string | null> {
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
  if (confidential) {
    if (!mine.length || mine.some((m) => m.role === 'owner')) return null;
    const choices = await tx.select({ id: organizations.id, name: organizations.name }).from(organizations).where(inArray(organizations.id, mine.map((m) => m.organizationId))).orderBy(asc(organizations.name));
    throw AppError.badRequest('ORGANIZATION_CHOICE_REQUIRED', 'Indiquez au nom de qui vous publiez cette cession : en votre nom ou au nom de votre structure.', { organizations: choices });
  }
  return mine.find((m) => m.role === 'owner')?.organizationId ?? (mine.length === 1 ? mine[0]!.organizationId : null);
}

/**
 * L'équipe publie au nom d'une structure pour un compte : il en est propriétaire ou administrateur, comme s'il publiait lui-même (A22, Q1).
 * Simple membre, il ne peut pas y rattacher une vente que ses responsables liraient. Rôle lu sous verrou : un changement simultané attend,
 * ou est déjà visible ici.
 */
export async function assertManagesForStaff(tx: DbOrTx, userId: string, organizationId: string): Promise<void> {
  const [m] = await tx.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.organizationId, organizationId))).for('share');
  if (!m) throw AppError.badRequest('ORGANIZATION_MISMATCH', 'Ce compte n’est pas membre de cette structure.');
  if (m.role === 'member') throw AppError.badRequest('ORGANIZATION_NOT_MANAGED', 'Ce compte est simple membre de cette structure : il ne peut pas publier en son nom. Choisissez un de ses responsables, ou publiez en son nom propre.');
}

type OrgListing = Pick<typeof listings.$inferSelect, 'id' | 'title' | 'rubric' | 'status' | 'slug'>;
export type Doubt = 'cession' | 'possede_une_autre_structure' | 'structure_sans_responsable_actif';

/**
 * Annonces de `userId` rattachées à la structure. Avant le 23/12/2026 le rattachement était automatique : une annonce
 * personnelle a pu être liée à la structure d'un autre. Sans choix explicite, elle est « à la structure » si la personne n'en possède
 * aucune autre ; sinon le doute lui profite. Une cession sans choix explicite est toujours douteuse (R3) : l'équipe tranche.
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
  return rows.map((listing) => ({ listing, doubt: chosen.has(listing.id) ? null : listing.rubric === 'transfer' ? 'cession' : own ? 'possede_une_autre_structure' : null }));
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

// ------------------------------------------------------------------ Droit relu en base

/**
 * Droit tenu d'une structure et accordé par OpenFGA, confirmé par la base : un départ, un changement de rôle ou un droit de
 * recruteur retiré compte tout de suite, sans attendre que la file l'ait transmis à OpenFGA. N'ouvre jamais rien : à appeler
 * après `check`. `member` : un simple membre suffit (bons de travail). Équipe Wisal : ses droits ne viennent pas d'une structure, `check` suffit.
 */
export async function stillActsFor(db: DbOrTx, organizationId: string | null, userId: string, opts: { recruiter?: boolean; member?: boolean } = {}): Promise<boolean> {
  const [u] = await db.select({ kind: users.kind }).from(users).where(eq(users.id, userId));
  if (u?.kind === 'staff') return true;
  if (!organizationId) return false;
  const [m] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.organizationId, organizationId), eq(memberships.userId, userId)));
  if (m?.role === 'owner' || m?.role === 'admin') return true;
  if (m && opts.member) return true;
  if (!m || !opts.recruiter) return false;
  const [r] = await db.select({ id: organizationRecruiters.userId }).from(organizationRecruiters).where(and(eq(organizationRecruiters.organizationId, organizationId), eq(organizationRecruiters.userId, userId)));
  return !!r;
}

// ------------------------------------------------------------------ Départ d'un membre

/**
 * Membres de la structure, lus sous verrou et toujours dans le même ordre. À appeler avant tout changement de rôle ou retrait :
 * les droits à retirer se déduisent de l'état lu ici ; un état périmé laisserait un droit ouvert dans OpenFGA (B3, E7).
 * Verrou de la structure d'abord, dans sa propre requête : la liste, lue ensuite, contient un membre ajouté pendant l'attente, et une
 * structure encore sans membre est protégée aussi. Le verrou des lignes seul rendait la liste d'avant l'attente.
 */
export async function lockMembers(tx: DbOrTx, orgId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wisal.members:${orgId}`}, 0))`);
  return tx.select().from(memberships).where(eq(memberships.organizationId, orgId)).orderBy(memberships.userId).for('update');
}

/**
 * Départ d'un membre, seul chemin de retrait (espace client et équipe Wisal). Tout ce que la personne tenait de la structure
 * tombe dans la même transaction : adhésion, droit de recruteur, annonces publiées pour la structure (candidatures, CV et
 * dossier de cession compris), qui passent à son responsable. Ses annonces personnelles, et celles dont on ne peut pas dire à
 * qui elles sont (voir `listingsOf`), lui restent et sont détachées de la structure ; une cession douteuse attend l'équipe
 * (`holdListings`). `site` : annonces en ligne détachées ou retirées, à revalider sur le site après validation.
 */
export async function detachMember(tx: DbOrTx, orgId: string, userId: string): Promise<{ role: string; listings: string[]; kept: string[]; held: string[]; site: { rubric: string; slug: string }[] }> {
  // Verrou sur toutes les adhésions : un transfert de propriété simultané ne laisse pas la structure sans propriétaire
  const members = await lockMembers(tx, orgId);
  const member = members.find((m) => m.userId === userId);
  if (!member) throw AppError.notFound('Membre introuvable.');
  if (member.role === 'owner') throw AppError.badRequest('OWNER_REMOVAL', 'Le propriétaire ne peut pas être retiré : transférez d’abord la propriété.');
  await tx.delete(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
  await tx.update(organizationInvitations).set({ cancelledAt: new Date() }).where(and(eq(organizationInvitations.organizationId, orgId), eq(organizationInvitations.invitedById, userId), isNull(organizationInvitations.acceptedAt), isNull(organizationInvitations.cancelledAt)));
  const recruiter = await tx.delete(organizationRecruiters).where(and(eq(organizationRecruiters.organizationId, orgId), eq(organizationRecruiters.userId, userId))).returning({ id: organizationRecruiters.userId });
  await enqueueTuples(tx, { deletes: [{ user: userRef(userId), relation: member.role, object: orgRef(orgId) }, ...(recruiter.length ? [recruiterTuple(userId, orgId)] : [])] });
  await dropShares(tx, orgId, userId);
  const all = await listingsOf(tx, orgId, userId);
  const heir = await heirOf(tx, orgId, userId);
  const moved = heir ? all.filter((x) => !x.doubt).map((x) => x.listing.id) : [];
  // Une cession choisie pour la structure, mais que plus personne ne peut y recevoir, attend aussi (T8)
  const held = all.filter((x) => x.doubt === 'cession' || (x.listing.rubric === 'transfer' && !heir)).map((x) => x.listing);
  const kept = all.map((x) => x.listing).filter((l) => !moved.includes(l.id) && !held.includes(l));
  if (heir) await handOver(tx, moved, userId, heir.id);
  await unlink(tx, kept.map((l) => l.id), orgId);
  await holdListings(tx, held, orgId, userId);
  if (kept.length) await reportDoubt(tx, orgId, userId, heir?.id ?? null, kept, 'kept');
  if (held.length) await reportDoubt(tx, orgId, userId, heir?.id ?? null, held, 'held');
  return { role: member.role, listings: moved, kept: kept.map((l) => l.id), held: held.map((l) => l.id), site: [...kept, ...held].filter((l) => l.status === 'published') };
}

/**
 * Annonces douteuses d'une personne partie : gardées par elle, ou en attente. L'équipe peut trancher ; le responsable (et la personne,
 * pour une attente) est prévenu en termes neutres, sans titre ni nature : une vente confidentielle ne doit pas se deviner (R3).
 */
async function reportDoubt(tx: DbOrTx, orgId: string, userId: string, heirId: string | null, items: OrgListing[], kind: 'kept' | 'held'): Promise<void> {
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  const [u] = await tx.select({ firstName: users.firstName, lastName: users.lastName }).from(users).where(eq(users.id, userId));
  const vars = { structure: org!.name, nombre: items.length };
  const type = kind === 'held' ? 'organization.listing_on_hold' : 'organization.listings_kept';
  const text = await notifText(tx, kind === 'held' ? 'annonce_en_attente' : 'structure_annonces_gardees', vars);
  await notify(tx, [...(heirId ? [heirId] : []), ...(kind === 'held' ? [userId] : [])].map((id) => ({ userId: id, type, ...text })));
  await recordTeamEvent(tx, 'moderation_queue', {
    ...(await teamText(tx, kind === 'held' ? 'equipe.annonces_en_attente' : 'equipe.annonces_gardees', { ...vars, membre: `${u!.firstName} ${u!.lastName}`.trim() })),
    link: kind === 'held' ? '/transfer' : '/utilisateurs',
    payload: { kind: kind === 'held' ? 'listings_on_hold' : 'listings_kept', organizationId: orgId, memberId: userId, listings: items.map((l) => l.id) },
  });
}

/**
 * Décision de l'équipe sur une annonce en attente, ou restée à une personne partie avant cette règle (`aDecider` de la reprise) :
 * à la structure (son responsable la reçoit) ou à la personne. L'annonce reste retirée : à son destinataire de la remettre en ligne.
 */
export async function attributeListing(db: Db, listingId: string, to: 'organization' | 'person', actorId: string, ip?: string) {
  const { after, wasLive } = await db.transaction(async (tx) => {
    // Personne avant annonce, comme la suppression d'un compte : l'ordre inverse les ferait s'attendre sans fin (Z1)
    const [seen] = await tx.select({ ownerId: listings.ownerId }).from(listings).where(eq(listings.id, listingId));
    if (!seen) throw AppError.notFound('Annonce introuvable.');
    const [author] = await tx.select({ status: users.status }).from(users).where(eq(users.id, seen.ownerId)).for('share');
    const [l] = await tx.select().from(listings).where(eq(listings.id, listingId)).for('update');
    if (!l) throw AppError.notFound('Annonce introuvable.');
    if (l.ownerId !== seen.ownerId) throw AppError.conflict('LISTING_CHANGED', 'Cette annonce vient de changer de responsable : rechargez-la avant de décider.');
    let hold = holdOf(l);
    if (!hold && l.organizationId) {
      const [member] = await tx.select({ id: memberships.userId }).from(memberships).where(and(eq(memberships.organizationId, l.organizationId), eq(memberships.userId, l.ownerId)));
      if (!member) {
        hold = { organizationId: l.organizationId, memberId: l.ownerId };
        // Mêmes effets que pour un départ d'aujourd'hui : l'attente ferme tout, la décision ne rouvre que pour son destinataire
        await holdListings(tx, [l], l.organizationId, l.ownerId);
      }
    }
    if (!hold) throw AppError.conflict('NOTHING_TO_ATTRIBUTE', 'Cette annonce n’attend aucune décision.');
    const heir = to === 'organization' && hold.organizationId ? await heirOf(tx, hold.organizationId, hold.memberId) : null;
    if (to === 'organization' && !heir) throw AppError.conflict('NO_ACTIVE_MANAGER', 'Cette structure n’a aucun responsable actif : l’annonce ne peut pas lui être attribuée.');
    if (to === 'person' && author?.status !== 'active') throw AppError.conflict('MEMBER_INACTIVE', 'Ce compte n’est plus actif : l’annonce ne peut pas lui être attribuée, son dossier serait effacé.');
    const ownerId = heir?.id ?? hold.memberId;
    const organizationId = heir ? hold.organizationId : null;
    const [u] = await tx.update(listings).set({ status: 'archived', ownerId, organizationId, ...NOT_HELD, ...KEEP_DATE }).where(eq(listings.id, l.id)).returning();
    // Sortie de la corbeille avec la décision : son destinataire la remet en ligne, ou non (T1)
    await tx.delete(contentTrash).where(and(eq(contentTrash.targetType, 'listing'), eq(contentTrash.targetId, l.id)));
    await enqueueTuples(tx, {
      writes: [{ user: userRef(ownerId), relation: 'owner', object: `listing:${l.id}` }, ...(organizationId ? [{ user: orgRef(organizationId), relation: 'organization', object: `listing:${l.id}` }] : [])],
    });
    if (organizationId) await recordChosenOrganization(tx, actorId, l.id, organizationId);
    await notify(tx, { userId: ownerId, type: 'listing.attributed', ...(await notifText(tx, 'annonce_attribuee')), link: l.rubric === 'transfer' ? `/espace/cessions?annonce=${l.id}` : '/espace/annonces' });
    await audit(tx, { actorId, action: 'listing.attributed', targetType: 'listing', targetId: l.id, meta: { to, organizationId: hold.organizationId, memberId: hold.memberId, ownerId }, ip });
    return { after: u!, wasLive: l.status === 'published' ? l : null };
  });
  return { listing: after, wasLive };
}

type Person = { id: string; nom: string };
/** Une annonce de la reprise : qui l'a, qui la reprendrait, et pourquoi elle attend une décision. */
export type RepairItem = { annonce: string; titre: string; rubrique: string; statut: string; structure: string; de: Person; vers: Person | null; motif?: Doubt };
/** `enAttente` : annonces mises en attente sous l'ancien format (`details.decisionEnAttente`, 23/12/2026), passées dans leurs colonnes. */
export type DepartedReport = { enAttente: number; recruteurs: number; transferees: RepairItem[]; aDecider: RepairItem[] };

const person = (u: { id: string; firstName: string; lastName: string }): Person => ({ id: u.id, nom: `${u.firstName} ${u.lastName}`.trim() });

/** Ancien format d'attente repris (U9). Une structure disparue depuis n'est plus citée : l'annonce attend quand même. */
async function repairOldHolds(db: Db, apply: boolean): Promise<number> {
  const old = sql`${listings.details} ? 'decisionEnAttente'`;
  if (!apply) return (await db.select({ id: listings.id }).from(listings).where(old)).length;
  return db.transaction(async (tx) => {
    const hold = sql`${listings.details}->'decisionEnAttente'`;
    const rows = await tx
      .update(listings)
      .set({ heldAt: sql`coalesce(${listings.heldAt}, (${hold}->>'since')::timestamptz, now())`, heldOrganizationId: sql`coalesce(${listings.heldOrganizationId}, (select o.id from organizations o where o.id::text = ${hold}->>'organizationId'))`, details: sql`${listings.details} - 'decisionEnAttente'`, ...KEEP_DATE })
      .where(old)
      .returning({ id: listings.id });
    for (const { id } of rows) await audit(tx, { action: 'listing.hold_repaired', targetType: 'listing', targetId: id });
    return rows.length;
  });
}

/**
 * Reprise des départs d'avant le 23/12/2026 : droits de recruteur et annonces restés à des personnes qui ne sont plus
 * membres. Idempotent. `apply: false` donne la même liste sans rien écrire. Les cas douteux (`aDecider`) ne sont jamais
 * modifiés : l'équipe tranche dans l'admin.
 */
export async function repairDepartedMembers(db: Db, opts: { apply: boolean }): Promise<DepartedReport> {
  const memberOf = (orgId: typeof listings.organizationId | typeof organizationRecruiters.organizationId, userId: typeof listings.ownerId | typeof organizationRecruiters.userId) =>
    db.select({ x: sql`1` }).from(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
  const recruiters = await db.select().from(organizationRecruiters).where(notExists(memberOf(organizationRecruiters.organizationId, organizationRecruiters.userId)));
  const report: DepartedReport = { enAttente: await repairOldHolds(db, opts.apply), recruteurs: recruiters.length, transferees: [], aDecider: [] };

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
