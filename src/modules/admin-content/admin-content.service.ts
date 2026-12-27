/**
 * Contenus des rubriques gérés par l'équipe Wisal de A à Z (agent ADMIN-CRUD, 18/12/2026) :
 * annonces Immobilier, Cession et Emploi (offres, stages, premiers emplois Campus), formations, pages CMS.
 * Création au nom d'un utilisateur, modification de tous les champs, publication/retrait, demande de correction,
 * archivage, corbeille 30 jours (restauration à l'identique), suppression définitive (super admin), export CSV,
 * actions groupées et historique avant/après.
 *
 * Règles métier conservées : position = épingle confirmée (seul le place_id Google est gardé), photo obligatoire
 * pour publier une annonce Immobilier ou Cession, prix en MAD entiers comme dans les rubriques, revalidation du site.
 */
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  academyCourses,
  academyRegistrations,
  academySessions,
  accessRequests,
  cmsPages,
  contentTrash,
  favorites,
  jobApplications,
  listingPhotos,
  listingPromotions,
  listings,
  memberships,
  organizations,
  promotionOrders,
  users,
  auditLogs,
  documents,
  type Listing,
} from '../../db/schema.js';
import { releaseDocumentFiles, supprimerDocuments } from '../documents/documents.service.js';
import { storage } from '../../shared/storage/storage.js';
import { vraiesPhotos } from '../uploads/origine.js';
import { cmsTags, requestSiteRevalidation } from '../../shared/revalidate.js';
import { fusionnerDetails } from '../../shared/validation/effacable.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { orgRef, PLATFORM, userRef, enqueueTuples } from '../authz/authz.service.js';
import { revalidateListings } from '../listings/listings.revalidate.js';
import { assertNotHeld, notHeld } from '../listings/listings.hold.js';
import { assertPriceUnit, createListing, LISTING_TTL_DAYS, slugAfterEdit } from '../listings/listings.service.js';
import { purgeEndedInvitations } from '../organizations/organizations.invitations.js';
import { assertManagesForStaff, attributeListing, recordChosenOrganization } from '../organizations/organizations.members.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { uniqueSlug } from '../../shared/utils/slug.js';
import { resolveUserTags, setContentTags, tagsOfOne } from '../tags/tags.service.js';
import { imageFileKeys } from '../uploads/images.js';
import { assertNoAttendees } from '../academy/academy.service.js';
import { purgeRetention } from '../privacy/retention.service.js';
import { resumeErasures } from '../account/account.erasure.js';
import { auditChange } from './admin-content.audit.js';
import { MORE_TRASH_TYPES } from './admin-content.trash-types.js';
import { closeAllAccess } from '../transfer/transfer.access.js';
import { compteSupprime, putInTrash, trashDays, trashOf } from './admin-content.trash.js';

export { trashDays };
import { LISTING_RUBRICS, type ListingRubric, type ListingQuery, type CourseQuery, rubricSchemas } from './admin-content.schema.js';

/** Tags dérivés des champs structurés (mêmes clés que les routes des rubriques). */
const specialtyKeys = (list: unknown) => (Array.isArray(list) ? list.map((k) => `career.specialty:${String(k)}`) : undefined);
const themeKeys = (theme: unknown) => (typeof theme === 'string' ? [`academy.theme:${theme}`] : undefined);
const DAY = 24 * 3600_000;
const like = (q: string) => `%${likeEscape(q)}%`;
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Rubriques sans photo obligatoire à la publication (offres d'emploi). */
const PHOTO_OPTIONAL = new Set<ListingRubric>(['career']);
/** Lien de l'espace annonceur par rubrique (notifications). */
const OWNER_LINK: Record<ListingRubric, (id: string) => string> = {
  immo: () => `/espace/annonces`,
  transfer: () => `/espace/annonces`,
  career: (id) => `/espace/career/offres/${id}`,
};

// ======================================================================= Propriétaires

/** Recherche d'un compte (non équipe) au nom duquel créer un contenu, avec ses structures administrées. */
export async function searchOwners(db: Db, q: string, limit = 20) {
  const l = like(q);
  const rows = await db
    .select({ id: users.id, email: users.email, firstName: users.firstName, lastName: users.lastName, accountType: users.accountType, status: users.status })
    .from(users)
    .where(and(eq(users.kind, 'customer'), isUuid(q) ? eq(users.id, q) : or(ilike(users.email, l), ilike(users.firstName, l), ilike(users.lastName, l), sql`(${users.firstName} || ' ' || ${users.lastName}) ilike ${l}`)))
    .orderBy(asc(users.email))
    .limit(limit);
  const orgs = rows.length
    ? await db
        .select({ userId: memberships.userId, id: organizations.id, name: organizations.name, type: organizations.type, role: memberships.role })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
        .where(inArray(memberships.userId, rows.map((r) => r.id)))
    : [];
  return rows.map((r) => ({ ...r, name: `${r.firstName} ${r.lastName}`, organizations: orgs.filter((o) => o.userId === r.id).map(({ userId: _u, ...o }) => o) }));
}

/** Structures (organismes de formation, cabinets…) au nom desquelles créer un contenu. */
export async function searchOrganizations(db: Db, q: string | undefined, type: string | undefined, limit = 20) {
  return db
    .select({ id: organizations.id, name: organizations.name, type: organizations.type, city: organizations.city, verificationStatus: organizations.verificationStatus })
    .from(organizations)
    .where(and(type ? sql`${organizations.type} = ${type}` : undefined, q ? (isUuid(q) ? eq(organizations.id, q) : ilike(organizations.name, like(q))) : undefined))
    .orderBy(asc(organizations.name))
    .limit(limit);
}

async function ownerOr400(db: DbOrTx, ownerId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, ownerId));
  if (!u || u.kind !== 'customer') throw AppError.badRequest('OWNER_NOT_FOUND', 'Compte introuvable : choisissez l’utilisateur au nom duquel publier.');
  if (u.status === 'disabled') throw AppError.badRequest('OWNER_DISABLED', 'Ce compte est désactivé.');
  return u;
}

// ======================================================================= Corbeille (commun)

export async function listTrash(db: Db, q: { type?: string | undefined; rubric?: string | undefined; q?: string | undefined; limit: number; offset: number; wisalOnly?: string[] }) {
  // Rédaction (tech-01) : contenus de Wisal et catalogue seulement ; formations d'organismes et annonces exclues
  const wisalOnly = q.wisalOnly
    ? and(
        inArray(contentTrash.targetType, q.wisalOnly),
        sql`(${contentTrash.targetType} <> 'academy_course' or exists (select 1 from academy_courses c where c.id = ${contentTrash.targetId} and c.organization_id is null))`,
      )
    : undefined;
  const where = and(wisalOnly, q.type ? eq(contentTrash.targetType, q.type) : undefined, q.rubric ? eq(contentTrash.rubric, q.rubric) : undefined, q.q ? ilike(contentTrash.title, like(q.q)) : undefined);
  const [rows, [total]] = await Promise.all([
    db
      .select({ t: contentTrash, deletedBy: sql<string | null>`(select u.first_name || ' ' || u.last_name from users u where u.id = ${contentTrash.deletedById})` })
      .from(contentTrash)
      .where(where)
      .orderBy(desc(contentTrash.deletedAt))
      .limit(q.limit)
      .offset(q.offset),
    db.select({ n: count() }).from(contentTrash).where(where),
  ]);
  return { items: rows.map(({ t, deletedBy }) => ({ ...t, snapshot: undefined, deletedBy })), total: total?.n ?? 0, retentionDays: await trashDays(db) };
}

export async function restoreFromTrash(db: Db, trashId: string, actorId: string, ip?: string) {
  const [t] = await db.select().from(contentTrash).where(eq(contentTrash.id, trashId));
  if (!t) throw AppError.notFound('Élément introuvable dans la corbeille.');
  if (t.targetType === 'listing') return restoreListing(db, t.targetId, actorId, ip);
  if (t.targetType === 'academy_course') return restoreCourse(db, t.targetId, actorId, ip);
  if (t.targetType === 'cms_page') return restorePage(db, t.targetId, actorId, ip);
  const more = MORE_TRASH_TYPES[t.targetType];
  if (more) return more.restore(db, t.targetId, actorId, ip);
  throw AppError.badRequest('UNKNOWN_TYPE', 'Type de contenu inconnu.');
}

export async function purgeFromTrash(db: Db, trashId: string, actorId: string | null, ip?: string) {
  const [t] = await db.select().from(contentTrash).where(eq(contentTrash.id, trashId));
  if (!t) throw AppError.notFound('Élément introuvable dans la corbeille.');
  if (t.targetType === 'listing') await purgeListing(db, t, actorId, ip);
  else if (t.targetType === 'academy_course') await purgeCourse(db, t, actorId, ip);
  else if (t.targetType === 'cms_page') await purgePage(db, t, actorId, ip);
  else if (MORE_TRASH_TYPES[t.targetType]) await MORE_TRASH_TYPES[t.targetType]!.purge(db, t, actorId, ip);
  else throw AppError.badRequest('UNKNOWN_TYPE', 'Type de contenu inconnu.');
  return { purged: true };
}

/** Tâche quotidienne (worker) : suppression définitive des éléments dont la date d’effacement (réglage `trash.retentionDays` au moment de la suppression) est passée. */
export async function purgeExpiredTrash(db: Db, now = new Date()) {
  const due = await db.select({ id: contentTrash.id }).from(contentTrash).where(lte(contentTrash.purgeAfter, now)).limit(500);
  let purged = 0;
  let kept = 0;
  for (const d of due) {
    try {
      await purgeFromTrash(db, d.id, null);
      purged++;
    } catch {
      kept++; // ex. paiement rattaché : reste dans la corbeille, visible par l'équipe
    }
  }
  // Comptes supprimés : fichiers non effacés et bons de laboratoire terminés depuis (A11-4) ; échecs et reprise au journal technique
  await resumeErasures(db);
  await purgeEndedInvitations(db);
  await purgeRetention(db, now);
  return { purged, kept };
}

// ======================================================================= Historique

export async function history(db: Db, targetType: string, targetId: string) {
  const rows = await db
    .select({ id: auditLogs.id, action: auditLogs.action, meta: auditLogs.meta, createdAt: auditLogs.createdAt, actorId: auditLogs.actorId, actorName: sql<string | null>`(select u.first_name || ' ' || u.last_name from users u where u.id = ${auditLogs.actorId})` })
    .from(auditLogs)
    .where(and(eq(auditLogs.targetType, targetType), eq(auditLogs.targetId, targetId)))
    .orderBy(desc(auditLogs.createdAt))
    .limit(200);
  return { items: rows };
}

// ======================================================================= Annonces (Immobilier, Cession, Emploi)

function listingWhere(q: ListingQuery): SQL | undefined {
  const inTrash = sql`exists (select 1 from content_trash t where t.target_type = 'listing' and t.target_id = ${listings.id})`;
  return and(
    inArray(listings.rubric, q.rubric ? [q.rubric] : [...LISTING_RUBRICS]),
    q.status ? eq(listings.status, q.status) : undefined,
    q.transaction ? eq(listings.transaction, q.transaction) : undefined,
    q.category ? eq(listings.category, q.category) : undefined,
    q.experienceLevel ? sql`${listings.details}->>'experienceLevel' = ${q.experienceLevel}` : undefined,
    q.ownerId ? eq(listings.ownerId, q.ownerId) : undefined,
    q.city ? ilike(listings.city, like(q.city)) : undefined,
    q.q
      ? or(ilike(listings.title, like(q.q)), ilike(listings.city, like(q.q)), ilike(listings.slug, like(q.q)), sql`exists (select 1 from users u where u.id = ${listings.ownerId} and u.email ilike ${like(q.q)})`, isUuid(q.q) ? eq(listings.id, q.q) : undefined)
      : undefined,
    q.held === undefined ? undefined : q.held ? isNotNull(listings.heldAt) : notHeld,
    q.trash === 'only' ? inTrash : q.trash === 'include' || q.held ? undefined : sql`not ${inTrash}`,
  );
}

const listingSelect = {
  l: listings,
  ownerEmail: users.email,
  ownerName: sql<string>`${users.firstName} || ' ' || ${users.lastName}`,
  organizationName: organizations.name,
  /** Structure dont la personne est partie, pour une annonce en attente d'attribution. */
  heldOrganizationName: sql<string | null>`(select o.name from organizations o where o.id = ${listings.heldOrganizationId})`,
  photos: sql<number>`(select count(*)::int from listing_photos p where p.listing_id = ${listings.id} and p.origine in ('photo', 'partenaire'))`,
  trashId: sql<string | null>`(select t.id from content_trash t where t.target_type = 'listing' and t.target_id = ${listings.id})`,
};

export async function listListings(db: Db, q: ListingQuery) {
  const where = listingWhere(q);
  const order = q.sort === 'created' ? desc(listings.createdAt) : q.sort === 'title' ? asc(listings.title) : desc(listings.updatedAt);
  const [rows, [total]] = await Promise.all([
    db.select(listingSelect).from(listings).innerJoin(users, eq(users.id, listings.ownerId)).leftJoin(organizations, eq(organizations.id, listings.organizationId)).where(where).orderBy(order).limit(q.limit).offset(q.offset),
    db.select({ n: count() }).from(listings).where(where),
  ]);
  return { items: rows.map(({ l, ...r }) => ({ ...l, ...r })), total: total?.n ?? 0 };
}

async function listingOr404(db: DbOrTx, id: string): Promise<Listing> {
  const [l] = await db.select().from(listings).where(and(eq(listings.id, id), inArray(listings.rubric, [...LISTING_RUBRICS])));
  if (!l) throw AppError.notFound('Annonce introuvable.');
  return l;
}

/** Effets d'une suppression définitive (affichés dans la confirmation). */
export async function listingImpact(db: DbOrTx, id: string) {
  const n = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  return {
    photos: await n(db.select({ n: count() }).from(listingPhotos).where(eq(listingPhotos.listingId, id))),
    favorites: await n(db.select({ n: count() }).from(favorites).where(eq(favorites.listingId, id))),
    applications: await n(db.select({ n: count() }).from(jobApplications).where(eq(jobApplications.listingId, id))),
    accessRequests: await n(db.select({ n: count() }).from(accessRequests).where(eq(accessRequests.listingId, id))),
    promotions: await n(db.select({ n: count() }).from(listingPromotions).where(eq(listingPromotions.listingId, id))),
    paidOrders: await n(db.select({ n: count() }).from(promotionOrders).where(and(eq(promotionOrders.listingId, id), eq(promotionOrders.status, 'paid')))),
  };
}

export async function getListing(db: Db, id: string) {
  const [row] = await db.select(listingSelect).from(listings).innerJoin(users, eq(users.id, listings.ownerId)).leftJoin(organizations, eq(organizations.id, listings.organizationId)).where(eq(listings.id, id));
  if (!row || !(LISTING_RUBRICS as readonly string[]).includes(row.l.rubric)) throw AppError.notFound('Annonce introuvable.');
  const photos = await db.select().from(listingPhotos).where(eq(listingPhotos.listingId, id)).orderBy(asc(listingPhotos.position));
  const trash = row.trashId ? await trashOf(db, 'listing', id) : null;
  const { l, ...rest } = row;
  return {
    ...l,
    ...rest,
    photoItems: photos.map((p) => ({ id: p.id, large: storage.publicUrl(`${p.storageKey}-lg.webp`), small: storage.publicUrl(`${p.storageKey}-sm.webp`), width: p.width, height: p.height, origine: p.origine })),
    trash: trash ? { id: trash.id, deletedAt: trash.deletedAt, purgeAfter: trash.purgeAfter, previousStatus: trash.previousStatus, reason: trash.reason } : null,
    impact: await listingImpact(db, id),
    tags: l.rubric === 'career' ? await tagsOfOne(db, 'listing', id) : [],
  };
}

/** Position : épingle confirmée obligatoire avec des coordonnées ; seul le place_id Google est conservé. */
function locationPatch(data: Record<string, unknown>) {
  const { locationConfirmed, placeId, lat, lng, ...rest } = data as { locationConfirmed?: boolean; placeId?: string; lat?: number | null; lng?: number | null } & Record<string, unknown>;
  if (lat === undefined && lng === undefined) {
    if (placeId !== undefined) throw AppError.badRequest('LOCATION_NOT_CONFIRMED', 'Confirmez la position sur la carte.');
    return { rest, location: {} };
  }
  if (lat === null && lng === null) return { rest, location: { lat: null, lng: null, placeId: null, locationSource: null } };
  if (lat == null || lng == null) throw AppError.badRequest('INVALID_LOCATION', 'Latitude et longitude vont ensemble.');
  if (locationConfirmed !== true) throw AppError.badRequest('LOCATION_NOT_CONFIRMED', 'Confirmez la position sur la carte.');
  return { rest, location: { lat, lng, placeId: placeId ?? null, locationSource: 'pin_confirmed' } };
}

/** Rattachement à une structure : seulement une structure dont le propriétaire est membre. */
export async function createListingForOwner(
  db: Db,
  input: { rubric: ListingRubric; ownerId: string; organizationId?: string | null | undefined; data: Record<string, unknown> },
  actorId: string,
  ip?: string,
) {
  const owner = await ownerOr400(db, input.ownerId);
  const schemas = rubricSchemas[input.rubric];
  const { tags: tagSlugs, ...data } = schemas.create.parse(input.data) as Parameters<typeof createListing>[3] & { tags?: string[] };
  // erreur-dynamique : message de l'écran équipe (création pour un client), propre à chaque rubrique
  if (!schemas.ownerTypes.has(owner.accountType)) throw AppError.badRequest('OWNER_TYPE', schemas.ownerTypesMessage);
  if (input.rubric === 'transfer' && ((data.transaction === 'wanted') !== (owner.accountType === 'buyer'))) {
    throw AppError.badRequest('INVALID_TRANSACTION', 'Un praticien publie une cession, un repreneur publie une recherche.');
  }
  const extra = input.rubric === 'transfer' ? (id: string) => [{ user: `listing:${id}`, relation: 'deal', object: `data_room:${id}` }] : undefined;
  // L'équipe dit au nom de qui, comme la personne (R3) ; rôle relu dans la transaction qui crée l'annonce (Q1)
  const l = await createListing(db, input.rubric, owner.id, input.organizationId !== undefined ? { ...data, organizationId: input.organizationId } : data, extra, actorId);
  if (input.rubric === 'career') {
    const chosen = await resolveUserTags(db, 'listing', tagSlugs ?? []);
    await setContentTags(db, 'listing', l.id, { manual: chosen, derivedKeys: specialtyKeys((data.details as { specialties?: string[] }).specialties) ?? [] });
  }
  await auditChange(db, { actorId, action: 'listing.created_by_staff', targetType: 'listing', targetId: l.id, after: l as unknown as Record<string, unknown>, ip, extra: { onBehalfOf: owner.id } });
  return l;
}

export async function updateListingByStaff(db: Db, id: string, raw: Record<string, unknown>, organizationId: string | null | undefined, actorId: string, ip?: string) {
  const schemas = rubricSchemas[(await listingOr404(db, id)).rubric as ListingRubric];
  const { tags: tagSlugs, ...patch } = schemas.update.parse(raw) as Record<string, unknown> & { tags?: string[] };
  const { rest, location } = locationPatch(patch);
  // Base et droits dans la même transaction (A09-14)
  const { before, after } = await db.transaction(async (tx) => {
    // Adhésion verrouillée avant l'annonce, ordre commun : un départ ou une suppression de compte simultanés ne s'attendent pas sans fin
    const lue = await listingOr404(tx, id);
    const rattache = organizationId && organizationId !== lue.organizationId ? organizationId : null;
    if (rattache) await assertManagesForStaff(tx, lue.ownerId, rattache);
    // Relue sous verrou : un départ simultané a pu la mettre en attente, ou l'annonceur modifier d'autres détails (T5)
    const [before] = await tx.select().from(listings).where(eq(listings.id, id)).for('update');
    if (!before) throw AppError.notFound('Annonce introuvable.');
    // Adhésion vérifiée pour un autre propriétaire, ou pas vérifiée : l'annonce a bougé entre les deux lectures
    if (organizationId && organizationId !== before.organizationId && (!rattache || before.ownerId !== lue.ownerId)) throw AppError.conflict('LISTING_CHANGED', 'Cette annonce vient de changer de responsable ou de structure. Rechargez la page, puis recommencez.');
    const details = rest.details ? { details: fusionnerDetails(before.details, rest.details as Record<string, unknown>) } : {};
    if (organizationId !== undefined) assertNotHeld(before);
    assertPriceUnit(before, rest as Partial<Listing>);
    const [row] = await tx
      .update(listings)
      .set({ ...(rest as Partial<Listing>), ...details, ...(location as Partial<Listing>), ...slugAfterEdit(before, rest as Partial<Listing>), ...(organizationId !== undefined ? { organizationId } : {}) })
      .where(eq(listings.id, id))
      .returning();
    // Structure confirmée, même inchangée : c'est un choix (T11)
    if (organizationId) await recordChosenOrganization(tx, actorId, id, organizationId);
    if (organizationId !== undefined && organizationId !== before.organizationId) {
      await enqueueTuples(tx, {
        writes: organizationId ? [{ user: orgRef(organizationId), relation: 'organization', object: `listing:${id}` }] : [],
        deletes: before.organizationId ? [{ user: orgRef(before.organizationId), relation: 'organization', object: `listing:${id}` }] : [],
      });
    }
    return { before, after: row };
  });
  if (before.rubric === 'career') {
    const chosen = tagSlugs ? await resolveUserTags(db, 'listing', tagSlugs) : undefined;
    await setContentTags(db, 'listing', id, { manual: chosen, derivedKeys: specialtyKeys((rest.details as { specialties?: string[] } | undefined)?.specialties) });
  }
  await auditChange(db, { actorId, action: 'listing.updated_by_staff', targetType: 'listing', targetId: id, before: before as unknown as Record<string, unknown>, after: after as unknown as Record<string, unknown>, ip });
  if (before.status === 'published') await revalidateListings([before, after!]);
  return after!;
}

const publishValues = () => {
  const now = new Date();
  return { status: 'published' as const, publishedAt: now, expiresAt: new Date(now.getTime() + LISTING_TTL_DAYS * DAY), expiryReminderAt: null, rejectionReason: null };
};

export type ListingAction = 'publish' | 'unpublish' | 'request_changes' | 'archive';

export async function setListingStatus(db: Db, id: string, action: ListingAction, reason: string | undefined, actorId: string, ip?: string) {
  const before = await listingOr404(db, id);
  assertNotHeld(before);
  if (await trashOf(db, 'listing', id)) throw AppError.conflict('IN_TRASH', 'Restaurez d’abord cette annonce depuis la corbeille.');
  const rubric = before.rubric as ListingRubric;
  let values: Partial<Listing>;
  if (action === 'publish') {
    if (!PHOTO_OPTIONAL.has(rubric)) {
      const [{ n }] = (await db.select({ n: count() }).from(listingPhotos).where(and(eq(listingPhotos.listingId, id), vraiesPhotos(listingPhotos.origine)))) as [{ n: number }];
      if (n < 1) throw AppError.badRequest('PHOTO_REQUIRED', 'Ajoutez au moins une photo avant de publier.');
    }
    values = { ...publishValues(), moderatedById: actorId };
  } else if (action === 'unpublish') {
    if (!['published', 'pending_review', 'expired'].includes(before.status)) throw AppError.conflict('INVALID_STATUS', 'Seule une annonce en ligne, en attente ou expirée peut être retirée.');
    values = { status: 'draft' };
  } else if (action === 'request_changes') {
    if (!reason) throw AppError.badRequest('REASON_REQUIRED', 'Indiquez ce que l’annonceur doit corriger.');
    if (!['published', 'pending_review', 'draft', 'expired'].includes(before.status)) throw AppError.conflict('INVALID_STATUS', 'Cette annonce ne peut pas être renvoyée en correction.');
    values = { status: 'rejected', rejectionReason: reason, moderatedById: actorId };
  } else {
    values = { status: 'archived' };
  }
  const after = await db.transaction(async (tx) => {
    const [now] = await tx.select().from(listings).where(eq(listings.id, id)).for('update');
    if (now) assertNotHeld(now);
    const [u] = await tx.update(listings).set(values).where(eq(listings.id, id)).returning();
    // Cession retirée, ou remise en ligne après un retrait : le cédant doit (re)donner son accord à chaque repreneur
    if (action === 'archive' || before.status === 'archived') await closeAllAccess(tx, u!, actorId);
    return u!;
  });
  await auditChange(db, { actorId, action: `listing.${action}_by_staff`, targetType: 'listing', targetId: id, before: before as unknown as Record<string, unknown>, after: after as unknown as Record<string, unknown>, ip, extra: reason ? { reason } : undefined });
  const msg: Record<ListingAction, string> = { publish: 'listing.published', unpublish: 'listing.unpublished', request_changes: 'listing.rejected', archive: 'listing.archived' };
  await notify(db, { userId: before.ownerId, type: msg[action], title: (await notifText(db, `annonce_${action}`)).title, body: reason ?? before.title, link: OWNER_LINK[rubric](id) });
  if (before.status === 'published' || after!.status === 'published') await revalidateListings([after!]);
  return after!;
}

/** Cession en attente : attribuée à la structure ou à la personne partie (R3). */
export async function decideAttribution(db: Db, id: string, to: 'organization' | 'person', actorId: string, ip?: string) {
  const { listing, wasLive } = await attributeListing(db, id, to, actorId, ip);
  if (wasLive) await revalidateListings([wasLive]);
  return listing;
}

export async function trashListing(db: Db, id: string, reason: string | undefined, actorId: string, ip?: string) {
  const before = await listingOr404(db, id);
  const after = await db.transaction(async (tx) => {
    const [now] = await tx.select({ heldAt: listings.heldAt, heldOrganizationId: listings.heldOrganizationId, ownerId: listings.ownerId }).from(listings).where(eq(listings.id, id)).for('update');
    // La corbeille efface le dossier après son délai : jamais avant la décision (R3)
    if (now) assertNotHeld(now);
    await putInTrash(tx, { targetType: 'listing', targetId: id, rubric: before.rubric, title: before.title, previousStatus: before.status, reason, snapshot: before, actorId });
    const [u] = await tx.update(listings).set({ status: 'archived' }).where(eq(listings.id, id)).returning();
    await closeAllAccess(tx, u!, actorId);
    await auditChange(tx, { actorId, action: 'listing.trashed', targetType: 'listing', targetId: id, before: { status: before.status }, after: { status: 'archived' }, ip, extra: { reason: reason ?? null, purgeInDays: await trashDays(tx) } });
    return u!;
  });
  if (before.status === 'published') await revalidateListings([before]);
  return after;
}

export async function restoreListing(db: Db, id: string, actorId: string, ip?: string) {
  const after = await db.transaction(async (tx) => {
    // Annonce verrouillée avant la corbeille, comme la purge (purgeListing) : pas d'attente croisée entre les deux
    const [before] = await tx.select().from(listings).where(eq(listings.id, id)).for('update');
    if (!before) throw AppError.notFound('Annonce introuvable.');
    const t = await trashOf(tx, 'listing', id);
    if (!t) throw AppError.conflict('NOT_IN_TRASH', 'Cette annonce n’est pas dans la corbeille.');
    const prev = t.previousStatus as Listing['status'];
    // Une annonce publiée revient en ligne pour une durée complète ; sinon elle retrouve son statut
    // En attente d'une décision : elle sort de la corbeille mais reste retirée (T1)
    // Annonceur parti entre-temps : pareil, plus personne n'y répondrait
    const values: Partial<Listing> = before.heldAt || (await compteSupprime(tx, before.ownerId)) ? { status: 'archived' } : prev === 'published' ? publishValues() : { status: prev };
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    const [u] = await tx.update(listings).set(values).where(eq(listings.id, id)).returning();
    await closeAllAccess(tx, u!, actorId);
    await auditChange(tx, { actorId, action: 'listing.restored', targetType: 'listing', targetId: id, before: { status: before.status }, after: { status: u!.status }, ip });
    return u!;
  });
  if (after.status === 'published') await revalidateListings([after]);
  return after;
}

async function purgeListing(db: Db, t: typeof contentTrash.$inferSelect, actorId: string | null, ip?: string) {
  const { docKeys, photos } = await db.transaction(async (tx) => {
    // Contrôles sous verrou, dans la même transaction que la suppression : ni annonce remise en ligne, ni paiement perdus
    const [l] = await tx.select().from(listings).where(eq(listings.id, t.targetId)).for('update');
    // Restaurée par l'équipe depuis la lecture de la corbeille
    if (!(await trashOf(tx, 'listing', t.targetId))) throw AppError.conflict('NOT_IN_TRASH', 'Cette annonce n’est pas dans la corbeille.');
    // Le dossier d'une annonce en attente n'est jamais effacé : elle reste dans la corbeille jusqu'à la décision (T1)
    if (l) assertNotHeld(l);
    if (l && l.status !== 'archived') throw AppError.conflict('NOT_ARCHIVED', 'Cette annonce n’est plus archivée : elle n’est pas supprimée. Restaurez-la depuis la corbeille.');
    const impact = await listingImpact(tx, t.targetId);
    if (impact.paidOrders > 0) throw AppError.conflict('HAS_PAYMENTS', 'Annonce liée à un paiement « À la une » : elle reste archivée pour la comptabilité.');
    const photos = await tx.select().from(listingPhotos).where(eq(listingPhotos.listingId, t.targetId));
    // Documents rattachés à l'annonce (data room de cession, CV joints aux candidatures) : effacés avec elle (stockage léger)
    const docs = await supprimerDocuments(tx, and(inArray(documents.contextType, ['data_room', 'career_application']), eq(documents.contextId, t.targetId)), actorId);
    await tx.delete(listings).where(eq(listings.id, t.targetId)); // photos, favoris, candidatures, demandes d'accès, mises en avant : en cascade
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    if (l) {
      await enqueueTuples(tx, {
        deletes: [
          { user: PLATFORM, relation: 'platform', object: `listing:${l.id}` },
          { user: userRef(l.ownerId), relation: 'owner', object: `listing:${l.id}` },
        ],
      });
    }
    await auditChange(tx, { actorId, action: 'listing.purged', targetType: 'listing', targetId: t.targetId, ip, extra: { title: t.title, rubric: t.rubric, automatic: actorId === null, impact, documents: docs.length } });
    return { docKeys: docs.map((d) => d.storageKey), photos };
  });
  await releaseDocumentFiles(db, docKeys);
  // Grande taille, vignette et variantes de largeur (WebP, AVIF)
  for (const p of photos) for (const k of imageFileKeys(p.storageKey)) await storage.delete('public', k).catch(() => undefined);
}

// ======================================================================= Formations (Academy)

/** Formations proposées par Wisal (sans organisme) : seules visibles par la rédaction (tech-01). */
type CourseFilter = CourseQuery & { wisalOnly?: boolean };

/** Formation proposée par Wisal (aucun organisme) ? Introuvable → 404. */
export async function isWisalCourse(db: DbOrTx, courseId: string): Promise<boolean> {
  const [c] = await db.select({ organizationId: academyCourses.organizationId }).from(academyCourses).where(eq(academyCourses.id, courseId));
  if (!c) throw AppError.notFound('Formation introuvable.');
  return c.organizationId === null;
}

/** Formation d'une session (404 si la session n'existe pas). */
export async function courseIdOfSession(db: DbOrTx, sessionId: string): Promise<string> {
  const [r] = await db.select({ courseId: academySessions.courseId }).from(academySessions).where(eq(academySessions.id, sessionId));
  if (!r) throw AppError.notFound('Session introuvable.');
  return r.courseId;
}

/** Élément de corbeille d'un type autorisé à la rédaction (formation : seulement celles de Wisal). */
export async function isWisalTrashItem(db: Db, trashId: string, types: string[]): Promise<boolean> {
  const [t] = await db.select().from(contentTrash).where(eq(contentTrash.id, trashId));
  if (!t) throw AppError.notFound('Élément introuvable dans la corbeille.');
  if (!types.includes(t.targetType)) return false;
  return t.targetType === 'academy_course' ? isWisalCourse(db, t.targetId) : true;
}

function courseWhere(q: CourseFilter): SQL | undefined {
  const inTrash = sql`exists (select 1 from content_trash t where t.target_type = 'academy_course' and t.target_id = ${academyCourses.id})`;
  return and(
    q.status ? eq(academyCourses.status, q.status) : undefined,
    q.format ? eq(academyCourses.format, q.format) : undefined,
    q.theme ? eq(academyCourses.theme, q.theme) : undefined,
    q.organizationId ? eq(academyCourses.organizationId, q.organizationId) : undefined,
    q.wisalOnly ? isNull(academyCourses.organizationId) : undefined,
    q.q ? or(ilike(academyCourses.title, like(q.q)), ilike(academyCourses.slug, like(q.q)), isUuid(q.q) ? eq(academyCourses.id, q.q) : undefined) : undefined,
    q.trash === 'only' ? inTrash : q.trash === 'include' ? undefined : sql`not ${inTrash}`,
  );
}

const courseSelect = {
  c: academyCourses,
  organizationName: organizations.name,
  authorEmail: users.email,
  upcomingSessions: sql<number>`(select count(*)::int from academy_sessions s where s.course_id = ${academyCourses.id} and s.status = 'scheduled' and s.starts_at > now())`,
  registrations: sql<number>`(select count(*)::int from academy_registrations r where r.course_id = ${academyCourses.id} and r.status in ('confirmed','attended','pending_payment'))`,
  trashId: sql<string | null>`(select t.id from content_trash t where t.target_type = 'academy_course' and t.target_id = ${academyCourses.id})`,
};

export async function listCourses(db: Db, q: CourseFilter) {
  const where = courseWhere(q);
  const [rows, [total]] = await Promise.all([
    db.select(courseSelect).from(academyCourses).leftJoin(organizations, eq(organizations.id, academyCourses.organizationId)).innerJoin(users, eq(users.id, academyCourses.createdById)).where(where).orderBy(desc(academyCourses.updatedAt)).limit(q.limit).offset(q.offset),
    db.select({ n: count() }).from(academyCourses).where(where),
  ]);
  return { items: rows.map(({ c, ...r }) => ({ ...c, ...r, organizationName: r.organizationName ?? 'Wisal' })), total: total?.n ?? 0 };
}

async function courseOr404(db: DbOrTx, id: string) {
  const [c] = await db.select().from(academyCourses).where(eq(academyCourses.id, id));
  if (!c) throw AppError.notFound('Formation introuvable.');
  return c;
}

export async function courseImpact(db: DbOrTx, id: string) {
  const [s] = await db.select({ n: count() }).from(academySessions).where(eq(academySessions.courseId, id));
  const [r] = await db.select({ n: count() }).from(academyRegistrations).where(eq(academyRegistrations.courseId, id));
  const [p] = await db.select({ n: count() }).from(academyRegistrations).where(and(eq(academyRegistrations.courseId, id), eq(academyRegistrations.paidOnline, true)));
  return { sessions: s?.n ?? 0, registrations: r?.n ?? 0, paidRegistrations: p?.n ?? 0 };
}

export async function getCourseForStaff(db: Db, id: string) {
  const [row] = await db.select(courseSelect).from(academyCourses).leftJoin(organizations, eq(organizations.id, academyCourses.organizationId)).innerJoin(users, eq(users.id, academyCourses.createdById)).where(eq(academyCourses.id, id));
  if (!row) throw AppError.notFound('Formation introuvable.');
  const sessions = await db.select().from(academySessions).where(eq(academySessions.courseId, id)).orderBy(asc(academySessions.startsAt));
  const trash = row.trashId ? await trashOf(db, 'academy_course', id) : null;
  const { c, ...rest } = row;
  return { ...c, ...rest, organizationName: rest.organizationName ?? 'Wisal', sessions, trash, impact: await courseImpact(db, id), tags: await tagsOfOne(db, 'course', id) };
}

const courseTags = (slug: string) => ['academy-courses', `academy-course-${slug}`, 'sitemap'];

export async function createCourseForOrganization(db: Db, input: Record<string, unknown> & { organizationId?: string | null | undefined; title: string }, actorId: string, ip?: string) {
  const orgId = input.organizationId ?? null;
  if (orgId) {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
    if (!org) throw AppError.badRequest('ORGANIZATION_NOT_FOUND', 'Organisme introuvable.');
    if (org.type !== 'training_org') throw AppError.badRequest('NOT_TRAINING_ORG', 'Seul un organisme de formation peut proposer des formations.');
  }
  const { organizationId: _o, tags: tagSlugs, ...rest } = input as typeof input & { tags?: string[] };
  const chosen = await resolveUserTags(db, 'course', tagSlugs ?? []);
  const [c] = await db
    .insert(academyCourses)
    .values({ ...(rest as object), organizationId: orgId, createdById: actorId, slug: uniqueSlug(input.title), status: 'draft' } as typeof academyCourses.$inferInsert)
    .returning();
  await setContentTags(db, 'course', c!.id, { manual: chosen, derivedKeys: themeKeys(c!.theme) ?? [] });
  await auditChange(db, { actorId, action: 'academy.course_created_by_staff', targetType: 'academy_course', targetId: c!.id, after: c as unknown as Record<string, unknown>, ip, extra: { organizationId: orgId } });
  return c!;
}

export async function updateCourseByStaff(db: Db, id: string, raw: Record<string, unknown>, actorId: string, ip?: string) {
  const { tags: tagSlugs, ...input } = raw as Record<string, unknown> & { tags?: string[] };
  const before = await courseOr404(db, id);
  const chosen = tagSlugs ? await resolveUserTags(db, 'course', tagSlugs) : undefined;
  const next = { ...before, ...input } as typeof before;
  if (next.format === 'elearning' && next.elearningPrice == null) throw AppError.badRequest('ELEARNING_PRICE', 'Indiquez le prix de l’e-learning (0 si gratuit).');
  if ('organizationId' in input && input.organizationId) {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, String(input.organizationId)));
    if (!org || org.type !== 'training_org') throw AppError.badRequest('NOT_TRAINING_ORG', 'Seul un organisme de formation peut proposer des formations.');
  }
  const [after] = await db.update(academyCourses).set(input as Partial<typeof before>).where(eq(academyCourses.id, id)).returning();
  await setContentTags(db, 'course', id, { manual: chosen, derivedKeys: themeKeys(input.theme) });
  await auditChange(db, { actorId, action: 'academy.course_updated_by_staff', targetType: 'academy_course', targetId: id, before: before as unknown as Record<string, unknown>, after: after as unknown as Record<string, unknown>, ip });
  if (before.status === 'published') await requestSiteRevalidation(courseTags(after!.slug));
  return after!;
}

export async function setCourseStatus(db: Db, id: string, action: ListingAction, reason: string | undefined, actorId: string, ip?: string) {
  const before = await courseOr404(db, id);
  if (await trashOf(db, 'academy_course', id)) throw AppError.conflict('IN_TRASH', 'Restaurez d’abord cette formation depuis la corbeille.');
  let values: Partial<typeof before>;
  if (action === 'publish') {
    if (before.format === 'elearning') {
      if (!before.elearningUrl) throw AppError.badRequest('ELEARNING_URL', 'Ajoutez le lien d’accès à l’e-learning avant de publier.');
    } else {
      const [n] = await db.select({ n: count() }).from(academySessions).where(and(eq(academySessions.courseId, id), eq(academySessions.status, 'scheduled'), sql`${academySessions.startsAt} > now()`));
      if (!n?.n) throw AppError.badRequest('NO_SESSION', 'Ajoutez au moins une session à venir avant de publier.');
    }
    values = { status: 'published', publishedAt: before.publishedAt ?? new Date(), submittedAt: before.submittedAt ?? new Date(), rejectionReason: null, reviewedById: actorId };
  } else if (action === 'unpublish') {
    if (!['published', 'pending_review'].includes(before.status)) throw AppError.conflict('INVALID_STATUS', 'Seule une formation en ligne ou en attente peut être retirée.');
    values = { status: 'draft' };
  } else if (action === 'request_changes') {
    if (!reason) throw AppError.badRequest('REASON_REQUIRED', 'Indiquez ce que l’organisme doit corriger.');
    values = { status: 'rejected', rejectionReason: reason, reviewedById: actorId };
  } else {
    values = { status: 'archived' };
  }
  const after = await db.transaction(async (tx) => {
    if (action === 'archive') await assertNoAttendees(tx, id);
    const [row] = await tx.update(academyCourses).set(values).where(eq(academyCourses.id, id)).returning();
    return row;
  });
  await auditChange(db, { actorId, action: `academy.course_${action}_by_staff`, targetType: 'academy_course', targetId: id, before: before as unknown as Record<string, unknown>, after: after as unknown as Record<string, unknown>, ip, extra: reason ? { reason } : undefined });
  if (before.createdById !== actorId) {
    await notify(db, { userId: before.createdById, type: 'academy.moderation', title: (await notifText(db, `formation_${action}`)).title, body: reason ?? before.title, link: `/espace/academy/organisateur/${id}` });
  }
  if (before.status === 'published' || after!.status === 'published') await requestSiteRevalidation(courseTags(after!.slug));
  return after!;
}

export async function trashCourse(db: Db, id: string, reason: string | undefined, actorId: string, ip?: string) {
  const before = await courseOr404(db, id);
  const after = await db.transaction(async (tx) => {
    await assertNoAttendees(tx, id);
    await putInTrash(tx, { targetType: 'academy_course', targetId: id, rubric: 'academy', title: before.title, previousStatus: before.status, reason, snapshot: before, actorId });
    const [u] = await tx.update(academyCourses).set({ status: 'archived' }).where(eq(academyCourses.id, id)).returning();
    await auditChange(tx, { actorId, action: 'academy.course_trashed', targetType: 'academy_course', targetId: id, before: { status: before.status }, after: { status: 'archived' }, ip, extra: { reason: reason ?? null } });
    return u!;
  });
  if (before.status === 'published') await requestSiteRevalidation(courseTags(before.slug));
  return after;
}

export async function restoreCourse(db: Db, id: string, actorId: string, ip?: string) {
  const before = await courseOr404(db, id);
  const t = await trashOf(db, 'academy_course', id);
  if (!t) throw AppError.conflict('NOT_IN_TRASH', 'Cette formation n’est pas dans la corbeille.');
  const after = await db.transaction(async (tx) => {
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    const [u] = await tx.update(academyCourses).set({ status: t.previousStatus as typeof before.status }).where(eq(academyCourses.id, id)).returning();
    await auditChange(tx, { actorId, action: 'academy.course_restored', targetType: 'academy_course', targetId: id, before: { status: before.status }, after: { status: u!.status }, ip });
    return u!;
  });
  if (after.status === 'published') await requestSiteRevalidation(courseTags(after.slug));
  return after;
}

async function purgeCourse(db: Db, t: typeof contentTrash.$inferSelect, actorId: string | null, ip?: string) {
  const impact = await courseImpact(db, t.targetId);
  if (impact.paidRegistrations > 0) throw AppError.conflict('HAS_PAYMENTS', 'Formation avec des inscriptions payées en ligne : elle reste archivée pour la comptabilité.');
  await db.transaction(async (tx) => {
    await tx.delete(academyCourses).where(eq(academyCourses.id, t.targetId)); // sessions et inscriptions en cascade
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    await auditChange(tx, { actorId, action: 'academy.course_purged', targetType: 'academy_course', targetId: t.targetId, ip, extra: { title: t.title, automatic: actorId === null, impact } });
  });
}

// ======================================================================= Pages CMS (articles, guides, pages)

export async function trashPage(db: Db, id: string, reason: string | undefined, actorId: string, ip?: string) {
  const [before] = await db.select().from(cmsPages).where(eq(cmsPages.id, id));
  if (!before) throw AppError.notFound('Page introuvable.');
  if (before.type === 'legal') throw AppError.badRequest('LEGAL_PAGE', 'Une page légale ne se supprime pas : dépubliez-la ou archivez-la.');
  await db.transaction(async (tx) => {
    await putInTrash(tx, { targetType: 'cms_page', targetId: id, rubric: before.type, title: before.title, previousStatus: before.status, reason, snapshot: { ...before, blocks: undefined }, actorId });
    await tx.update(cmsPages).set({ status: 'archived', publishAt: null }).where(eq(cmsPages.id, id));
    await auditChange(tx, { actorId, action: 'cms.page_trashed', targetType: 'cms_page', targetId: id, before: { status: before.status }, after: { status: 'archived' }, ip, extra: { reason: reason ?? null } });
  });
  if (before.status === 'published') await requestSiteRevalidation(cmsTags(before));
  return { id, status: 'archived' };
}

export async function restorePage(db: Db, id: string, actorId: string, ip?: string) {
  const t = await trashOf(db, 'cms_page', id);
  if (!t) throw AppError.conflict('NOT_IN_TRASH', 'Cette page n’est pas dans la corbeille.');
  const prev = t.previousStatus === 'scheduled' ? 'draft' : (t.previousStatus as 'draft' | 'published' | 'archived');
  const [p] = await db.transaction(async (tx) => {
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    const r = await tx.update(cmsPages).set({ status: prev }).where(eq(cmsPages.id, id)).returning();
    await auditChange(tx, { actorId, action: 'cms.page_restored', targetType: 'cms_page', targetId: id, before: { status: 'archived' }, after: { status: prev }, ip });
    return r;
  });
  if (p && p.status === 'published') await requestSiteRevalidation(cmsTags(p));
  return p ?? null;
}

async function purgePage(db: Db, t: typeof contentTrash.$inferSelect, actorId: string | null, ip?: string) {
  const [p] = await db.select().from(cmsPages).where(eq(cmsPages.id, t.targetId));
  await db.transaction(async (tx) => {
    await tx.delete(cmsPages).where(eq(cmsPages.id, t.targetId)); // versions et métadonnées d'article en cascade
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    await auditChange(tx, { actorId, action: 'cms.page_purged', targetType: 'cms_page', targetId: t.targetId, ip, extra: { title: t.title, automatic: actorId === null } });
  });
  if (p?.coverKey) {
    // la couverture peut être partagée par d'autres pages (médiathèque) : on ne supprime pas le fichier
  }
}

// ======================================================================= Export CSV

const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Protection contre l'injection de formules dans un tableur
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (header: string[], rows: unknown[][]) => '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';

export async function listingsCsv(db: Db, q: ListingQuery) {
  const { items } = await listListings(db, { ...q, limit: 5000, offset: 0 });
  return toCsv(
    ['Identifiant', 'Rubrique', 'Statut', 'Corbeille', 'Titre', 'Transaction / contrat', 'Type / métier', 'Ville', 'Quartier', 'Prix (MAD)', 'Unité', 'Surface (m²)', 'Annonceur', 'Email annonceur', 'Structure', 'Photos', 'Vues', 'Contacts', 'Publiée le', 'Expire le', 'Créée le', 'Modifiée le', 'Adresse sur le site'],
    items.map((l) => [l.id, l.rubric, l.status, l.trashId ? 'oui' : 'non', l.title, l.transaction, l.category, l.city, l.district, l.price, l.priceUnit, l.surfaceM2, l.ownerName, l.ownerEmail, l.organizationName, l.photos, l.viewsCount, l.contactsCount, l.publishedAt, l.expiresAt, l.createdAt, l.updatedAt, `/${l.rubric}/annonce/${l.slug}`]),
  );
}

export async function coursesCsv(db: Db, q: CourseFilter) {
  const { items } = await listCourses(db, { ...q, limit: 5000, offset: 0 });
  return toCsv(
    ['Identifiant', 'Statut', 'Corbeille', 'Titre', 'Organisme', 'Format', 'Thème', 'Niveau', 'Langue', 'Durée (h)', 'Prix e-learning (MAD)', 'Sessions à venir', 'Inscriptions', 'Auteur', 'Publiée le', 'Modifiée le', 'Adresse sur le site'],
    items.map((c) => [c.id, c.status, c.trashId ? 'oui' : 'non', c.title, c.organizationName, c.format, c.theme, c.level, c.language, c.durationHours, c.elearningPrice, c.upcomingSessions, c.registrations, c.authorEmail, c.publishedAt, c.updatedAt, `/academy/${c.slug}`]),
  );
}
