import { randomBytes } from 'node:crypto';
import { and, arrayContains, asc, count, desc, eq, ilike, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { documents, labOrderEvents, labOrderMessages, labOrders, labProfilePhotos, labProfiles, memberships, organizations, users } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { storage } from '../../shared/storage/storage.js';
import { likeEscape } from '../search/search.sql.js';
import { stillActsFor } from '../organizations/organizations.members.js';
import { AppError } from '../../shared/utils/AppError.js';
import { slugify, uniqueSlug } from '../../shared/utils/slug.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { EXEMPLE, preuve, structureVerifiee } from '../confiance/confiance.js';
import { vraiesPhotos, type Origine } from '../uploads/origine.js';
import { processImage } from '../uploads/images.js';
import { DENTIST_CANCELLABLE, LAB_TRANSITIONS, MATERIALS, ORDER_STATUSES, WORK_TYPES, type OrderStatus } from './lab.constants.js';
import { listLabels } from '../content/content.service.js';
import { renderMail } from '../emails/emails.templates.js';
import { fmt } from '../../shared/utils/message.js';

/** Libellés des étapes d'un bon de travail, modifiables dans l'admin (Libellés et listes > Statuts) ; cache rafraîchi à chaque requête de l'API. */
const statusLabels = () => listLabels('statut.bon_labo', ORDER_STATUSES);

export const PAGE_SIZE = 20;
export const MAX_LAB_PHOTOS = 8;
export const orderRef = (id: string) => `lab_order:${id}`;

// ------------------------------------------------------------------ Laboratoires de l'utilisateur

/** Structures de type laboratoire dont l'utilisateur est membre (avec son rôle). */
export async function myLabs(db: DbOrTx, userId: string) {
  return db
    .select({ id: organizations.id, name: organizations.name, city: organizations.city, verificationStatus: organizations.verificationStatus, role: memberships.role })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, userId), eq(organizations.type, 'lab')))
    .orderBy(asc(organizations.name));
}

/** Le laboratoire doit exister, être de type « lab », et l'utilisateur doit pouvoir le gérer. */
async function assertManageLab(db: DbOrTx, userId: string, orgId: string) {
  const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
  if (!org || org.type !== 'lab') throw AppError.notFound('Laboratoire introuvable.');
  if (!(await check(userId, 'can_manage', orgRef(orgId))) || !(await stillActsFor(db, orgId, userId))) throw AppError.forbidden();
  return org;
}

// ------------------------------------------------------------------ Fiches et annuaire

function photoUrls(key: string) {
  return { large: storage.publicUrl(`${key}-lg.webp`), small: storage.publicUrl(`${key}-sm.webp`) };
}

/** Vraies photos seulement ; `toutes` : le laboratoire voit aussi ses autres images, avec leur origine. */
async function photosFor(db: DbOrTx, orgIds: string[], toutes = false) {
  const map = new Map<string, { id: string; large: string; small: string; width: number; height: number; origine: Origine }[]>();
  if (orgIds.length === 0) return map;
  const rows = await db.select().from(labProfilePhotos).where(and(inArray(labProfilePhotos.organizationId, orgIds), toutes ? undefined : vraiesPhotos(labProfilePhotos.origine))).orderBy(asc(labProfilePhotos.position), asc(labProfilePhotos.createdAt));
  for (const r of rows) {
    const list = map.get(r.organizationId) ?? [];
    list.push({ id: r.id, ...photoUrls(r.storageKey), width: r.width, height: r.height, origine: r.origine });
    map.set(r.organizationId, list);
  }
  return map;
}

type ProfileRow = typeof labProfiles.$inferSelect & { name: string; city: string | null; verificationStatus: 'pending' | 'approved' | 'rejected' };

function publicLab(p: ProfileRow, photos: { large: string; small: string }[] = []) {
  return {
    id: p.organizationId,
    slug: p.slug,
    name: p.name,
    city: p.city,
    verified: preuve(p.isExample, p.verificationStatus === 'approved'),
    isExample: p.isExample,
    /** Un bon de travail peut lui être envoyé (createOrder) : ce n'est pas un badge. */
    acceptsOrders: p.verificationStatus === 'approved',
    description: p.description,
    workTypes: p.workTypes.filter((k) => k in WORK_TYPES),
    materials: p.materials.filter((k) => k in MATERIALS),
    citiesServed: p.citiesServed,
    turnaroundDays: p.turnaroundDays,
    acceptsDigital: p.acceptsDigital,
    photo: photos[0]?.small ?? null,
    photos,
  };
}

const profileSelect = {
  organizationId: labProfiles.organizationId,
  slug: labProfiles.slug,
  description: labProfiles.description,
  workTypes: labProfiles.workTypes,
  materials: labProfiles.materials,
  citiesServed: labProfiles.citiesServed,
  turnaroundDays: labProfiles.turnaroundDays,
  acceptsDigital: labProfiles.acceptsDigital,
  phone: labProfiles.phone,
  website: labProfiles.website,
  published: labProfiles.published,
  isExample: EXEMPLE.lab(),
  createdAt: labProfiles.createdAt,
  updatedAt: labProfiles.updatedAt,
  name: organizations.name,
  city: organizations.city,
  verificationStatus: organizations.verificationStatus,
};

/**
 * Annuaire public : fiches publiées des laboratoires non refusés.
 * Les laboratoires vérifiés par l'équipe Wisal passent en tête et portent le badge « Vérifié ».
 */
export const labVisible = (): SQL => and(eq(labProfiles.published, true), eq(organizations.type, 'lab'), ne(organizations.verificationStatus, 'rejected'))!;

export async function directory(db: Db, q: { city?: string | undefined; workType?: string | undefined; material?: string | undefined; digital?: 'true' | undefined; verified?: 'true' | undefined; acceptsOrders?: 'true' | undefined; q?: string | undefined; page: number }) {
  const where: SQL[] = [labVisible()];
  if (q.city) where.push(or(ilike(organizations.city, likeEscape(q.city)), arrayContains(labProfiles.citiesServed, [q.city]))!);
  if (q.workType) where.push(arrayContains(labProfiles.workTypes, [q.workType]));
  if (q.material) where.push(arrayContains(labProfiles.materials, [q.material]));
  if (q.digital) where.push(eq(labProfiles.acceptsDigital, true));
  if (q.verified) where.push(structureVerifiee(EXEMPLE.lab()));
  if (q.acceptsOrders) where.push(eq(organizations.verificationStatus, 'approved'));
  if (q.q) {
    const term = `%${likeEscape(q.q)}%`;
    where.push(or(ilike(organizations.name, term), ilike(labProfiles.description, term))!);
  }
  const cond = and(...where);
  const [total] = await db.select({ n: count() }).from(labProfiles).innerJoin(organizations, eq(organizations.id, labProfiles.organizationId)).where(cond);
  const rows = await db
    .select(profileSelect)
    .from(labProfiles)
    .innerJoin(organizations, eq(organizations.id, labProfiles.organizationId))
    .where(cond)
    .orderBy(sql`case when ${structureVerifiee(EXEMPLE.lab())} then 0 else 1 end`, desc(labProfiles.updatedAt))
    .limit(PAGE_SIZE)
    .offset((q.page - 1) * PAGE_SIZE);
  const photos = await photosFor(db, rows.map((r) => r.organizationId));
  const n = total?.n ?? 0;
  return { items: rows.map((r) => publicLab(r, photos.get(r.organizationId))), total: n, page: q.page, pages: Math.max(1, Math.ceil(n / PAGE_SIZE)) };
}

export async function labBySlug(db: Db, slug: string) {
  const [row] = await db
    .select(profileSelect)
    .from(labProfiles)
    .innerJoin(organizations, eq(organizations.id, labProfiles.organizationId))
    .where(and(eq(labProfiles.slug, slug), eq(labProfiles.published, true), ne(organizations.verificationStatus, 'rejected')));
  if (!row) throw AppError.notFound('Laboratoire introuvable.');
  const photos = await photosFor(db, [row.organizationId]);
  // Coordonnées directes affichées seulement pour un laboratoire vérifié
  const verified = preuve(row.isExample, row.verificationStatus === 'approved');
  return { ...publicLab(row, photos.get(row.organizationId)), phone: verified ? row.phone : null, website: verified ? row.website : null };
}

export async function getMyProfile(db: Db, userId: string, orgId: string) {
  const org = await assertManageLab(db, userId, orgId);
  const [p] = await db.select().from(labProfiles).where(eq(labProfiles.organizationId, orgId));
  const photos = await photosFor(db, [orgId], true);
  return {
    organization: { id: org.id, name: org.name, city: org.city, verificationStatus: org.verificationStatus, rejectionReason: org.rejectionReason },
    profile: p ?? null,
    photos: photos.get(orgId) ?? [],
  };
}

export async function upsertProfile(
  db: Db,
  userId: string,
  orgId: string,
  input: { description: string; workTypes: string[]; materials: string[]; citiesServed: string[]; turnaroundDays: number | null; acceptsDigital: boolean; phone: string | null; website: string | null; published: boolean },
) {
  const org = await assertManageLab(db, userId, orgId);
  if (input.published && (input.workTypes.length === 0 || input.description.length < 30)) {
    throw AppError.badRequest('PROFILE_INCOMPLETE', 'Pour publier la fiche : une présentation (30 caractères minimum) et au moins un type de travail.');
  }
  const values = { ...input, workTypes: [...new Set(input.workTypes)], materials: [...new Set(input.materials)], citiesServed: [...new Set(input.citiesServed)] };
  const [row] = await db
    .insert(labProfiles)
    .values({ organizationId: orgId, slug: uniqueSlug(slugify(`${org.name} ${org.city ?? ''}`) || 'laboratoire'), ...values })
    .onConflictDoUpdate({ target: labProfiles.organizationId, set: values })
    .returning();
  await audit(db, { actorId: userId, action: 'lab.profile_saved', targetType: 'organization', targetId: orgId, meta: { published: input.published } });
  return row!;
}

export async function addLabPhoto(db: Db, userId: string, orgId: string, buffer: Buffer) {
  await assertManageLab(db, userId, orgId);
  const [n] = await db.select({ n: count() }).from(labProfilePhotos).where(eq(labProfilePhotos.organizationId, orgId));
  if ((n?.n ?? 0) >= MAX_LAB_PHOTOS) throw AppError.badRequest('TOO_MANY_PHOTOS', fmt('{max} photos maximum.', { max: MAX_LAB_PHOTOS }));
  const img = await processImage(buffer);
  const key = `labs/${orgId}/${randomBytes(8).toString('hex')}`;
  await storage.put('public', `${key}-lg.webp`, img.large, 'image/webp');
  await storage.put('public', `${key}-sm.webp`, img.small, 'image/webp');
  const [row] = await db.insert(labProfilePhotos).values({ organizationId: orgId, storageKey: key, width: img.width, height: img.height, position: n?.n ?? 0 }).returning();
  return { id: row!.id, ...photoUrls(key) };
}

export async function deleteLabPhoto(db: Db, userId: string, orgId: string, photoId: string) {
  await assertManageLab(db, userId, orgId);
  const [row] = await db.delete(labProfilePhotos).where(and(eq(labProfilePhotos.id, photoId), eq(labProfilePhotos.organizationId, orgId))).returning();
  if (!row) throw AppError.notFound('Photo introuvable.');
  await storage.delete('public', `${row.storageKey}-lg.webp`).catch(() => undefined);
  await storage.delete('public', `${row.storageKey}-sm.webp`).catch(() => undefined);
}

// ------------------------------------------------------------------ Bons de travail

function newReference(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(6);
  let s = '';
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return `LAB-${new Date().getFullYear()}-${s}`;
}

async function labMemberIds(db: DbOrTx, orgId: string): Promise<{ id: string; email: string; firstName: string; role: string }[]> {
  return db
    .select({ id: users.id, email: users.email, firstName: users.firstName, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.organizationId, orgId), eq(users.status, 'active')));
}

const orderLink = (id: string) => `${env.WEB_URL}/espace/lab/commandes/${id}`;


/** Création d'un bon de travail par un praticien, vers un laboratoire vérifié. */
export async function createOrder(
  db: Db,
  dentistId: string,
  input: { labOrganizationId: string; patientRef: string; workType: string; teeth: number[]; material: string | null; shadeSystem: string | null; shade: string | null; dueDate: string | null; notes: string; details: Record<string, unknown> },
) {
  const [dentist] = await db.select().from(users).where(eq(users.id, dentistId));
  if (!dentist || dentist.accountType !== 'practitioner') {
    throw AppError.forbidden('Les bons de travail sont réservés aux comptes praticiens.');
  }
  const [lab] = await db
    .select({ id: organizations.id, name: organizations.name, type: organizations.type, verificationStatus: organizations.verificationStatus, published: labProfiles.published })
    .from(organizations)
    .leftJoin(labProfiles, eq(labProfiles.organizationId, organizations.id))
    .where(eq(organizations.id, input.labOrganizationId));
  if (!lab || lab.type !== 'lab' || !lab.published) throw AppError.notFound('Laboratoire introuvable.');
  if (lab.verificationStatus !== 'approved') {
    throw AppError.badRequest('LAB_NOT_VERIFIED', 'Ce laboratoire est en cours de vérification par l’équipe Wisal : il ne peut pas encore recevoir de bons de travail.');
  }
  const members = await labMemberIds(db, lab.id);
  // Compte supprimé ou désactivé : personne ne lirait le bon (A04-4)
  if (!members.length) throw AppError.conflict('LAB_UNAVAILABLE', 'Ce laboratoire ne peut pas recevoir de bon de travail pour le moment. Choisissez-en un autre.');
  if (members.some((m) => m.id === dentistId)) throw AppError.badRequest('OWN_LAB', 'Vous ne pouvez pas envoyer un bon de travail à votre propre laboratoire.');

  const teeth = [...new Set(input.teeth)].sort((a, b) => a - b);
  const order = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(labOrders)
      .values({ ...input, teeth, reference: newReference(), dentistId, status: 'sent' })
      .returning();
    await tx.insert(labOrderEvents).values({ orderId: row!.id, status: 'sent', actorId: dentistId });
    await enqueueTuples(tx, {
      writes: [
        { user: PLATFORM, relation: 'platform', object: orderRef(row!.id) },
        { user: orgRef(lab.id), relation: 'lab', object: orderRef(row!.id) },
        { user: userRef(dentistId), relation: 'dentist', object: orderRef(row!.id) },
      ],
    });
    const nt = await notifText(tx, 'lab_bon_recu', { reference: row!.reference });
    await notify(
      tx,
      members.map((m) => ({ userId: m.id, type: 'lab.order_received', title: nt.title, body: WORK_TYPES[input.workType]!.label, link: `/espace/lab/commandes/${row!.id}` })),
    );
    await audit(tx, { actorId: dentistId, action: 'lab.order_created', targetType: 'lab_order', targetId: row!.id, meta: { lab: lab.id, workType: input.workType } });
    return row!;
  });
  for (const m of members.filter((x) => x.role === 'owner' || x.role === 'admin')) {
    await sendMail({
      to: m.email,
      ...(await renderMail(db, 'lab_order_received', { firstName: m.firstName, reference: order.reference, workType: WORK_TYPES[input.workType]!.label, link: orderLink(order.id) })),
      tag: 'lab_order_received',
      userId: m.id,
    }).catch(() => undefined);
  }
  return order;
}

export type OrderRole = { isDentist: boolean; isLab: boolean; isStaff: boolean };

/**
 * Accès à un bon : le praticien qui l'a envoyé (contrôle direct en base, sans délai), les membres du laboratoire
 * destinataire et l'équipe Wisal (via OpenFGA). Refus par défaut ; 404 pour ne pas révéler l'existence.
 */
export async function loadOrderFor(db: DbOrTx, userId: string, orderId: string) {
  const [order] = await db.select().from(labOrders).where(eq(labOrders.id, orderId));
  if (!order) throw AppError.notFound('Bon de travail introuvable.');
  const isDentist = order.dentistId === userId;
  const isLab = !isDentist && (await check(userId, 'can_work', orderRef(order.id))) && (await stillActsFor(db, order.labOrganizationId, userId, { member: true }));
  const isStaff = !isDentist && !isLab && (await check(userId, 'can_view', orderRef(order.id)));
  if (!isDentist && !isLab && !isStaff) throw AppError.notFound('Bon de travail introuvable.');
  return { order, role: { isDentist, isLab, isStaff } satisfies OrderRole };
}

/**
 * Messages et pièces d'un bon : le praticien et le laboratoire seulement. L'équipe Wisal lit le bon, jamais ce qui peut
 * identifier un patient (photos, empreintes, échanges ; docs/rubriques/lab.md, A04-6).
 */
export async function loadOrderAsParty(db: DbOrTx, userId: string, orderId: string) {
  const found = await loadOrderFor(db, userId, orderId);
  if (!found.role.isDentist && !found.role.isLab) throw AppError.forbidden('Seuls le praticien et le laboratoire échangent sur ce bon.');
  return found;
}

export async function orderDetail(db: DbOrTx, userId: string, orderId: string) {
  const { order, role } = await loadOrderFor(db, userId, orderId);
  const [lab] = await db.select({ id: organizations.id, name: organizations.name, city: organizations.city, slug: labProfiles.slug, phone: labProfiles.phone }).from(organizations).leftJoin(labProfiles, eq(labProfiles.organizationId, organizations.id)).where(eq(organizations.id, order.labOrganizationId));
  const [dentist] = await db.select({ firstName: users.firstName, lastName: users.lastName, phone: users.phone, email: users.email }).from(users).where(eq(users.id, order.dentistId));
  const events = await db.select({ status: labOrderEvents.status, note: labOrderEvents.note, createdAt: labOrderEvents.createdAt }).from(labOrderEvents).where(eq(labOrderEvents.orderId, order.id)).orderBy(asc(labOrderEvents.createdAt));
  return {
    order: publicOrder(order),
    lab: lab ?? null,
    dentist: dentist ? { name: `Dr ${dentist.firstName} ${dentist.lastName}`, phone: dentist.phone, email: dentist.email } : null,
    events,
    role,
    allowedTransitions: role.isLab ? LAB_TRANSITIONS[order.status] : [],
    canCancel: (role.isDentist && DENTIST_CANCELLABLE.includes(order.status)) || (role.isLab && LAB_TRANSITIONS[order.status].includes('cancelled')),
  };
}

/** Pièce déposée par le côté (praticien ou laboratoire) de ce lecteur. */
export const ownSide = (doc: { uploadedById: string | null }, order: { dentistId: string }, role: { isDentist: boolean }) => (doc.uploadedById === order.dentistId) === role.isDentist;
export const orderClosed = (o: { status: OrderStatus }) => o.status === 'cancelled' || o.status === 'delivered';

/** Pièces du bon. `removable` : ce lecteur peut la retirer (même règle que `DELETE /orders/:id/files/:docId`). */
export async function orderFiles(db: Db, { order, role }: { order: { id: string; status: OrderStatus }; role: { isDentist: boolean } }) {
  const rows = await db
    .select({ id: documents.id, filename: documents.filename, mime: documents.mime, sizeBytes: documents.sizeBytes, createdAt: documents.createdAt, uploadedById: documents.uploadedById, dentistId: labOrders.dentistId })
    .from(documents)
    .innerJoin(labOrders, eq(labOrders.id, documents.contextId))
    .where(and(eq(documents.contextType, 'lab_order'), eq(documents.contextId, order.id)))
    .orderBy(desc(documents.createdAt));
  return rows.map(({ uploadedById, dentistId, ...f }) => ({ ...f, removable: !orderClosed(order) && ownSide({ uploadedById }, { dentistId }, role) }));
}

function publicOrder(o: typeof labOrders.$inferSelect) {
  return {
    id: o.id,
    reference: o.reference,
    labOrganizationId: o.labOrganizationId,
    patientRef: o.patientRef,
    workType: o.workType,
    workTypeLabel: WORK_TYPES[o.workType]?.label ?? o.workType,
    teeth: o.teeth,
    material: o.material,
    materialLabel: o.material ? (MATERIALS[o.material] ?? o.material) : null,
    shadeSystem: o.shadeSystem,
    shade: o.shade,
    dueDate: o.dueDate,
    notes: o.notes,
    details: o.details,
    status: o.status,
    statusLabel: statusLabels()[o.status],
    cancelReason: o.cancelReason,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

/** Listes : « mes bons envoyés » (praticien) ou « bons reçus » d'un laboratoire dont l'utilisateur est membre. */
export async function listOrders(db: Db, userId: string, q: { as: 'dentist' | 'lab'; labOrganizationId?: string | undefined; status?: string | undefined; page: number }) {
  const where: SQL[] = [];
  if (q.as === 'dentist') where.push(eq(labOrders.dentistId, userId));
  else {
    const labs = await myLabs(db, userId);
    const ids = q.labOrganizationId ? labs.filter((l) => l.id === q.labOrganizationId).map((l) => l.id) : labs.map((l) => l.id);
    if (ids.length === 0) return { items: [], total: 0, page: q.page, pages: 1 };
    where.push(inArray(labOrders.labOrganizationId, ids));
  }
  if (q.status === 'open') where.push(sql`${labOrders.status} not in ('delivered', 'cancelled')`);
  else if (q.status) where.push(eq(labOrders.status, q.status as OrderStatus));
  const cond = and(...where);
  const [total] = await db.select({ n: count() }).from(labOrders).where(cond);
  const rows = await db
    .select({ o: labOrders, labName: organizations.name, dentistFirst: users.firstName, dentistLast: users.lastName })
    .from(labOrders)
    .innerJoin(organizations, eq(organizations.id, labOrders.labOrganizationId))
    .innerJoin(users, eq(users.id, labOrders.dentistId))
    .where(cond)
    .orderBy(desc(labOrders.updatedAt))
    .limit(PAGE_SIZE)
    .offset((q.page - 1) * PAGE_SIZE);
  const unread = await unreadCounts(db, rows.map((r) => r.o.id), q.as === 'lab');
  const n = total?.n ?? 0;
  return {
    items: rows.map((r) => ({ ...publicOrder(r.o), labName: r.labName, dentistName: `Dr ${r.dentistFirst} ${r.dentistLast}`, unreadMessages: unread.get(r.o.id) ?? 0 })),
    total: n,
    page: q.page,
    pages: Math.max(1, Math.ceil(n / PAGE_SIZE)),
  };
}

/** Changement d'étape : réservé au laboratoire, selon les transitions autorisées. */
export async function changeStatus(db: Db, userId: string, orderId: string, next: OrderStatus, note?: string) {
  const { order, role } = await loadOrderFor(db, userId, orderId);
  if (!role.isLab) throw AppError.forbidden('Seul le laboratoire fait avancer le bon de travail.');
  if (!LAB_TRANSITIONS[order.status].includes(next)) {
    throw AppError.conflict('INVALID_TRANSITION', fmt('Passage impossible de « {de} » à « {vers} ».', { de: statusLabels()[order.status], vers: statusLabels()[next] }));
  }
  if (next === 'cancelled' && !note) throw AppError.badRequest('REASON_REQUIRED', 'Indiquez la raison de l’annulation.');
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(labOrders)
      .set({ status: next, cancelReason: next === 'cancelled' ? (note ?? null) : order.cancelReason })
      .where(and(eq(labOrders.id, order.id), eq(labOrders.status, order.status)))
      .returning();
    if (!row) throw AppError.conflict('CONCURRENT_UPDATE', 'Le bon de travail vient d’être modifié. Rechargez la page.');
    await tx.insert(labOrderEvents).values({ orderId: order.id, status: next, actorId: userId, note: note ?? null });
    await notify(tx, { userId: order.dentistId, type: 'lab.order_status', title: (await notifText(tx, 'lab_bon_etape', { reference: order.reference, etape: statusLabels()[next] })).title, body: note, link: `/espace/lab/commandes/${order.id}` });
    await audit(tx, { actorId: userId, action: 'lab.order_status', targetType: 'lab_order', targetId: order.id, meta: { from: order.status, to: next } });
    return row;
  });
  const [dentist] = await db.select({ email: users.email, firstName: users.firstName }).from(users).where(eq(users.id, order.dentistId));
  if (dentist) {
    await sendMail({
      to: dentist.email,
      ...(await renderMail(db, 'lab_order_status', { firstName: dentist.firstName, status: statusLabels()[next], reference: order.reference, workType: WORK_TYPES[order.workType]?.label ?? order.workType, link: orderLink(order.id) })),
      tag: 'lab_order_status',
      userId: order.dentistId,
    }).catch(() => undefined);
  }
  return publicOrder(updated);
}

/** Annulation par le praticien, tant que la fabrication n'a pas commencé. */
export async function cancelByDentist(db: Db, userId: string, orderId: string, reason: string) {
  const { order, role } = await loadOrderFor(db, userId, orderId);
  if (!role.isDentist) throw AppError.forbidden();
  if (!DENTIST_CANCELLABLE.includes(order.status)) {
    throw AppError.conflict('TOO_LATE', 'La fabrication a commencé : contactez le laboratoire par la messagerie du bon.');
  }
  const members = await labMemberIds(db, order.labOrganizationId);
  return db.transaction(async (tx) => {
    const [row] = await tx.update(labOrders).set({ status: 'cancelled', cancelReason: reason }).where(and(eq(labOrders.id, order.id), eq(labOrders.status, order.status))).returning();
    if (!row) throw AppError.conflict('CONCURRENT_UPDATE', 'Le bon de travail vient d’être modifié. Rechargez la page.');
    await tx.insert(labOrderEvents).values({ orderId: order.id, status: 'cancelled', actorId: userId, note: reason });
    const nt = await notifText(tx, 'lab_bon_annule', { reference: order.reference });
    await notify(tx, members.map((m) => ({ userId: m.id, type: 'lab.order_cancelled', title: nt.title, body: reason, link: `/espace/lab/commandes/${order.id}` })));
    await audit(tx, { actorId: userId, action: 'lab.order_cancelled', targetType: 'lab_order', targetId: order.id });
    return publicOrder(row);
  });
}

// ------------------------------------------------------------------ Messagerie du bon

async function unreadCounts(db: Db, orderIds: string[], forLab: boolean) {
  const map = new Map<string, number>();
  if (orderIds.length === 0) return map;
  const rows = await db
    .select({ id: labOrderMessages.orderId, n: count() })
    .from(labOrderMessages)
    .where(and(inArray(labOrderMessages.orderId, orderIds), eq(labOrderMessages.fromLab, !forLab), sql`${labOrderMessages.readAt} is null`))
    .groupBy(labOrderMessages.orderId);
  for (const r of rows) map.set(r.id, r.n);
  return map;
}

export async function listMessages(db: Db, userId: string, orderId: string) {
  const { order, role } = await loadOrderAsParty(db, userId, orderId);
  // Marque comme lus les messages de l'autre partie
  await db
    .update(labOrderMessages)
    .set({ readAt: new Date() })
    .where(and(eq(labOrderMessages.orderId, order.id), eq(labOrderMessages.fromLab, role.isDentist), sql`${labOrderMessages.readAt} is null`));
  const rows = await db
    .select({ id: labOrderMessages.id, body: labOrderMessages.body, fromLab: labOrderMessages.fromLab, createdAt: labOrderMessages.createdAt, authorFirst: users.firstName })
    .from(labOrderMessages)
    .leftJoin(users, eq(users.id, labOrderMessages.authorId))
    .where(eq(labOrderMessages.orderId, order.id))
    .orderBy(asc(labOrderMessages.createdAt))
    .limit(500);
  return { items: rows.map((r) => ({ ...r, mine: role.isLab ? r.fromLab : !r.fromLab })) };
}

/** `found` : accès contrôlé par `loadOrderAsParty`, avant la transaction (B8-1) ; ce qui est en base est relu dedans. */
export async function postMessage(db: Db, userId: string, found: Awaited<ReturnType<typeof loadOrderAsParty>>, body: string) {
  const { order, role } = found;
  const recipients = role.isLab ? [order.dentistId] : (await labMemberIds(db, order.labOrganizationId)).map((m) => m.id);
  return db.transaction(async (tx) => {
    const [now] = await tx.select({ dentistId: labOrders.dentistId }).from(labOrders).where(eq(labOrders.id, order.id)).for('update');
    const [member] = role.isLab ? await tx.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.organizationId, order.labOrganizationId), eq(memberships.userId, userId))) : [];
    if (!now || (role.isLab ? !member : now.dentistId !== userId)) throw AppError.notFound('Bon de travail introuvable.');
    const [msg] = await tx.insert(labOrderMessages).values({ orderId: order.id, authorId: userId, fromLab: role.isLab, body }).returning();
    await tx.update(labOrders).set({ updatedAt: new Date() }).where(eq(labOrders.id, order.id));
    const nt = await notifText(tx, 'lab_bon_message', { reference: order.reference });
    await notify(tx, recipients.map((id) => ({ userId: id, type: 'lab.order_message', title: nt.title, body: body.slice(0, 140), link: `/espace/lab/commandes/${order.id}` })));
    return { id: msg!.id, body: msg!.body, fromLab: msg!.fromLab, createdAt: msg!.createdAt, mine: true };
  });
}

// ------------------------------------------------------------------ Supervision par l'équipe Wisal

export type StaffOrdersQuery = { status?: string | undefined; labOrganizationId?: string | undefined; q?: string | undefined; page: number; pageSize: number };

/**
 * Liste des bons de travail pour l'équipe Wisal (droit OpenFGA `can_supervise_lab`). Minimisation (loi 09-08) :
 * ni référence patient, ni notes cliniques, ni messages ; le détail d'un bon reste soumis au contrôle `can_view`.
 */
export async function staffListOrders(db: Db, q: StaffOrdersQuery) {
  const where: (SQL | undefined)[] = [];
  if (q.status === 'open') where.push(sql`${labOrders.status} not in ('delivered', 'cancelled')`);
  else if (q.status) where.push(eq(labOrders.status, q.status as OrderStatus));
  if (q.labOrganizationId) where.push(eq(labOrders.labOrganizationId, q.labOrganizationId));
  if (q.q) {
    const like = `%${likeEscape(q.q)}%`;
    where.push(or(ilike(labOrders.reference, like), ilike(organizations.name, like)));
  }
  const cond = and(...where);
  const [total] = await db.select({ n: count() }).from(labOrders).innerJoin(organizations, eq(organizations.id, labOrders.labOrganizationId)).where(cond);
  const rows = await db
    .select({
      id: labOrders.id,
      reference: labOrders.reference,
      workType: labOrders.workType,
      status: labOrders.status,
      dueDate: labOrders.dueDate,
      createdAt: labOrders.createdAt,
      updatedAt: labOrders.updatedAt,
      labId: organizations.id,
      labName: organizations.name,
      labCity: organizations.city,
      labVerified: structureVerifiee(EXEMPLE.organization()),
      dentistFirst: users.firstName,
      dentistLast: users.lastName,
    })
    .from(labOrders)
    .innerJoin(organizations, eq(organizations.id, labOrders.labOrganizationId))
    .innerJoin(users, eq(users.id, labOrders.dentistId))
    .where(cond)
    .orderBy(desc(labOrders.updatedAt), desc(labOrders.id))
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  const n = total?.n ?? 0;
  return {
    items: rows.map((r) => ({
      id: r.id,
      reference: r.reference,
      workType: r.workType,
      workTypeLabel: WORK_TYPES[r.workType]?.label ?? r.workType,
      status: r.status,
      statusLabel: statusLabels()[r.status],
      dueDate: r.dueDate,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lab: { id: r.labId, name: r.labName, city: r.labCity, verified: r.labVerified },
      dentistName: `Dr ${r.dentistFirst} ${r.dentistLast}`,
    })),
    total: n,
    page: q.page,
    pageSize: q.pageSize,
  };
}
