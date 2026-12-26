import { and, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  accessRequests,
  auditLogs,
  leads,
  leadStages,
  listings,
  organizations,
  products,
  reports,
  staffGrants,
  staffRoleMembers,
  staffRoles,
  users,
} from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { renderMail } from '../emails/emails.templates.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateReferralCode, generateToken } from '../../shared/utils/crypto.js';
import { env } from '../../config/env.js';
import { configWarnings, getTeamConfig } from '../team-notifications/team-notifications.service.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, PLATFORM, userRef } from '../authz/authz.service.js';
import { hashPassword } from '../auth/password.js';
import { issueOtp } from '../auth/otp.service.js';
import { revokeAllSessions } from '../auth/session.service.js';
import { activeSales, releaseLeads, releaseLostSales } from '../leads/leads.service.js';
import { cancelInvitationsFrom } from '../organizations/organizations.invitations.js';
import { KEEP_VERSION } from '../organizations/organizations.practice.js';
import { resetTotp } from '../mfa/mfa.service.js';

/** Relations de la plateforme attribuables (voir authz/model.fga). */
export const PLATFORM_RELATIONS = ['super_admin', 'moderator', 'sales', 'editor', 'notifications_manager', 'staff'] as const;
export type PlatformRelation = (typeof PLATFORM_RELATIONS)[number];
const roleRef = (id: string) => `role:${id}`;

/**
 * Accès d'une personne et contenu d'un rôle : une modification à la fois. Sinon, deux retraits simultanés croiraient chacun
 * que l'autre accès donne encore le droit commercial, et les demandes resteraient à une personne qui ne peut plus les lire.
 */
const lockStaffAccess = (tx: DbOrTx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('wisal.staff_access', 0))`);

// ------------------------------------------------------------------ Équipe Wisal

/** Invitation : compte équipe créé, email avec un code pour choisir son mot de passe (via « mot de passe oublié »). */
export async function inviteStaff(db: Db, input: { email: string; firstName: string; lastName: string; phone: string; relations: PlatformRelation[] }, actorId: string) {
  const [exists] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${input.email.toLowerCase()}`);
  if (exists) throw AppError.conflict('EMAIL_TAKEN', 'Un compte existe déjà avec cette adresse.');
  const user = await db.transaction(async (tx) => {
    const [u] = await tx
      .insert(users)
      .values({
        email: input.email,
        passwordHash: await hashPassword(generateToken(32)),
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        accountType: 'candidate',
        kind: 'staff',
        status: 'active',
        emailVerifiedAt: new Date(),
        referralCode: generateReferralCode(),
      })
      .returning();
    await setGrants(tx as unknown as Db, u!.id, input.relations, actorId);
    await audit(tx, { actorId, action: 'staff.invited', targetType: 'user', targetId: u!.id, meta: { relations: input.relations } });
    return u!;
  });
  await mailStaffInvite(db, user);
  return user;
}

/** Nouvelle invitation, avec un code neuf (première perdue ou partie trop tard). */
export async function resendStaffInvite(db: Db, userId: string, actorId: string) {
  const [user] = await db.select().from(users).where(and(eq(users.id, userId), eq(users.kind, 'staff')));
  if (!user) throw AppError.notFound('Membre de l’équipe introuvable.');
  if (user.status !== 'active') throw AppError.conflict('INVALID_STATUS', 'Réactivez d’abord ce compte.');
  await mailStaffInvite(db, user);
  await audit(db, { actorId, action: 'staff.invite_resent', targetType: 'user', targetId: userId });
}

async function mailStaffInvite(db: Db, user: typeof users.$inferSelect) {
  const code = await issueOtp(db, user.id, 'reset_password');
  // Page du site, la seule où choisir son mot de passe avec un code et en redemander un (comme l'invitation d'un client)
  const link = `${env.WEB_URL}/mot-de-passe-oublie?email=${encodeURIComponent(user.email)}`;
  await sendMail({
    to: user.email,
    ...(await renderMail(db, 'staff_invite', { firstName: user.firstName, code, link, adminUrl: env.ADMIN_URL })),
    tag: 'staff_invite',
    userId: user.id,
  });
}

/** Remplace les relations directes d'un membre de l'équipe (écart appliqué à OpenFGA par l'outbox). */
export async function setGrants(db: Db, userId: string, relations: PlatformRelation[], actorId: string) {
  const current = (await db.select({ relation: staffGrants.relation }).from(staffGrants).where(eq(staffGrants.userId, userId))).map((r) => r.relation);
  const wanted = [...new Set(relations)];
  const toAdd = wanted.filter((r) => !current.includes(r));
  const toRemove = current.filter((r) => !wanted.includes(r as PlatformRelation));
  if (toRemove.length) await db.delete(staffGrants).where(and(eq(staffGrants.userId, userId), inArray(staffGrants.relation, toRemove)));
  if (toAdd.length) await db.insert(staffGrants).values(toAdd.map((relation) => ({ userId, relation })));
  await enqueueTuples(db, {
    writes: toAdd.map((relation) => ({ user: userRef(userId), relation, object: PLATFORM })),
    deletes: toRemove.map((relation) => ({ user: userRef(userId), relation, object: PLATFORM })),
  });
  if (toAdd.length || toRemove.length) await audit(db, { actorId, action: 'staff.grants_changed', targetType: 'user', targetId: userId, meta: { added: toAdd, removed: toRemove } });
}

export async function updateStaffAccess(db: Db, userId: string, input: { relations: PlatformRelation[]; roleIds: string[] }, actorId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u || u.kind !== 'staff') throw AppError.notFound('Membre de l’équipe introuvable.');
  if (userId === actorId && !input.relations.includes('super_admin')) {
    throw AppError.badRequest('SELF_DEMOTION', 'Vous ne pouvez pas retirer votre propre rôle de super admin.');
  }
  await db.transaction(async (tx) => {
    await lockStaffAccess(tx);
    // Verrou sur la personne : ses rôles et accès sont lus puis remplacés sans qu'une autre modification s'intercale
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    const sellers = await activeSales(tx, [userId]);
    const t = tx as unknown as Db;
    await setGrants(t, userId, input.relations, actorId);
    const current = (await tx.select({ roleId: staffRoleMembers.roleId }).from(staffRoleMembers).where(eq(staffRoleMembers.userId, userId))).map((r) => r.roleId);
    const toAdd = input.roleIds.filter((r) => !current.includes(r));
    const toRemove = current.filter((r) => !input.roleIds.includes(r));
    if (toAdd.length) {
      const exist = await tx.select({ id: staffRoles.id }).from(staffRoles).where(inArray(staffRoles.id, toAdd));
      if (exist.length !== toAdd.length) throw AppError.badRequest('UNKNOWN_ROLE', 'Rôle introuvable.');
      await tx.insert(staffRoleMembers).values(toAdd.map((roleId) => ({ roleId, userId })));
    }
    if (toRemove.length) await tx.delete(staffRoleMembers).where(and(eq(staffRoleMembers.userId, userId), inArray(staffRoleMembers.roleId, toRemove)));
    await enqueueTuples(tx, {
      writes: toAdd.map((id) => ({ user: userRef(userId), relation: 'assignee', object: roleRef(id) })),
      deletes: toRemove.map((id) => ({ user: userRef(userId), relation: 'assignee', object: roleRef(id) })),
    });
    await releaseLostSales(tx, sellers, actorId);
  });
}

export async function listStaff(db: Db) {
  const staff = await db.select({ id: users.id, email: users.email, firstName: users.firstName, lastName: users.lastName, status: users.status, mfa: users.totpEnabledAt, lastLoginAt: users.lastLoginAt }).from(users).where(eq(users.kind, 'staff'));
  const grants = await db.select().from(staffGrants);
  const members = await db.select({ userId: staffRoleMembers.userId, roleId: staffRoleMembers.roleId, name: staffRoles.name }).from(staffRoleMembers).innerJoin(staffRoles, eq(staffRoles.id, staffRoleMembers.roleId));
  return staff.map((s) => ({
    ...s,
    mfaEnabled: Boolean(s.mfa),
    mfa: undefined,
    relations: grants.filter((g) => g.userId === s.id).map((g) => g.relation),
    roles: members.filter((m) => m.userId === s.id).map((m) => ({ id: m.roleId, name: m.name })),
  }));
}

// ------------------------------------------------------------------ Rôles personnalisés

export async function upsertRole(db: Db, input: { key: string; name: string; description?: string | undefined; relations: PlatformRelation[] }, actorId: string, id?: string) {
  if (input.relations.includes('super_admin')) throw AppError.badRequest('FORBIDDEN_RELATION', 'Le rôle super admin ne s’attribue qu’individuellement.');
  return db.transaction(async (tx) => {
    await lockStaffAccess(tx);
    // Membres verrouillés avant le changement : une attribution en cours l'attend, puis lit les droits d'après (T9)
    const members = id ? await tx.select({ id: users.id }).from(users).where(inArray(users.id, tx.select({ id: staffRoleMembers.userId }).from(staffRoleMembers).where(eq(staffRoleMembers.roleId, id)))).orderBy(users.id).for('update') : [];
    const sellers = await activeSales(tx, members.map((m) => m.id));
    let previous: string[] = [];
    let role;
    if (id) {
      // Verrou : les droits à retirer se déduisent de cet état (B3, E7)
      const [cur] = await tx.select().from(staffRoles).where(eq(staffRoles.id, id)).for('update');
      if (!cur) throw AppError.notFound('Rôle introuvable.');
      previous = cur.relations;
      [role] = await tx.update(staffRoles).set({ name: input.name, description: input.description ?? null, relations: input.relations }).where(eq(staffRoles.id, id)).returning();
    } else {
      [role] = await tx.insert(staffRoles).values({ ...input, description: input.description ?? null, createdById: actorId }).returning();
    }
    const r = role!;
    const add = input.relations.filter((x) => !previous.includes(x));
    const remove = previous.filter((x) => !input.relations.includes(x as PlatformRelation));
    // Les membres du rôle héritent de ses relations : platform:wisal#<relation>@role:<id>#assignee
    await enqueueTuples(tx, {
      writes: add.map((relation) => ({ user: `${roleRef(r.id)}#assignee`, relation, object: PLATFORM })),
      deletes: remove.map((relation) => ({ user: `${roleRef(r.id)}#assignee`, relation, object: PLATFORM })),
    });
    if (remove.length) await releaseLostSales(tx, sellers, actorId);
    await audit(tx, { actorId, action: id ? 'staff.role_updated' : 'staff.role_created', targetType: 'staff_role', targetId: r.id, meta: { relations: input.relations } });
    return r;
  });
}

export async function listRoles(db: Db) {
  const roles = await db.select().from(staffRoles);
  const counts = await db.select({ roleId: staffRoleMembers.roleId, n: sql<number>`count(*)::int` }).from(staffRoleMembers).groupBy(staffRoleMembers.roleId);
  return roles.map((r) => ({ ...r, members: counts.find((c) => c.roleId === r.id)?.n ?? 0 }));
}

// ------------------------------------------------------------------ Utilisateurs

export async function listUsers(db: Db, f: { q?: string | undefined; kind?: 'customer' | 'staff' | undefined; accountType?: string | undefined; status?: string | undefined; limit: number; offset: number }) {
  const where: (SQL | undefined)[] = [];
  if (f.q) {
    const like = `%${likeEscape(f.q)}%`;
    where.push(or(ilike(users.email, like), ilike(users.lastName, like), ilike(users.firstName, like), ilike(users.phone, like)));
  }
  if (f.kind) where.push(eq(users.kind, f.kind));
  if (f.accountType) where.push(eq(users.accountType, f.accountType as 'practitioner'));
  if (f.status) where.push(eq(users.status, f.status as 'active'));
  return db
    .select({ id: users.id, email: users.email, firstName: users.firstName, lastName: users.lastName, phone: users.phone, kind: users.kind, accountType: users.accountType, status: users.status, professionalVerification: users.professionalVerification, createdAt: users.createdAt, lastLoginAt: users.lastLoginAt, isExample: users.isExample })
    .from(users)
    .where(and(...where))
    .orderBy(desc(users.createdAt))
    .limit(f.limit)
    .offset(f.offset);
}

export async function setUserStatus(db: Db, userId: string, status: 'active' | 'disabled', actorId: string, reason?: string) {
  if (userId === actorId) throw AppError.badRequest('SELF_DISABLE', 'Vous ne pouvez pas désactiver votre propre compte.');
  await db.transaction(async (tx) => {
    const [u] = await tx.update(users).set({ status, ...KEEP_VERSION }).where(and(eq(users.id, userId), sql`${users.status} <> 'pending_email'`)).returning({ id: users.id });
    if (!u) throw AppError.notFound('Compte introuvable ou non confirmé.');
    if (status === 'disabled') {
      await revokeAllSessions(tx, userId);
      await releaseLeads(tx, userId, actorId);
      await cancelInvitationsFrom(tx, userId);
    }
    await audit(tx, { actorId, action: `user.${status === 'disabled' ? 'disabled' : 'enabled'}`, targetType: 'user', targetId: userId, meta: reason ? { reason } : undefined });
  });
}

export async function resetStaffMfa(db: Db, userId: string, actorId: string) {
  await resetTotp(db, userId, actorId);
  await revokeAllSessions(db, userId);
}

// ------------------------------------------------------------------ Journal d'audit et tableau de bord

export async function searchAudit(db: Db, f: { actorId?: string | undefined; action?: string | undefined; targetType?: string | undefined; targetId?: string | undefined; from?: Date | undefined; to?: Date | undefined; limit: number; offset: number }) {
  const where: (SQL | undefined)[] = [];
  if (f.actorId) where.push(eq(auditLogs.actorId, f.actorId));
  if (f.action) where.push(ilike(auditLogs.action, `${likeEscape(f.action)}%`));
  if (f.targetType) where.push(eq(auditLogs.targetType, f.targetType));
  if (f.targetId) where.push(eq(auditLogs.targetId, f.targetId));
  if (f.from) where.push(gte(auditLogs.createdAt, f.from));
  if (f.to) where.push(lte(auditLogs.createdAt, f.to));
  return db
    .select({ id: auditLogs.id, action: auditLogs.action, targetType: auditLogs.targetType, targetId: auditLogs.targetId, meta: auditLogs.meta, ip: auditLogs.ip, createdAt: auditLogs.createdAt, actor: { id: users.id, email: users.email } })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorId))
    .where(and(...where))
    .orderBy(desc(auditLogs.createdAt))
    .limit(f.limit)
    .offset(f.offset);
}

/** Chiffres de la page d'accueil de l'admin : ce qui attend une action de l'équipe. */
export async function overview(db: Db) {
  const n = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  const c = sql<number>`count(*)::int`;
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const weekAgo = new Date(Date.now() - 7 * 24 * 3600_000);
  return {
    leads: {
      today: await n(db.select({ n: c }).from(leads).where(gte(leads.createdAt, dayStart))),
      last7Days: await n(db.select({ n: c }).from(leads).where(gte(leads.createdAt, weekAgo))),
      open: await n(db.select({ n: c }).from(leads).innerJoin(leadStages, eq(leadStages.id, leads.stageId)).where(eq(leadStages.kind, 'open'))),
      // admin-21 : « Non attribuées » est un sous-ensemble des demandes ouvertes (même définition : étape de type « open »)
      unassigned: await n(db.select({ n: c }).from(leads).innerJoin(leadStages, eq(leadStages.id, leads.stageId)).where(and(eq(leadStages.kind, 'open'), isNull(leads.assigneeId)))),
      overdue: await n(db.select({ n: c }).from(leads).where(and(isNull(leads.firstContactAt), isNull(leads.closedAt), lt(leads.slaDueAt, new Date())))),
    },
    toReview: {
      listings: await n(db.select({ n: c }).from(listings).where(eq(listings.status, 'pending_review'))),
      resales: await n(db.select({ n: c }).from(products).where(eq(products.status, 'pending_review'))),
      organizations: await n(db.select({ n: c }).from(organizations).where(eq(organizations.verificationStatus, 'pending'))),
      practitioners: await n(db.select({ n: c }).from(users).where(eq(users.professionalVerification, 'pending'))),
      accessRequests: await n(db.select({ n: c }).from(accessRequests).where(eq(accessRequests.status, 'requested'))),
      reports: await n(db.select({ n: c }).from(reports).where(eq(reports.status, 'open'))),
    },
    users: {
      total: await n(db.select({ n: c }).from(users).where(eq(users.kind, 'customer'))),
      new7Days: await n(db.select({ n: c }).from(users).where(and(eq(users.kind, 'customer'), gte(users.createdAt, weekAgo)))),
    },
    listingsLive: await n(db.select({ n: c }).from(listings).where(and(eq(listings.status, 'published'), sql`${listings.expiresAt} > now()`))),
    /** Catégories de notifications de l'équipe désactivées ou sans destinataire (avertissement du tableau de bord). */
    notificationWarnings: configWarnings(await getTeamConfig(db)),
  };
}
