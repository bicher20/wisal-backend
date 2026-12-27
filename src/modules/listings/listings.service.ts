import { tagFilterConditions } from '../tags/tags.service.js';
import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lt, lte, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { db as base, type Db, type DbOrTx } from '../../db/client.js';
import { auditLogs, favorites, listingPhotos, listings, organizations, reports, users, type Listing } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { hashToken } from '../../shared/utils/crypto.js';
import { uniqueSlug } from '../../shared/utils/slug.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { distanceOrder, geoConditions } from '../geo/geo.service.js';
import type { GeoFilters } from '../geo/geo.schema.js';
import { createLead, type GuestContact } from '../leads/leads.service.js';
import type { Rubric } from '../leads/leads.schema.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { assertManagesForStaff, publishingOrganization, recordChosenOrganization, stillActsFor } from '../organizations/organizations.members.js';
import { getSetting } from '../settings/settings.service.js';
import { imageFileKeys, imageOptions, processImage, publicVariants, putImage, type PublicVariant } from '../uploads/images.js';
import { closeAllAccess } from '../transfer/transfer.access.js';
import { revalidateListings } from './listings.revalidate.js';
import { listingDeletability } from './listings.delete.js';
import { assertNotHeld, assertStillThere, holdOf, notHeld, visibleTo } from './listings.hold.js';
import { defaultSeed, pickFeatured, type PromotionKind } from '../promotions/promotions.service.js';
import { EXEMPLE, preuve } from '../confiance/confiance.js';
import { estVraiePhoto, vraiesPhotos, type Origine } from '../uploads/origine.js';
import { fmt } from '../../shared/utils/message.js';
import { fusionnerDetails } from '../../shared/validation/effacable.js';
import { containsText, nearCandidates, SEUIL_PROCHE, textMatch, tsQuery, wholeWords } from '../search/search.sql.js';
import { norm } from '../../db/search-types.js';

export const LISTING_TTL_DAYS = 60;
export const MAX_PHOTOS = 20;
/** Compteurs (vues, contacts) : `updated_at` reste la date de la dernière modification du contenu (plan du site, « Mes annonces », modération). */
export const KEEP_UPDATED_AT = { updatedAt: sql`${listings.updatedAt}` };
const listingRef = (id: string) => `listing:${id}`;

/** Page de l'espace où l'annonceur retrouve l'annonce (liens des notifications). */
export function ownerSpacePath(l: { id: string; rubric: string }): string {
  if (l.rubric === 'transfer') return `/espace/cessions?annonce=${l.id}`;
  if (l.rubric === 'career') return `/espace/career/offres/${l.id}`;
  return `/espace/annonces?annonce=${l.id}`;
}

/**
 * Liste de l'espace où l'annonceur choisit une formule « À la une » pour cette annonce (`?promouvoir=` : annonce mise en
 * évidence, choix de formule ouvert) : rappels de fin de mise en avant, paiement échoué (#57).
 */
export function ownerPromotePath(l: { id: string; rubric: string }): string {
  if (l.rubric === 'transfer') return `/espace/cessions?promouvoir=${l.id}`;
  if (l.rubric === 'career') return `/espace/career/offres?promouvoir=${l.id}`;
  return `/espace/annonces?promouvoir=${l.id}`;
}

/** Position publique arrondie (~500 m) : l'emplacement exact n'est jamais exposé. */
const roundCoord = (v: number | null) => (v === null ? null : Math.round(v * 200) / 200);

/** `viewerId` : la modération lit aussi une annonce en attente ; pour toute autre personne, elle est introuvable (T2). */
export async function getListingOr404(db: DbOrTx, id: string, viewerId?: string): Promise<Listing> {
  const [l] = await db.select().from(listings).where(eq(listings.id, id));
  return visibleTo(l, viewerId);
}

/** Le propriétaire (source de vérité en base) ou toute personne autorisée par OpenFGA (admin de l'agence, équipe Wisal) et toujours en place. */
export async function mayEdit(listing: Pick<Listing, 'id' | 'ownerId' | 'organizationId'>, userId: string): Promise<boolean> {
  return listing.ownerId === userId || ((await check(userId, 'can_edit', listingRef(listing.id))) && (await stillActsFor(base, listing.organizationId, userId)));
}

export async function assertCanEdit(listing: Listing, userId: string): Promise<void> {
  if (holdOf(listing)) return void (await visibleTo(listing, userId));
  if (!(await mayEdit(listing, userId))) throw AppError.forbidden();
}

type ListingData = {
  transaction: string;
  category: string;
  title: string;
  description: string;
  city: string;
  district?: string | undefined;
  addressPrivate?: string | undefined;
  lat?: number | null | undefined;
  lng?: number | null | undefined;
  placeId?: string | undefined;
  locationConfirmed?: boolean | undefined;
  price?: number | undefined;
  priceUnit?: string | undefined;
  surfaceM2?: number | undefined;
  details: Record<string, unknown>;
  /** À la création : structure choisie (null : en son nom). Absente : voir publishingOrganization. */
  organizationId?: string | null | undefined;
};
/** Modification : `null` vide un champ facultatif (S-3). */
type ListingPatch = Partial<Omit<ListingData, 'district' | 'price'>> & { district?: string | null | undefined; price?: number | null | undefined };

/**
 * Position d'une annonce : uniquement l'épingle confirmée par l'annonceur (décision du 17/12/2026).
 * Des coordonnées sans confirmation explicite sont refusées — c'est ce qui garantit qu'aucune
 * coordonnée Google Places n'est enregistrée telle quelle. Seul le place_id Google est conservé.
 */
function locationValues<T extends ListingPatch>(data: T) {
  const { locationConfirmed, placeId, lat, lng, ...rest } = data;
  const hasCoords = lat !== undefined || lng !== undefined;
  if (!hasCoords) {
    if (placeId !== undefined) throw AppError.badRequest('LOCATION_NOT_CONFIRMED', 'Confirmez la position sur la carte.');
    return { rest, location: {} };
  }
  // Repère retiré par l'annonceur : la position entière disparaît, rien à confirmer
  if (lat === null && lng === null) return { rest, location: { lat: null, lng: null, placeId: null, locationSource: null } };
  if (lat == null || lng == null) throw AppError.badRequest('INVALID_LOCATION', 'Latitude et longitude vont ensemble.');
  if (locationConfirmed !== true) throw AppError.badRequest('LOCATION_NOT_CONFIRMED', 'Confirmez la position sur la carte.');
  return { rest, location: { lat, lng, placeId: placeId ?? null, locationSource: 'pin_confirmed' as const } };
}

export async function createListing(
  db: Db,
  rubric: Rubric,
  ownerId: string,
  data: ListingData,
  extraTuples: (listingId: string) => { user: string; relation: string; object: string }[] = () => [],
  /** Membre de l'équipe qui crée l'annonce pour ce compte : c'est lui qui a choisi la structure. */
  staffId?: string,
): Promise<Listing> {
  const { rest, location } = locationValues(data);
  return db.transaction(async (tx) => {
    if (staffId && data.organizationId) await assertManagesForStaff(tx, ownerId, data.organizationId);
    const organizationId = await publishingOrganization(tx, ownerId, data.organizationId, rubric === 'transfer');
    // Cession anonyme : le contact passe toujours par l'équipe Wisal, quel que soit le réglage par défaut
    const contactMode = rubric === 'transfer' ? ('wisal' as const) : await getSetting(tx, 'listings.defaultContactMode');
    const [l] = await tx
      .insert(listings)
      .values({
        rubric,
        ...rest,
        district: data.district ?? null,
        addressPrivate: data.addressPrivate ?? null,
        lat: null,
        lng: null,
        ...location,
        price: data.price ?? null,
        priceUnit: data.priceUnit ?? null,
        surfaceM2: data.surfaceM2 ?? null,
        slug: uniqueSlug(`${data.title} ${data.city}`),
        ownerId,
        organizationId,
        contactMode,
      })
      .returning();
    const listing = l!;
    if (data.organizationId) await recordChosenOrganization(tx, staffId ?? ownerId, listing.id, data.organizationId);
    await enqueueTuples(tx, {
      writes: [
        { user: PLATFORM, relation: 'platform', object: listingRef(listing.id) },
        { user: userRef(ownerId), relation: 'owner', object: listingRef(listing.id) },
        ...(listing.organizationId ? [{ user: orgRef(listing.organizationId), relation: 'organization', object: listingRef(listing.id) }] : []),
        ...extraTuples(listing.id),
      ],
    });
    return listing;
  });
}

/** Annonceur de confiance : structure approuvée par l'équipe Wisal et publication directe activée. */
async function isTrusted(db: DbOrTx, listing: Listing): Promise<boolean> {
  if (!listing.organizationId) return false;
  if (!(await getSetting(db, 'organizations.autoPublishAfterApproval'))) return false;
  const [org] = await db.select({ s: organizations.verificationStatus }).from(organizations).where(eq(organizations.id, listing.organizationId));
  return org?.s === 'approved';
}

/** Une annonce en ligne (ou expirée, donc prolongeable en un clic) modifiée repasse en modération, sauf annonceur de confiance. */
async function needsReview(db: DbOrTx, listing: Listing): Promise<boolean> {
  return ['published', 'expired'].includes(listing.status) && !(await isTrusted(db, listing));
}

function publishValues() {
  const now = new Date();
  return { status: 'published' as const, publishedAt: now, expiresAt: new Date(now.getTime() + LISTING_TTL_DAYS * 24 * 3600_000), expiryReminderAt: null, rejectionReason: null };
}

/** Cession anonyme : l'adresse suit le titre et la ville, sinon un nom de cabinet corrigé (cédant ou équipe) y resterait lisible. */
export function slugAfterEdit(l: Pick<Listing, 'rubric' | 'title' | 'city'>, patch: { title?: string | undefined; city?: string | undefined }): { slug?: string } {
  const title = patch.title ?? l.title;
  const city = patch.city ?? l.city;
  return l.rubric === 'transfer' && (title !== l.title || city !== l.city) ? { slug: uniqueSlug(`${title} ${city}`) } : {};
}

/** Immobilier : pas de prix sans unité, y compris après une modification par l'équipe (S1). */
export function assertPriceUnit(l: Pick<Listing, 'rubric' | 'price' | 'priceUnit'>, patch: { price?: number | null | undefined; priceUnit?: string | null | undefined }): void {
  if (l.rubric !== 'immo' || (patch.price === undefined && patch.priceUnit === undefined)) return;
  const price = patch.price === undefined ? l.price : patch.price;
  const unit = patch.priceUnit === undefined ? l.priceUnit : patch.priceUnit;
  if (price !== null && !unit) throw AppError.badRequest('PRICE_UNIT_REQUIRED', 'Précisez l’unité du prix.');
}

export async function updateListing(db: Db, listing: Listing, patch: ListingPatch, actorId: string): Promise<Listing> {
  const { rest, location } = locationValues(patch);
  const { before, updated } = await db.transaction(async (tx) => {
    // Relue sous verrou : l'annonce a pu être approuvée, expirer ou être retirée depuis sa lecture
    const [l] = await tx.select().from(listings).where(eq(listings.id, listing.id)).for('update');
    if (!l) throw AppError.notFound('Annonce introuvable.');
    assertStillThere(l);
    if (l.status === 'archived') throw AppError.conflict('ARCHIVED', 'Annonce archivée.');
    const merged = { ...rest, ...location, ...(patch.details ? { details: fusionnerDetails(l.details, patch.details) } : {}) };
    // Comme à la création : pas de prix sans unité, même quand un seul des deux change (R6)
    assertPriceUnit(l, rest);
    const backToReview = await needsReview(tx, l);
    const [u] = await tx
      .update(listings)
      .set({ ...merged, ...slugAfterEdit(l, patch), updatedAt: new Date(), ...(backToReview ? { status: 'pending_review' as const } : {}) })
      .where(eq(listings.id, l.id))
      .returning();
    await audit(tx, { actorId, action: 'listing.updated', targetType: 'listing', targetId: l.id, meta: { backToReview } });
    return { before: l, updated: u! };
  });
  if (before.status === 'published') await revalidateListings([before, updated]);
  return updated;
}

export async function submitListing(db: Db, listing: Listing, actorId: string, opts: { requirePhoto?: boolean } = {}): Promise<Listing> {
  if (!['draft', 'rejected'].includes(listing.status)) throw AppError.conflict('INVALID_STATUS', 'Cette annonce ne peut pas être soumise.');
  // Les offres d'emploi (Career) se publient sans photo
  if (opts.requirePhoto !== false) {
    const [{ n }] = (await db.select({ n: count() }).from(listingPhotos).where(and(eq(listingPhotos.listingId, listing.id), vraiesPhotos(listingPhotos.origine)))) as [{ n: number }];
    if (n < 1) throw AppError.badRequest('PHOTO_REQUIRED', 'Ajoutez au moins une photo avant de publier.');
  }
  const trusted = await isTrusted(db, listing);
  const [updated] = await db
    .update(listings)
    // Plus de date d'expiration jusqu'à l'approbation : l'annonce n'est plus en ligne (le dossier d'une cession reste suspendu)
    .set(trusted ? publishValues() : { status: 'pending_review', expiresAt: null })
    .where(and(eq(listings.id, listing.id), inArray(listings.status, ['draft', 'rejected']), notHeld))
    .returning();
  if (!updated) throw AppError.conflict('INVALID_STATUS', 'Cette annonce ne peut pas être soumise.');
  await audit(db, { actorId, action: trusted ? 'listing.auto_published' : 'listing.submitted', targetType: 'listing', targetId: listing.id });
  if (updated.status === 'published') await revalidateListings([updated]);
  return updated;
}

/** `updatedAt` : date de modification de la version lue par le modérateur (absente tant que l'ancien admin est en service). */
type Decision = { listingId: string; decision: 'approve' | 'reject'; reason?: string | undefined; updatedAt?: Date | undefined; actorId: string; ip?: string | undefined };

export async function moderateListing(db: Db, input: Decision) {
  const updated = await moderateListingTx(db, input);
  if (updated.status === 'published') await revalidateListings([updated]);
  return updated;
}

function moderateListingTx(db: Db, input: Decision) {
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(listings).where(eq(listings.id, input.listingId)).for('update');
    if (!l) throw AppError.notFound('Annonce introuvable.');
    assertNotHeld(l);
    if (l.status !== 'pending_review') throw AppError.conflict('ALREADY_DECIDED', 'Cette annonce n’est pas en attente de modération.');
    if (input.updatedAt && input.updatedAt.getTime() !== l.updatedAt.getTime()) throw AppError.conflict('LISTING_CHANGED', 'L’annonceur a modifié cette annonce depuis son ouverture : rechargez-la avant de décider.');
    if (input.decision === 'reject' && !input.reason) throw AppError.badRequest('REASON_REQUIRED', 'Indiquez la raison du refus.');
    const [updated] = await tx
      .update(listings)
      .set({ ...(input.decision === 'approve' ? publishValues() : { status: 'rejected' as const, rejectionReason: input.reason }), moderatedById: input.actorId })
      .where(eq(listings.id, l.id))
      .returning();
    await notify(tx, {
      userId: l.ownerId,
      type: input.decision === 'approve' ? 'listing.published' : 'listing.rejected',
      title: (await notifText(tx, input.decision === 'approve' ? 'annonce_publish' : 'annonce_request_changes')).title,
      body: input.decision === 'approve' ? l.title : input.reason,
      link: ownerSpacePath(l),
    });
    await audit(tx, { actorId: input.actorId, action: `listing.${input.decision === 'approve' ? 'approved' : 'rejected'}`, targetType: 'listing', targetId: l.id, meta: input.reason ? { reason: input.reason } : undefined, ip: input.ip });
    return updated!;
  });
}

export async function renewListing(db: Db, listing: Listing, actorId: string) {
  if (!['published', 'expired'].includes(listing.status) || !listing.publishedAt) throw AppError.conflict('INVALID_STATUS', 'Seule une annonce publiée ou expirée peut être prolongée.');
  // Statut contrôlé aussi à l'écriture : une annonce passée en vérification ou retirée entre-temps ne revient pas en ligne
  const [u] = await db
    .update(listings)
    .set({ ...publishValues(), publishedAt: listing.publishedAt })
    .where(and(eq(listings.id, listing.id), inArray(listings.status, ['published', 'expired']), notHeld))
    .returning();
  if (!u) throw AppError.conflict('INVALID_STATUS', 'Seule une annonce publiée ou expirée peut être prolongée.');
  await audit(db, { actorId, action: 'listing.renewed', targetType: 'listing', targetId: listing.id });
  await revalidateListings([u]);
  return u;
}

export async function archiveListing(db: Db, listing: Listing, actorId: string) {
  const u = await db.transaction(async (tx) => {
    const [row] = await tx.update(listings).set({ status: 'archived' }).where(eq(listings.id, listing.id)).returning();
    await closeAllAccess(tx, row!, actorId);
    await audit(tx, { actorId, action: 'listing.archived', targetType: 'listing', targetId: listing.id });
    return row!;
  });
  if (listing.status === 'published') await revalidateListings([listing]);
  return u;
}

// ------------------------------------------------------------------ Photos

/**
 * Photos changées par l'annonceur (`ownerActorId`) : la date de modification avance (la modération décide sur la version
 * qu'elle a vue) et une photo ajoutée suit la même règle qu'un texte modifié. À appeler avant d'écrire les photos : le
 * verrou de l'annonce précède celui de la clé étrangère (pas d'interblocage entre deux envois simultanés).
 * Renvoie l'annonce telle qu'elle était juste avant.
 */
async function ownerChangesPhotos(tx: DbOrTx, listingId: string, actorId: string, added: boolean) {
  const [l] = await tx.select().from(listings).where(eq(listings.id, listingId)).for('update');
  if (!l) throw AppError.notFound('Annonce introuvable.');
  assertStillThere(l);
  const backToReview = added && (await needsReview(tx, l));
  await tx.update(listings).set({ updatedAt: new Date(), ...(backToReview ? { status: 'pending_review' as const } : {}) }).where(eq(listings.id, l.id));
  await audit(tx, { actorId, action: 'listing.photos_changed', targetType: 'listing', targetId: l.id, meta: { added, backToReview } });
  return l;
}

/** Photos d'une annonce en ligne changées : la fiche et les listes en cache du site ne montrent plus l'ancien état. */
async function revalidatePhotos(listing: Listing) {
  if (listing.status === 'published') await revalidateListings([listing]);
}

/** `ownerActorId` : envoi par l'annonceur (voir ownerChangesPhotos). Absent : équipe Wisal, statut inchangé. */
export async function addPhotos(db: Db, listing: Listing, files: Buffer[], ownerActorId?: string) {
  const [{ n }] = (await db.select({ n: count() }).from(listingPhotos).where(eq(listingPhotos.listingId, listing.id))) as [{ n: number }];
  if (n + files.length > MAX_PHOTOS) throw AppError.badRequest('TOO_MANY_PHOTOS', fmt('{max} photos maximum par annonce.', { max: MAX_PHOTOS }));
  const imgOpts = await imageOptions();
  const processed = await Promise.all(files.map((f) => processImage(f, imgOpts, { widths: true }))); // tout ou rien : une image refusée annule l'envoi
  const rows: (typeof listingPhotos.$inferInsert)[] = [];
  for (const [i, img] of processed.entries()) {
    const key = `listings/${listing.id}/${randomUUID()}`;
    await putImage(storage, key, img);
    rows.push({ listingId: listing.id, storageKey: key, width: img.width, height: img.height, position: n + i, variants: img.variantInfo });
  }
  const { before, photos } = await db.transaction(async (tx) => {
    const before = ownerActorId ? await ownerChangesPhotos(tx, listing.id, ownerActorId, true) : listing;
    return { before, photos: await tx.insert(listingPhotos).values(rows).returning() };
  });
  await revalidatePhotos(before);
  return photos;
}

export async function deletePhoto(db: Db, listing: Listing, photoId: string, ownerActorId?: string) {
  const { before, p } = await db.transaction(async (tx) => {
    const before = ownerActorId ? await ownerChangesPhotos(tx, listing.id, ownerActorId, false) : listing;
    const [row] = await tx.delete(listingPhotos).where(and(eq(listingPhotos.id, photoId), eq(listingPhotos.listingId, listing.id))).returning();
    if (!row) throw AppError.notFound('Photo introuvable.');
    return { before, p: row };
  });
  // Grande taille, vignette et toutes les variantes (WebP, AVIF)
  for (const k of imageFileKeys(p.storageKey)) await storage.delete('public', k);
  await revalidatePhotos(before);
}

export async function reorderPhotos(db: Db, listing: Listing, ids: string[], ownerActorId?: string) {
  const before = await db.transaction(async (tx) => {
    const l = ownerActorId ? await ownerChangesPhotos(tx, listing.id, ownerActorId, false) : listing;
    for (const [i, id] of ids.entries()) {
      await tx.update(listingPhotos).set({ position: i }).where(and(eq(listingPhotos.id, id), eq(listingPhotos.listingId, listing.id)));
    }
    return l;
  });
  await revalidatePhotos(before);
}

export type PublicPhoto = { id: string; large: string; small: string; width: number; height: number; variants: PublicVariant[] };

/** Toutes les images de chaque annonce, avec leur origine : pour l'annonceur et l'équipe seulement. */
async function imagesFor(db: DbOrTx, ids: string[]) {
  const map = new Map<string, (PublicPhoto & { origine: Origine })[]>();
  if (ids.length === 0) return map;
  const rows = await db.select().from(listingPhotos).where(inArray(listingPhotos.listingId, ids)).orderBy(asc(listingPhotos.position));
  for (const r of rows) {
    const list = map.get(r.listingId) ?? [];
    // `variants` (22/12/2026) : champ additif, vide pour les photos antérieures (large et small inchangés)
    const variants = publicVariants(r.storageKey, r.variants, r.width, (k) => storage.publicUrl(k));
    list.push({ id: r.id, large: storage.publicUrl(`${r.storageKey}-lg.webp`), small: storage.publicUrl(`${r.storageKey}-sm.webp`), width: r.width, height: r.height, variants, origine: r.origine });
    map.set(r.listingId, list);
  }
  return map;
}

const publiques = (images: (PublicPhoto & { origine: Origine })[] = []): PublicPhoto[] => images.filter((i) => estVraiePhoto(i.origine)).map(({ origine: _o, ...p }) => p);

/** Photos montrées et comptées sur le site : les vraies seulement (src/modules/uploads/origine.ts). */
export async function photosFor(db: DbOrTx, ids: string[]) {
  return new Map([...(await imagesFor(db, ids))].map(([id, images]) => [id, publiques(images)]));
}

// ------------------------------------------------------------------ Lecture publique

export const isLive = () => and(eq(listings.status, 'published'), sql`${listings.expiresAt} > now()`);

/** Colonnes d'une carte publique ; `from(listings)` avec la structure jointe. L'exemple se lit aussi sur le compte et la structure. */
export const carteColonnes = { l: listings, orgName: organizations.name, orgVerified: organizations.verificationStatus, exemple: EXEMPLE.listing() };
export type LigneCarte = { l: Listing; orgName: string | null; orgVerified: string | null; exemple: boolean };

export function publicCard({ l, orgName, orgVerified, exemple }: LigneCarte, photos: { small: string; variants?: PublicVariant[] }[] = []) {
  // Cession : annonce anonyme (jamais le nom de la structure), prix affiché seulement si le cédant l'a choisi
  const anonymous = l.rubric === 'transfer';
  const d = l.details as { priceVisible?: boolean; salaryVisible?: boolean; salaryMax?: number; salaryPeriod?: string; experienceLevel?: string; schedule?: string; startDate?: string };
  // Career : salaire affiché seulement si le recruteur l'a choisi
  const priceVisible = l.rubric === 'career' ? d.salaryVisible !== false : !anonymous || d.priceVisible === true;
  return {
    id: l.id,
    slug: l.slug,
    rubric: l.rubric,
    transaction: l.transaction,
    category: l.category,
    title: l.title,
    city: l.city,
    district: l.district,
    price: priceVisible ? l.price : null,
    priceUnit: priceVisible ? l.priceUnit : null,
    surfaceM2: l.surfaceM2,
    /** Vrai seulement dans l'encart « À la une » de la recherche (voir searchListings). */
    featured: false as boolean,
    /** Structure examinée et validée par l'équipe ; jamais vrai pour un exemple. */
    verified: preuve(exemple, orgVerified === 'approved'),
    /** Donnée d'exemple (démo) : badge « Exemple » sur le site. */
    isExample: exemple,
    publisher: anonymous ? null : orgName,
    publishedAt: l.publishedAt,
    photo: photos[0]?.small ?? null,
    /** Variantes de largeur de la première photo (champ additif du 22/12/2026) ; vide : le site garde `photo`. */
    photoVariants: photos[0]?.variants ?? [],
    photosCount: photos.length,
    // Position arrondie (~500 m) pour la carte ; jamais pour une cession
    lat: anonymous ? null : roundCoord(l.lat),
    lng: anonymous ? null : roundCoord(l.lng),
    // Career : informations clés de l'offre pour les cartes de résultats
    ...(l.rubric === 'career'
      ? { job: { experienceLevel: d.experienceLevel ?? null, schedule: d.schedule ?? null, salaryMax: priceVisible ? (d.salaryMax ?? null) : null, salaryPeriod: priceVisible ? (d.salaryPeriod ?? null) : null, startDate: d.startDate ?? null } }
      : {}),
    // Cession : chiffres clés non identifiants pour la carte
    ...(anonymous ? { keyFigures: transferKeyFigures(l.details) } : {}),
  };
}

function transferKeyFigures(details: unknown) {
  const d = (details ?? {}) as { revenueRange?: unknown; chairs?: unknown; yearsActive?: unknown };
  return {
    revenueRange: typeof d.revenueRange === 'string' ? d.revenueRange : null,
    chairs: typeof d.chairs === 'number' ? d.chairs : null,
    yearsActive: typeof d.yearsActive === 'number' ? d.yearsActive : null,
  };
}

export type ListingSort = 'relevance' | 'recent' | 'price_asc' | 'price_desc' | 'surface_desc' | 'distance';

/** Colonnes de recherche d'une annonce (générées par la base, indexées GIN). */
const listingSearchCols = { vector: listings.searchVector, text: listings.searchText };

export type SearchFilters = {
  city?: string | undefined;
  district?: string | undefined;
  transaction?: string | undefined;
  category?: string | undefined;
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  minSurface?: number | undefined;
  maxSurface?: number | undefined;
  detailsFlags?: string[];
  /** Égalité sur un champ texte de `details` (ex. niveau d'expérience d'une offre). Clés contrôlées par le schéma de la rubrique. */
  detailsEquals?: Record<string, string | undefined>;
  /** Cession : tranche de CA et nombre minimal de fauteuils (dans details). */
  revenueRange?: string | undefined;
  minChairs?: number | undefined;
  q?: string | undefined;
  /** Alertes : seulement les annonces publiées après cette date. */
  publishedAfter?: Date | undefined;
  /** Tags communs (slugs) : OU dans une facette, ET entre facettes. */
  tags?: string[] | undefined;
  /** Tri demandé. Absent : pertinence si `q` est fourni, sinon les plus récentes. `relevance` sans `q` = plus récentes. */
  sort?: ListingSort | undefined;
  /** Filtres géographiques (PostGIS) : rayon, quartier, zone de carte, polygone. */
  geo?: GeoFilters | undefined;
  page: number;
  perPage: number;
};

/**
 * Prix tel que le public le connaît, pour la recherche et le tri : une cession ne montre son prix que si le cédant l'a
 * choisi, une offre d'emploi sauf si le recruteur l'a masqué. Un prix masqué vaut « inconnu » : ni l'ordre des résultats ni une borne de prix ne permettent de l'encadrer.
 */
function publicPriceSql(rubric: Rubric): SQL {
  if (rubric === 'transfer') return sql`(case when ${listings.details}->>'priceVisible' = 'true' then ${listings.price} end)`;
  if (rubric === 'career') return sql`(case when ${listings.details}->>'salaryVisible' is distinct from 'false' then ${listings.price} end)`;
  return sql`${listings.price}`;
}

/**
 * Détails d'une annonce pour le public : sans le salaire que le recruteur a masqué (montant et unité), ni le motif d'une cession
 * (« santé », « retraite »), donné avec le dossier après l'accord du cédant (A20, C5).
 */
function publicDetails(l: Listing) {
  const details = l.details as Record<string, unknown>;
  if (l.rubric === 'transfer') return Object.fromEntries(Object.entries(details).filter(([k]) => k !== 'reason'));
  if (l.rubric !== 'career' || details.salaryVisible !== false) return details;
  const { salaryMax: _max, salaryPeriod: _period, ...rest } = details;
  return rest;
}

/** Conditions SQL d'une recherche, texte cherché à part (partagées par les résultats organiques et l'encart « À la une »). */
async function filterConditions(db: Db, rubric: Rubric, f: SearchFilters): Promise<SQL[]> {
  const where: SQL[] = [eq(listings.rubric, rubric), isLive()!];
  if (f.city) where.push(sql`lower(${listings.city}) = ${f.city.toLowerCase()}`);
  if (f.district) where.push(sql`lower(${listings.district}) = ${f.district.toLowerCase()}`);
  if (f.transaction) where.push(eq(listings.transaction, f.transaction));
  if (f.category) where.push(eq(listings.category, f.category));
  if (f.minPrice !== undefined) where.push(sql`${publicPriceSql(rubric)} >= ${f.minPrice}`);
  if (f.maxPrice !== undefined) where.push(sql`${publicPriceSql(rubric)} <= ${f.maxPrice}`);
  if (f.minSurface !== undefined) where.push(gte(listings.surfaceM2, f.minSurface));
  if (f.maxSurface !== undefined) where.push(lte(listings.surfaceM2, f.maxSurface));
  if (f.publishedAfter) where.push(gt(listings.publishedAt, f.publishedAfter));
  for (const flag of f.detailsFlags ?? []) where.push(sql`(${listings.details}->>${flag})::boolean = true`);
  for (const [key, value] of Object.entries(f.detailsEquals ?? {})) if (value !== undefined) where.push(sql`${listings.details}->>${key} = ${value}`);
  if (f.revenueRange) where.push(sql`${listings.details}->>'revenueRange' = ${f.revenueRange}`);
  if (f.minChairs !== undefined) where.push(sql`(case when jsonb_typeof(${listings.details}->'chairs') = 'number' then (${listings.details}->>'chairs')::int else null end) >= ${f.minChairs}`);
  if (f.geo) where.push(...(await geoConditions(db, f.geo, f.city)));
  if (f.tags?.length) where.push(...(await tagFilterConditions(db, 'listing', f.tags, sql`${listings.id}`)));
  return where;
}

export type FeaturedCard = ReturnType<typeof publicCard> & { featuredKind: PromotionKind; promotionId: string };

/**
 * Recherche publique.
 * - `items` : résultats organiques, strictement triés selon `sort` (aucune annonce épinglée).
 * - `featured` (page 1 seulement) : encart « À la une » séparé, jusqu'à `promotions.maxFeatured` annonces
 *   qui respectent tous les filtres ; elles ne sont pas répétées dans `items`.
 * - `total` : toutes les annonces visibles avec ces critères, encart compris (même nombre que l'accueil, 27/12/2026).
 *   `featuredTotal` : combien sont dans l'encart ; `pages` compte celles de `items`.
 * - `withFeatured: false` (alertes, pages sans encart) : toutes les annonces dans `items`.
 */
export async function searchListings(db: Db, rubric: Rubric, f: SearchFilters, opts: { withFeatured?: boolean; seed?: string | undefined } = {}) {
  const filters = await filterConditions(db, rubric, f);
  // Plein texte (titre, quartier, ville, description) ou trigrammes (sous-chaîne sans accents, faute de frappe) : index GIN
  const text = f.q ? [textMatch(listingSearchCols, f.q)] : [];
  const byDistance = f.geo ? distanceOrder(f.geo) : null;
  // Pertinence par défaut quand une recherche texte est fournie ; un tri explicite reste prioritaire
  const sort: ListingSort = f.sort ?? (f.q ? 'relevance' : 'recent');
  const order = {
    // Avec `q`, la pertinence passe par `relevantPage`
    relevance: [desc(listings.publishedAt), desc(listings.id)],
    distance: byDistance ? [byDistance, desc(listings.publishedAt), desc(listings.id)] : [desc(listings.publishedAt), desc(listings.id)],
    recent: [desc(listings.publishedAt), desc(listings.id)],
    price_asc: [sql`${publicPriceSql(rubric)} asc nulls last`, desc(listings.id)],
    price_desc: [sql`${publicPriceSql(rubric)} desc nulls last`, desc(listings.id)],
    surface_desc: [sql`${listings.surfaceM2} desc nulls last`, desc(listings.id)],
  }[sort];

  const withFeatured = opts.withFeatured ?? true;
  const picked = withFeatured ? await pickFeatured(db, [...filters, ...text], await getSetting(db, 'promotions.maxFeatured'), opts.seed || defaultSeed()) : [];
  const featuredIds = picked.map((p) => p.listingId);
  const organic = featuredIds.length ? [...filters, notInArray(listings.id, featuredIds)] : filters;
  const organicWhere = [...organic, ...text];

  const select = () =>
    db
      .select(carteColonnes)
      .from(listings)
      .leftJoin(organizations, eq(organizations.id, listings.organizationId));
  const { rows, total } = await (async () => {
    if (f.q && sort === 'relevance') {
      const { ids, total } = await relevantPage(db, f.q, organic, f);
      const found = ids.length ? await select().where(inArray(listings.id, ids)) : [];
      const rang = new Map(ids.map((id, i) => [id, i]));
      return { rows: found.sort((a, b) => rang.get(a.l.id)! - rang.get(b.l.id)!), total };
    }
    const rows = await select()
      .where(and(...organicWhere))
      .orderBy(...order)
      .limit(f.perPage)
      .offset((f.page - 1) * f.perPage);
    const [{ total }] = (await db.select({ total: count() }).from(listings).where(and(...organicWhere))) as [{ total: number }];
    return { rows, total };
  })();

  const showFeatured = withFeatured && f.page === 1 && picked.length > 0;
  const featuredRows = showFeatured ? await select().where(inArray(listings.id, featuredIds)) : [];
  const photos = await photosFor(db, [...rows.map((r) => r.l.id), ...featuredRows.map((r) => r.l.id)]);
  const card = (r: (typeof rows)[number]) => publicCard(r, photos.get(r.l.id));
  const featured: FeaturedCard[] = picked.flatMap((p) => {
    const r = featuredRows.find((x) => x.l.id === p.listingId);
    return r ? [{ ...card(r), featured: true, featuredKind: p.kind, promotionId: p.id }] : [];
  });
  return {
    ...(withFeatured ? { featured, featuredTotal: featuredIds.length } : {}),
    items: rows.map(card),
    total: total + featuredIds.length,
    page: f.page,
    perPage: f.perPage,
    pages: Math.ceil(total / f.perPage),
  };
}

/**
 * Une page triée par pertinence, et le nombre total de résultats, en lisant les annonces trouvées une seule fois. Mêmes annonces et même
 * ordre que `textMatch` et `textRank`, mais la proximité (`word_similarity`), de loin le calcul le plus coûteux, n'est faite que si elle
 * peut changer la page : une annonce dont le rang plein texte, augmenté de la plus grande proximité possible (1), reste sous le dernier
 * score déjà certain ne peut pas y entrer.
 */
async function relevantPage(db: Db, q: string, filters: SQL[], f: { page: number; perPage: number }): Promise<{ ids: string[]; total: number }> {
  const debut = (f.page - 1) * f.perPage;
  const sure = sql`(${listings.searchVector} @@ ${tsQuery(q)} or ${containsText(listings.searchText, q)})`;
  const candidates = nearCandidates(listings.searchText, q);
  const { rows } = await db.execute<{ ids: string[]; total: number }>(sql`
    with lues as materialized (
      select ${listings.id} as id, ${listings.publishedAt} as date, ${listings.searchText} as texte, ts_rank_cd(${listings.searchVector}, ${tsQuery(q)}, 1) as rang,
        ${wholeWords(listings.searchText, q)} as entier, ${candidates ? sure : sql`true`} as sure
      from ${listings} where ${and(...filters, candidates ? or(sure, candidates) : textMatch(listingSearchCols, q))}
    ),
    mesurees as materialized (select *, case when not sure then word_similarity(${norm(q)}, texte) end as proximite from lues),
    trouvees as materialized (select * from mesurees where sure or proximite::float8 >= ${SEUIL_PROCHE}::float8),
    certain as materialized (select rang + 1::real as score from trouvees where entier order by rang desc offset ${debut + f.perPage - 1} limit 1),
    page as (
      select id, date, rang + case when entier then 1::real else coalesce(proximite, word_similarity(${norm(q)}, texte)) end as score
      from trouvees where rang + 1::real >= coalesce((select score from certain), 0)
      order by 3 desc, 2 desc, 1 desc offset ${debut} limit ${f.perPage}
    )
    select coalesce((select json_agg(id order by score desc, date desc, id desc) from page), '[]'::json) as ids, (select count(*)::int from trouvees) as total`);
  return rows[0]!;
}

/**
 * L'annonce était publique et sa durée est simplement finie : le site peut le dire. Tout le reste (retirée, refusée, jamais publiée, en
 * attente d'une décision, et toute cession) répond comme une annonce qui n'a jamais existé.
 */
const endedPublicly = (l: Listing) => (l.rubric === 'immo' || l.rubric === 'career') && !!l.publishedAt && !!l.expiresAt && l.expiresAt <= new Date() && (l.status === 'expired' || l.status === 'published');

/** Détail public par slug (ou aperçu pour l'annonceur et l'équipe si non publiée). */
/** `countView: false` : simple vérification d'existence (proxy 404 du site), sans compter de vue. */
export async function getListingBySlug(db: Db, rubric: Rubric, slug: string, viewerId?: string, opts: { countView?: boolean } = {}) {
  const [row] = await db
    .select(carteColonnes)
    .from(listings)
    .leftJoin(organizations, eq(organizations.id, listings.organizationId))
    .where(and(eq(listings.slug, slug), eq(listings.rubric, rubric)));
  await visibleTo(row?.l, viewerId);
  if (!row) throw AppError.notFound('Annonce introuvable.');
  const l = row.l;
  const live = l.status === 'published' && l.expiresAt && l.expiresAt > new Date();
  let canEdit = false;
  if (viewerId) canEdit = await assertCanEdit(l, viewerId).then(() => true, (err: unknown) => { if (err instanceof AppError) return false; throw err; });
  if (!live && !canEdit) throw endedPublicly(l) ? new AppError(404, 'LISTING_ENDED', 'Cette annonce n’est plus en ligne.') : AppError.notFound('Annonce introuvable.');
  if (live && !canEdit && opts.countView !== false) await db.update(listings).set({ viewsCount: sql`${listings.viewsCount} + 1`, ...KEEP_UPDATED_AT }).where(eq(listings.id, l.id));
  const images = (await imagesFor(db, [l.id])).get(l.id) ?? [];
  const photos = publiques(images);
  return {
    ...publicCard(row, photos),
    description: l.description,
    details: canEdit ? l.details : publicDetails(l),
    lat: l.rubric === 'transfer' ? null : roundCoord(l.lat),
    lng: l.rubric === 'transfer' ? null : roundCoord(l.lng),
    contactMode: l.rubric === 'transfer' ? ('wisal' as const) : l.contactMode,
    photos,
    // Prix réel pour l'annonceur (une cession peut masquer son prix au public)
    ...(canEdit ? { photoItems: images, ownerPrice: l.price, status: l.status, rejectionReason: l.rejectionReason, addressPrivate: l.addressPrivate, viewsCount: l.viewsCount, contactsCount: l.contactsCount, expiresAt: l.expiresAt } : {}),
  };
}

export async function myListings(db: Db, ownerId: string, rubric?: Rubric) {
  const rows = await db
    .select(carteColonnes)
    .from(listings)
    .leftJoin(organizations, eq(organizations.id, listings.organizationId))
    .where(and(eq(listings.ownerId, ownerId), notHeld, rubric ? eq(listings.rubric, rubric) : undefined))
    .orderBy(desc(listings.updatedAt));
  const photos = await photosFor(db, rows.map((r) => r.l.id));
  // Suppression définitive possible seulement sans candidature, demande de dossier, commande ni paiement liés
  const deletion = await listingDeletability(db, rows.map((r) => r.l.id));
  return rows.map(({ l, ...r }) => ({
    ...publicCard({ l, ...r }, photos.get(l.id)),
    status: l.status,
    rejectionReason: l.rejectionReason,
    viewsCount: l.viewsCount,
    contactsCount: l.contactsCount,
    expiresAt: l.expiresAt,
    ...deletion.get(l.id)!,
  }));
}

// ------------------------------------------------------------------ Contact, favoris, signalement

export async function contactListing(
  db: Db,
  listingId: string,
  requester: string | GuestContact,
  input: { message: string; partnerConsent: boolean; partnerConsents?: { partnerId: string; consentVersion: string }[] | undefined; cabinetProjectId?: string | undefined; source: Record<string, string | undefined> },
) {
  const l = await getListingOr404(db, listingId);
  if (l.status !== 'published' || !l.expiresAt || l.expiresAt < new Date()) throw AppError.notFound('Annonce introuvable.');
  if (l.ownerId === requester) throw AppError.badRequest('OWN_LISTING', 'Vous ne pouvez pas contacter votre propre annonce.');
  const lead = await createLead(db, requester, {
    rubric: l.rubric,
    type: 'contact_annonce',
    subjectType: 'listing',
    subjectId: l.id,
    city: l.city,
    message: input.message,
    data: { listingTitle: l.title, listingSlug: l.slug, ownerId: l.ownerId },
    source: input.source,
    partnerConsent: input.partnerConsent,
    partnerConsents: input.partnerConsents,
    cabinetProjectId: input.cabinetProjectId,
  }, {
    ownerId: l.ownerId,
    // Seulement pour une nouvelle demande : un second envoi de la même personne ne compte ni ne prévient deux fois
    within: async (tx) => {
      await tx.update(listings).set({ contactsCount: sql`${listings.contactsCount} + 1`, ...KEEP_UPDATED_AT }).where(eq(listings.id, l.id));
      await notify(tx, { userId: l.ownerId, type: 'listing.contact', title: (await notifText(tx, 'annonce_contact')).title, body: l.title, link: ownerSpacePath(l) });
    },
  });
  return lead;
}

/** Téléphone de l'annonceur : utilisateur connecté, annonce en ligne, contact direct activé par l'équipe Wisal ; jamais pour une cession (anonyme). */
export async function revealPhone(db: Db, listingId: string, viewerId: string, ip?: string) {
  const l = await getListingOr404(db, listingId);
  const live = l.status === 'published' && !!l.expiresAt && l.expiresAt > new Date();
  if (!live || l.contactMode !== 'direct' || l.rubric === 'transfer') throw AppError.forbidden('Contact via l’équipe Wisal uniquement pour cette annonce.');
  const [owner] = await db.select({ phone: users.phone, firstName: users.firstName }).from(users).where(eq(users.id, l.ownerId));
  await audit(db, { actorId: viewerId, action: 'listing.phone_revealed', targetType: 'listing', targetId: l.id, ip });
  return owner!;
}

export async function setContactMode(db: Db, listingId: string, mode: 'wisal' | 'direct', actorId: string) {
  const l = await getListingOr404(db, listingId);
  if (l.rubric === 'transfer' && mode === 'direct') throw AppError.conflict('ANONYMOUS_LISTING', 'Une cession reste anonyme : le contact passe toujours par l’équipe Wisal.');
  const [u] = await db.update(listings).set({ contactMode: mode }).where(eq(listings.id, listingId)).returning();
  if (!u) throw AppError.notFound('Annonce introuvable.');
  await audit(db, { actorId, action: 'listing.contact_mode', targetType: 'listing', targetId: listingId, meta: { mode } });
  return u;
}

export async function toggleFavorite(db: Db, userId: string, listingId: string, on: boolean) {
  const l = await getListingOr404(db, listingId);
  // Ajout : seulement une annonce en ligne (comme la fiche et le contact), sinon un tiers obtiendrait sa carte via /api/favorites.
  // Le retrait reste toujours possible (annonce archivée ou expirée depuis l'ajout).
  if (on && (l.status !== 'published' || !l.expiresAt || l.expiresAt < new Date())) throw AppError.notFound('Annonce introuvable.');
  if (on) await db.insert(favorites).values({ userId, listingId }).onConflictDoNothing();
  else await db.delete(favorites).where(and(eq(favorites.userId, userId), eq(favorites.listingId, listingId)));
}

export async function listFavorites(db: Db, userId: string) {
  const rows = await db
    .select(carteColonnes)
    .from(favorites)
    .innerJoin(listings, eq(listings.id, favorites.listingId))
    .leftJoin(organizations, eq(organizations.id, listings.organizationId))
    .where(and(eq(favorites.userId, userId), notHeld))
    .orderBy(desc(favorites.createdAt));
  const photos = await photosFor(db, rows.map((r) => r.l.id));
  return rows.map((r) => ({ ...publicCard(r, photos.get(r.l.id)), available: r.l.status === 'published' }));
}

/**
 * Un seul signalement ouvert par annonce et par auteur. Personne connectée : un par motif (un autre motif reste utile à la modération).
 * Visiteur : un seul, reconnu par l'empreinte de son adresse IP, gardée au journal.
 */
export async function reportListing(db: Db, listingId: string, reporterId: string | null, reason: string, details?: string, ip?: string) {
  await getListingOr404(db, listingId);
  const visitor = reporterId ? null : hashToken(`report:${ip ?? ''}`);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wisal.signalement:${reporterId ?? visitor}:${listingId}`}, 0))`);
    const same = reporterId
      ? and(eq(reports.reporterId, reporterId), eq(reports.reason, reason))
      : and(isNull(reports.reporterId), sql`exists (select 1 from ${auditLogs} where ${auditLogs.targetType} = 'report' and ${auditLogs.targetId} = ${reports.id}::text and ${auditLogs.action} = 'report.received' and ${auditLogs.meta}->>'visitor' = ${visitor})`);
    const [open] = await tx.select().from(reports).where(and(eq(reports.targetType, 'listing'), eq(reports.targetId, listingId), eq(reports.status, 'open'), same)).limit(1);
    if (open) return open;
    const [r] = await tx.insert(reports).values({ targetType: 'listing', targetId: listingId, reporterId, reason, details: details ?? null }).returning();
    if (visitor) await audit(tx, { action: 'report.received', targetType: 'report', targetId: r!.id, meta: { visitor } });
    return r!;
  });
}

// ------------------------------------------------------------------ Baromètre et cycle de vie

/** Prix médian au m² par ville et type de transaction, publié seulement à partir de `minCount` annonces. */
export async function priceBarometer(db: Db, rubric: Rubric, minCount = 5) {
  const rows = await db
    .select({
      city: listings.city,
      transaction: listings.transaction,
      priceUnit: listings.priceUnit,
      n: sql<number>`count(*)::int`,
      medianPerM2: sql<number>`round(percentile_cont(0.5) within group (order by ${listings.price}::numeric / nullif(${listings.surfaceM2}, 0)))::int`,
    })
    .from(listings)
    .where(and(eq(listings.rubric, rubric), isLive(), sql`${listings.price} is not null`, sql`${listings.surfaceM2} > 0`))
    .groupBy(listings.city, listings.transaction, listings.priceUnit)
    .having(sql`count(*) >= ${minCount}`);
  return { minListings: minCount, items: rows };
}

/**
 * Tâche quotidienne : rappel avant expiration (automatisation « Annonce bientôt expirée », délai, canal et texte
 * réglables dans Admin → Automatisations, renouvellement en un clic), puis expiration.
 */
export async function runListingLifecycle(db: Db): Promise<{ reminded: number; expired: number }> {
  const { runRule } = await import('../automations/automations.service.js');
  const reminded = (await runRule(db, 'listing_expiring'))?.sent ?? 0;
  const expired = await db
    .update(listings)
    .set({ status: 'expired' })
    .where(and(eq(listings.status, 'published'), lt(listings.expiresAt, new Date())))
    .returning({ id: listings.id, rubric: listings.rubric, slug: listings.slug });
  await revalidateListings(expired);
  return { reminded, expired: expired.length };
}
