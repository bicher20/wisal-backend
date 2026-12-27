/**
 * Fiches professionnelles Aménagement (Design) et Travaux (Build) gérées par l'équipe Wisal de A à Z
 * (agent ADMIN-CRUD-2, 18/12/2026) : création au nom d'une structure (existante ou créée pour un compte client),
 * modification de tous les champs sans repasser en modération, portfolio (ajout, suppression, ordre),
 * publication / retrait / correction / suspension, corbeille 30 jours, actions groupées, export CSV, historique.
 * Mêmes règles que pour le professionnel : services cohérents avec les rubriques, prix min ≤ max, 20 photos au plus.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { structureName } from '../../shared/validation/noms.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { contentTrash, memberships, organizations, proPhotos, proProfiles, projectForwards, users } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { fmt } from '../../shared/utils/message.js';
import { uniqueSlug } from '../../shared/utils/slug.js';
import { enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { createProfileSchema, updateProfileSchema } from '../designbuild/designbuild.schema.js';
import { checkServicesMatchRubrics, MAX_PORTFOLIO_PHOTOS, PRO_ORG_TYPES, type Rubric } from '../designbuild/designbuild.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { imageOptions, processImage } from '../uploads/images.js';
import { requestSiteRevalidation, RUBRIC_WRITE_TAGS } from '../../shared/revalidate.js';
import { auditChange } from './admin-content.audit.js';
import { putInTrash, trashDays, trashOf } from './admin-content.trash.js';

type Profile = typeof proProfiles.$inferSelect;
const like = (q: string) => `%${likeEscape(q)}%`;
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const photoUrls = (key: string) => ({ large: storage.publicUrl(`${key}-lg.webp`), small: storage.publicUrl(`${key}-sm.webp`) });

export const proQuery = z.object({
  status: z.enum(['draft', 'pending', 'published', 'rejected', 'suspended']).optional(),
  rubric: z.enum(['design', 'build']).optional(),
  q: z.string().trim().max(100).optional(),
  trash: z.enum(['exclude', 'only', 'include']).default('exclude'),
  limit: z.coerce.number().int().min(1).max(200).default(20),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type ProQuery = z.infer<typeof proQuery>;

export const createProBody = z.strictObject({
  /** Structure professionnelle existante (cabinet de conception ou entreprise de travaux)… */
  organizationId: z.uuid().optional(),
  /** …ou compte client pour lequel créer la structure (il en devient propriétaire). */
  ownerId: z.uuid().optional(),
  organizationName: structureName.optional(),
  data: z.record(z.string(), z.unknown()),
});
export const updateProBody = z.strictObject({ data: z.record(z.string(), z.unknown()) });
const reason = z.string().trim().min(3).max(500);
export const proStatusBody = z
  .strictObject({ action: z.enum(['publish', 'unpublish', 'request_changes', 'suspend']), reason: reason.optional() })
  .refine((v) => v.action === 'publish' || v.action === 'unpublish' || !!v.reason, { path: ['reason'], message: 'Indiquez le motif.' });
export const proBulkBody = z.strictObject({ ids: z.array(z.uuid()).min(1).max(100), action: z.enum(['publish', 'unpublish', 'trash', 'restore']) });
export type ProAction = z.infer<typeof proStatusBody>['action'];

/** Annuaire Aménagement / Travaux du site revalidé après chaque écriture de l'équipe. */
const reval = () => requestSiteRevalidation([...RUBRIC_WRITE_TAGS.designbuild]);

const inTrashSql = sql`exists (select 1 from content_trash t where t.target_type = 'pro_profile' and t.target_id = ${proProfiles.id})`;

function proWhere(q: ProQuery): SQL | undefined {
  return and(
    q.status ? eq(proProfiles.status, q.status) : undefined,
    q.rubric ? sql`${q.rubric}::pro_rubric = any(${proProfiles.rubrics})` : undefined,
    q.q ? or(ilike(organizations.name, like(q.q)), ilike(proProfiles.headline, like(q.q)), ilike(proProfiles.slug, like(q.q)), isUuid(q.q) ? eq(proProfiles.id, q.q) : undefined) : undefined,
    q.trash === 'only' ? inTrashSql : q.trash === 'include' ? undefined : sql`not ${inTrashSql}`,
  );
}

const proSelect = {
  p: proProfiles,
  organizationName: organizations.name,
  organizationType: organizations.type,
  verificationStatus: organizations.verificationStatus,
  photos: sql<number>`(select count(*)::int from pro_photos ph where ph.profile_id = ${proProfiles.id} and ph.origine in ('photo', 'partenaire'))`,
  forwards: sql<number>`(select count(*)::int from project_forwards f where f.profile_id = ${proProfiles.id})`,
  trashId: sql<string | null>`(select t.id from content_trash t where t.target_type = 'pro_profile' and t.target_id = ${proProfiles.id})`,
};

export async function listPros(db: Db, q: ProQuery) {
  const where = proWhere(q);
  const [rows, [total]] = await Promise.all([
    db.select(proSelect).from(proProfiles).innerJoin(organizations, eq(organizations.id, proProfiles.organizationId)).where(where).orderBy(desc(proProfiles.updatedAt)).limit(q.limit).offset(q.offset),
    db.select({ n: count() }).from(proProfiles).innerJoin(organizations, eq(organizations.id, proProfiles.organizationId)).where(where),
  ]);
  return { items: rows.map(({ p, ...r }) => ({ ...p, ...r, verified: r.verificationStatus === 'approved' })), total: total?.n ?? 0 };
}

async function proOr404(db: DbOrTx, id: string): Promise<Profile> {
  const [p] = await db.select().from(proProfiles).where(eq(proProfiles.id, id));
  if (!p) throw AppError.notFound('Fiche introuvable.');
  return p;
}

export async function getPro(db: Db, id: string) {
  const [row] = await db.select(proSelect).from(proProfiles).innerJoin(organizations, eq(organizations.id, proProfiles.organizationId)).where(eq(proProfiles.id, id));
  if (!row) throw AppError.notFound('Fiche introuvable.');
  const photos = await db.select().from(proPhotos).where(eq(proPhotos.profileId, id)).orderBy(asc(proPhotos.position), asc(proPhotos.createdAt));
  const members = await db
    .select({ userId: users.id, name: sql<string>`${users.firstName} || ' ' || ${users.lastName}`, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.organizationId, row.p.organizationId));
  const trash = row.trashId ? await trashOf(db, 'pro_profile', id) : null;
  const { p, ...rest } = row;
  return {
    ...p,
    ...rest,
    verified: rest.verificationStatus === 'approved',
    members,
    photoItems: photos.map((ph) => ({ id: ph.id, caption: ph.caption, ...photoUrls(ph.storageKey), width: ph.width, height: ph.height, origine: ph.origine })),
    trash: trash ? { id: trash.id, deletedAt: trash.deletedAt, purgeAfter: trash.purgeAfter, previousStatus: trash.previousStatus, reason: trash.reason } : null,
  };
}

/** Destinataires des notifications : propriétaires et administrateurs de la structure. */
async function orgAdmins(db: DbOrTx, organizationId: string) {
  return db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.organizationId, organizationId), inArray(memberships.role, ['owner', 'admin'])));
}

export async function createProByStaff(db: Db, input: z.infer<typeof createProBody>, actorId: string, ip?: string) {
  let orgId = input.organizationId;
  if (orgId) {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
    if (!org) throw AppError.badRequest('ORGANIZATION_NOT_FOUND', 'Structure introuvable.');
    if (!(PRO_ORG_TYPES as readonly string[]).includes(org.type)) throw AppError.badRequest('ORG_TYPE', 'Cette structure n’est pas un cabinet de conception ni une entreprise de travaux.');
  } else if (!input.ownerId || !input.organizationName) {
    throw AppError.badRequest('ORGANIZATION_REQUIRED', 'Choisissez une structure professionnelle, ou un compte et le nom de la structure à créer.');
  }
  const fields = createProfileSchema.parse({ ...input.data, ...(orgId ? { organizationId: orgId } : { organizationName: input.organizationName }) });
  const { organizationId: _o, organizationName: _n, ...data } = fields;
  checkServicesMatchRubrics(data.rubrics as Rubric[], data.services);

  const created = await db.transaction(async (tx) => {
    if (!orgId) {
      const [owner] = await tx.select().from(users).where(eq(users.id, input.ownerId!));
      if (!owner || owner.kind !== 'customer') throw AppError.badRequest('OWNER_NOT_FOUND', 'Compte introuvable : choisissez le compte du professionnel.');
      if (owner.status === 'disabled') throw AppError.badRequest('OWNER_DISABLED', 'Ce compte est désactivé.');
      const type = data.rubrics.includes('design') ? 'design_firm' : 'contractor';
      const [org] = await tx.insert(organizations).values({ type, name: input.organizationName!, city: data.cities[0] ?? null }).returning();
      orgId = org!.id;
      await tx.insert(memberships).values({ userId: owner.id, organizationId: orgId, role: 'owner' });
      await enqueueTuples(tx, {
        writes: [
          { user: PLATFORM, relation: 'platform', object: orgRef(orgId) },
          { user: userRef(owner.id), relation: 'owner', object: orgRef(orgId) },
        ],
      });
      await auditChange(tx, { actorId, action: 'organization.created_by_staff', targetType: 'organization', targetId: orgId, after: org as unknown as Record<string, unknown>, ip, extra: { onBehalfOf: owner.id } });
    }
    const [existing] = await tx.select({ id: proProfiles.id }).from(proProfiles).where(eq(proProfiles.organizationId, orgId!));
    if (existing) throw AppError.conflict('PROFILE_EXISTS', 'Cette structure a déjà une fiche professionnelle.');
    const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId!));
    const [p] = await tx.insert(proProfiles).values({ ...data, organizationId: orgId!, slug: uniqueSlug(org!.name) }).returning();
    await auditChange(tx, { actorId, action: 'pro_profile.created_by_staff', targetType: 'pro_profile', targetId: p!.id, after: p as unknown as Record<string, unknown>, ip, extra: { organizationId: orgId } });
    return p!;
  });
  const nt = await notifText(db, 'fiche_pro_preparee');
  await notify(db, (await orgAdmins(db, created.organizationId)).map((o) => ({ userId: o.userId, type: 'pro_profile.created_by_staff', title: nt.title, body: created.headline, link: '/espace/pro' })));
  return created;
}

/** Modification par l'équipe : tous les champs, sans renvoyer la fiche en modération. */
export async function updateProByStaff(db: Db, id: string, raw: Record<string, unknown>, actorId: string, ip?: string) {
  const before = await proOr404(db, id);
  const data = updateProfileSchema.parse(raw);
  const rubrics = (data.rubrics ?? before.rubrics) as Rubric[];
  checkServicesMatchRubrics(rubrics, data.services ?? before.services);
  const min = data.priceMinMad === undefined ? before.priceMinMad : data.priceMinMad;
  const max = data.priceMaxMad === undefined ? before.priceMaxMad : data.priceMaxMad;
  if (min !== null && max !== null && min > max) throw AppError.badRequest('INVALID_PRICE', 'Le prix maximum doit être supérieur au minimum.');
  const [after] = await db.update(proProfiles).set(data).where(eq(proProfiles.id, id)).returning();
  await auditChange(db, { actorId, action: 'pro_profile.updated_by_staff', targetType: 'pro_profile', targetId: id, before: before as unknown as Record<string, unknown>, after: after as unknown as Record<string, unknown>, ip });
  await reval();
  return after!;
}

export async function setProStatus(db: Db, id: string, action: ProAction, reasonText: string | undefined, actorId: string, ip?: string) {
  const before = await proOr404(db, id);
  if (await trashOf(db, 'pro_profile', id)) throw AppError.conflict('IN_TRASH', 'Restaurez d’abord cette fiche depuis la corbeille.');
  let values: Partial<Profile>;
  if (action === 'publish') {
    if (before.description.trim().length < 30 && before.services.length === 0) throw AppError.badRequest('PROFILE_INCOMPLETE', 'Complétez la présentation ou les services avant de publier.');
    values = { status: 'published', publishedAt: before.publishedAt ?? new Date(), rejectionReason: null };
  } else if (action === 'unpublish') {
    if (!['published', 'pending'].includes(before.status)) throw AppError.conflict('INVALID_STATUS', 'Seule une fiche en ligne ou en attente peut être retirée.');
    values = { status: 'draft' };
  } else if (action === 'request_changes') {
    values = { status: 'rejected', rejectionReason: reasonText ?? null };
  } else {
    values = { status: 'suspended', rejectionReason: reasonText ?? null };
  }
  const [after] = await db.update(proProfiles).set(values).where(eq(proProfiles.id, id)).returning();
  await auditChange(db, { actorId, action: `pro_profile.${action}_by_staff`, targetType: 'pro_profile', targetId: id, before: before as unknown as Record<string, unknown>, after: after as unknown as Record<string, unknown>, ip, extra: reasonText ? { reason: reasonText } : undefined });
  const title = (await notifText(db, `fiche_pro_${action}`)).title;
  await notify(db, (await orgAdmins(db, before.organizationId)).map((o) => ({ userId: o.userId, type: 'pro_profile.moderated', title, body: reasonText ?? before.headline, link: '/espace/pro' })));
  await reval();
  return after!;
}

// ----------------------------------------------------------------- Portfolio

/** Photos changées par l'équipe : nouvelle version de la fiche, comme pour le professionnel (Y3). */
const touchProfile = (tx: DbOrTx, id: string) => tx.update(proProfiles).set({ updatedAt: new Date() }).where(eq(proProfiles.id, id));

export async function addProPhotosByStaff(db: Db, id: string, files: { buffer: Buffer; caption?: string | undefined }[], actorId: string, ip?: string) {
  const p = await proOr404(db, id);
  const [{ n }] = (await db.select({ n: count() }).from(proPhotos).where(eq(proPhotos.profileId, id))) as [{ n: number }];
  if (n + files.length > MAX_PORTFOLIO_PHOTOS) throw AppError.badRequest('TOO_MANY_PHOTOS', fmt('{max} photos maximum.', { max: MAX_PORTFOLIO_PHOTOS }));
  const imgOpts = await imageOptions();
  const processed = await Promise.all(files.map((f) => processImage(f.buffer, imgOpts)));
  const rows: (typeof proPhotos.$inferInsert)[] = [];
  for (const [i, img] of processed.entries()) {
    const key = `pros/${p.id}/${randomUUID()}`;
    await storage.put('public', `${key}-lg.webp`, img.large, 'image/webp');
    await storage.put('public', `${key}-sm.webp`, img.small, 'image/webp');
    rows.push({ profileId: p.id, caption: files[i]!.caption ?? null, storageKey: key, width: img.width, height: img.height, position: n + i });
  }
  const inserted = await db.transaction(async (tx) => {
    await touchProfile(tx, id);
    return tx.insert(proPhotos).values(rows).returning();
  });
  await auditChange(db, { actorId, action: 'pro_profile.photos_added_by_staff', targetType: 'pro_profile', targetId: id, ip, extra: { count: inserted.length } });
  await reval();
  return inserted.map((r) => ({ id: r.id, position: r.position }));
}

export async function deleteProPhotoByStaff(db: Db, id: string, photoId: string, actorId: string, ip?: string) {
  await proOr404(db, id);
  const row = await db.transaction(async (tx) => {
    await touchProfile(tx, id);
    const [gone] = await tx.delete(proPhotos).where(and(eq(proPhotos.id, photoId), eq(proPhotos.profileId, id))).returning();
    if (!gone) throw AppError.notFound('Photo introuvable.');
    return gone;
  });
  await storage.delete('public', `${row.storageKey}-lg.webp`).catch(() => undefined);
  await storage.delete('public', `${row.storageKey}-sm.webp`).catch(() => undefined);
  await auditChange(db, { actorId, action: 'pro_profile.photo_deleted_by_staff', targetType: 'pro_profile', targetId: id, ip, extra: { photoId } });
  await reval();
}

export async function reorderProPhotos(db: Db, id: string, ids: string[], actorId: string, ip?: string) {
  await proOr404(db, id);
  const current = await db.select({ id: proPhotos.id }).from(proPhotos).where(eq(proPhotos.profileId, id));
  const known = new Set(current.map((c) => c.id));
  if (ids.length !== known.size || ids.some((x) => !known.has(x))) throw AppError.badRequest('INVALID_ORDER', 'La liste doit contenir toutes les photos de la fiche, une seule fois.');
  await db.transaction(async (tx) => {
    await touchProfile(tx, id);
    for (const [i, photoId] of ids.entries()) await tx.update(proPhotos).set({ position: i }).where(and(eq(proPhotos.id, photoId), eq(proPhotos.profileId, id)));
  });
  await auditChange(db, { actorId, action: 'pro_profile.photos_reordered_by_staff', targetType: 'pro_profile', targetId: id, ip });
  await reval();
}

// ----------------------------------------------------------------- Corbeille

/** Mise à la corbeille : la fiche quitte l'annuaire (suspendue, le professionnel ne peut pas la renvoyer). */
export async function trashPro(db: Db, id: string, reasonText: string | undefined, actorId: string, ip?: string) {
  const before = await proOr404(db, id);
  const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, before.organizationId));
  const r = await db.transaction(async (tx) => {
    await putInTrash(tx, { targetType: 'pro_profile', targetId: id, rubric: before.rubrics.join('+'), title: org?.name ?? before.headline, previousStatus: before.status, reason: reasonText, snapshot: before, actorId });
    const [u] = await tx.update(proProfiles).set({ status: 'suspended' }).where(eq(proProfiles.id, id)).returning();
    await auditChange(tx, { actorId, action: 'pro_profile.trashed', targetType: 'pro_profile', targetId: id, before: { status: before.status }, after: { status: 'suspended' }, ip, extra: { reason: reasonText ?? null, purgeInDays: await trashDays(tx) } });
    return u!;
  });
  await reval();
  return r;
}

export async function restorePro(db: Db, id: string, actorId: string, ip?: string) {
  const before = await proOr404(db, id);
  const t = await trashOf(db, 'pro_profile', id);
  if (!t) throw AppError.conflict('NOT_IN_TRASH', 'Cette fiche n’est pas dans la corbeille.');
  const r = await db.transaction(async (tx) => {
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    const [u] = await tx.update(proProfiles).set({ status: t.previousStatus as Profile['status'] }).where(eq(proProfiles.id, id)).returning();
    await auditChange(tx, { actorId, action: 'pro_profile.restored', targetType: 'pro_profile', targetId: id, before: { status: before.status }, after: { status: u!.status }, ip });
    return u!;
  });
  await reval();
  return r;
}

async function purgePro(db: Db, t: typeof contentTrash.$inferSelect, actorId: string | null, ip?: string) {
  const photos = await db.select({ k: proPhotos.storageKey }).from(proPhotos).where(eq(proPhotos.profileId, t.targetId));
  const [{ n }] = (await db.select({ n: count() }).from(projectForwards).where(eq(projectForwards.profileId, t.targetId))) as [{ n: number }];
  // Demandes transmises et devis : historique commercial (leads) à conserver, la fiche reste archivée dans la corbeille
  if (Number(n) > 0) throw AppError.conflict('HAS_FORWARDS', 'Fiche liée à des demandes de projet transmises : elle reste dans la corbeille pour l’historique des leads.');
  await db.transaction(async (tx) => {
    await tx.delete(proProfiles).where(eq(proProfiles.id, t.targetId)); // photos en cascade ; la structure est conservée
    await tx.delete(contentTrash).where(eq(contentTrash.id, t.id));
    await auditChange(tx, { actorId, action: 'pro_profile.purged', targetType: 'pro_profile', targetId: t.targetId, ip, extra: { title: t.title, automatic: actorId === null, photos: photos.length, forwards: Number(n) } });
  });
  for (const p of photos) {
    await storage.delete('public', `${p.k}-lg.webp`).catch(() => undefined);
    await storage.delete('public', `${p.k}-sm.webp`).catch(() => undefined);
  }
  await reval();
}

export const proTrashHandlers = { pro_profile: { restore: restorePro, purge: purgePro } };
