/**
 * Comptes clients et structures gérés par l'équipe Wisal (agent ADMIN-CRUD-2, 18/12/2026) :
 * recherche, fiche, modification des coordonnées, création d'un compte au nom d'un client (invitation par e-mail :
 * le client choisit lui-même son mot de passe, jamais l'équipe), désactivation / réactivation, droit à l'effacement
 * (anonymisation existante, super admin), structures (nom, ville, type, membres, transfert de propriété), export CSV.
 * Les comptes de l'équipe restent gérés par le super admin (écran Équipe) : ils sont exclus d'ici.
 */
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { checkedPerson, checkedStructure, nameEdit, personName, structureName } from '../../shared/validation/noms.js';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, listings, memberships, organizations, organizationType, otpCodes, users } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { logger } from '../../shared/utils/logger.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateReferralCode, generateToken } from '../../shared/utils/crypto.js';
import { anonymizeAccount } from '../account/account.service.js';
import { email, moroccanPhone, ORG_FOR_ACCOUNT, PUBLIC_ACCOUNT_TYPES } from '../auth/auth.schema.js';
import { issueOtp } from '../auth/otp.service.js';
import { hashPassword } from '../auth/password.js';
import { forgetDevices } from '../auth/devices.service.js';
import { revokeAllSessions } from '../auth/session.service.js';
import { enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { followRename, lockPartnersOf } from '../consents/consents.service.js';
import { suivreAdresse } from '../emails/emails.adresse.js';
import { signalerInvitation } from '../emails/emails.invitations.js';
import { renderMail } from '../emails/emails.templates.js';
import { revalidateListings } from '../listings/listings.revalidate.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { touchPending } from '../organizations/organizations.identity.js';
import { assertNotErased, followPracticeCity, KEEP_VERSION, LOCK_PERSON, lockPractitioners, ownersOf, practicesOf } from '../organizations/organizations.practice.js';
import { cancelAdminInvitationsBy, cancelInvitationsBy, cancelInvitationsFrom, invite, listInvitations } from '../organizations/organizations.invitations.js';
import { detachMember, lockMembers } from '../organizations/organizations.members.js';
import { auditChange } from './admin-content.audit.js';

const like = (q: string) => `%${likeEscape(q)}%`;
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const page = { limit: z.coerce.number().int().min(1).max(200).default(20), offset: z.coerce.number().int().min(0).max(100_000).default(0) };
const accountTypeEnum = z.enum(PUBLIC_ACCOUNT_TYPES);
const name = personName;

// ======================================================================= Schémas

export const usersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  accountType: accountTypeEnum.optional(),
  status: z.enum(['pending_email', 'active', 'disabled']).optional(),
  erased: z.enum(['exclude', 'only', 'include']).default('exclude'),
  ids: z.string().trim().max(4000).optional(),
  ...page,
});
export type UsersQuery = z.infer<typeof usersQuery>;

export const createUserBody = z.strictObject({
  email,
  firstName: name,
  lastName: name,
  phone: moroccanPhone,
  accountType: accountTypeEnum,
  /** Structure à créer pour le compte (cabinet, agence…) ; nom obligatoire pour les comptes à structure. */
  organizationName: structureName.optional(),
  city: z.string().trim().min(2).max(80).optional(),
  /** Envoyer tout de suite l'invitation (par défaut oui). */
  sendInvite: z.boolean().default(true),
});

export const updateUserBody = z
  .strictObject({ email, firstName: nameEdit, lastName: nameEdit, phone: moroccanPhone, accountType: accountTypeEnum })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Aucune modification.' });

export const userStatusBody = z.strictObject({ status: z.enum(['active', 'disabled']), reason: z.string().trim().min(3).max(500).optional() });
export const eraseBody = z.strictObject({
  /** Saisie de l'adresse e-mail du compte : confirmation explicite d'une action irréversible. */
  confirmEmail: email,
  reason: z.string().trim().min(3).max(500),
});

export const orgsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(organizationType.enumValues).optional(),
  verificationStatus: z.enum(['pending', 'approved', 'rejected']).optional(),
  ids: z.string().trim().max(4000).optional(),
  ...page,
});
export type OrgsQuery = z.infer<typeof orgsQuery>;

export const createOrgBody = z.strictObject({
  ownerId: z.uuid(),
  type: z.enum(organizationType.enumValues),
  name: structureName,
  city: z.string().trim().min(2).max(80).optional(),
});
export const updateOrgBody = z
  .strictObject({ name: nameEdit, city: z.string().trim().min(2).max(80).nullable(), type: z.enum(organizationType.enumValues) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Aucune modification.' });
export const memberBody = z.strictObject({ userId: z.uuid(), role: z.enum(['owner', 'admin', 'member']) });

/** Identifiants d'une sélection (export des lignes cochées) : liste séparée par des virgules. */
export function parseIds(v: string | undefined): string[] | undefined {
  if (!v) return undefined;
  const ids = v.split(',').map((x) => x.trim()).filter(Boolean);
  if (ids.length > 200 || ids.some((x) => !isUuid(x))) throw AppError.badRequest('INVALID_IDS', 'Sélection invalide.');
  return ids;
}

// ======================================================================= Utilisateurs

const ERASED = sql`${users.deletionRequestedAt} is not null`;

function usersWhere(q: UsersQuery): SQL | undefined {
  const ids = parseIds(q.ids);
  return and(
    eq(users.kind, 'customer'),
    ids ? inArray(users.id, ids) : undefined,
    q.accountType ? eq(users.accountType, q.accountType) : undefined,
    q.status ? eq(users.status, q.status) : undefined,
    q.erased === 'only' ? ERASED : q.erased === 'include' ? undefined : sql`not (${ERASED})`,
    q.q
      ? or(ilike(users.email, like(q.q)), ilike(users.firstName, like(q.q)), ilike(users.lastName, like(q.q)), ilike(users.phone, like(q.q)), sql`(${users.firstName} || ' ' || ${users.lastName}) ilike ${like(q.q)}`, isUuid(q.q) ? eq(users.id, q.q) : undefined)
      : undefined,
  );
}

const userColumns = {
  id: users.id,
  email: users.email,
  firstName: users.firstName,
  lastName: users.lastName,
  phone: users.phone,
  accountType: users.accountType,
  status: users.status,
  emailVerifiedAt: users.emailVerifiedAt,
  professionalVerification: users.professionalVerification,
  lastLoginAt: users.lastLoginAt,
  deletionRequestedAt: users.deletionRequestedAt,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
  organizations: sql<string | null>`(select string_agg(o.name, ', ' order by o.name) from memberships m join organizations o on o.id = m.organization_id where m.user_id = "users"."id")`,
  listings: sql<number>`(select count(*)::int from listings l where l.owner_id = "users"."id")`,
};

export async function listUsers(db: Db, q: UsersQuery) {
  const where = usersWhere(q);
  const [items, [total]] = await Promise.all([
    db.select(userColumns).from(users).where(where).orderBy(desc(users.createdAt)).limit(q.limit).offset(q.offset),
    db.select({ n: count() }).from(users).where(where),
  ]);
  return { items, total: total?.n ?? 0 };
}

async function customerOr404(db: DbOrTx, id: string) {
  const [u] = await db.select().from(users).where(eq(users.id, id));
  // Comptes de l'équipe : même réponse qu'introuvable (gérés par le super admin dans l'écran Équipe)
  if (!u || u.kind !== 'customer') throw AppError.notFound('Compte introuvable.');
  return u;
}

/** Fiche d'un compte : coordonnées (jamais de secret), structures, volumes. */
export async function getUser(db: Db, id: string) {
  await customerOr404(db, id);
  const [u] = await db.select(userColumns).from(users).where(eq(users.id, id));
  const orgs = await db
    .select({ id: organizations.id, name: organizations.name, type: organizations.type, city: organizations.city, verificationStatus: organizations.verificationStatus, role: memberships.role })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(eq(memberships.userId, id))
    .orderBy(asc(organizations.name));
  const [live] = await db.select({ n: count() }).from(listings).where(and(eq(listings.ownerId, id), eq(listings.status, 'published')));
  return { ...u!, organizationItems: orgs, publishedListings: live?.n ?? 0 };
}

async function emailTaken(db: DbOrTx, value: string, exceptId?: string) {
  const [u] = await db.select({ id: users.id }).from(users).where(and(sql`lower(${users.email}) = ${value.toLowerCase()}`, exceptId ? ne(users.id, exceptId) : undefined));
  return !!u;
}

/** Invitation : code pour choisir son mot de passe (10 min) + lien vers la page qui en redemande un. */
export async function sendInvite(db: Db, userId: string, actorId: string, ip?: string) {
  const u = await customerOr404(db, userId);
  if (u.status !== 'active') throw AppError.conflict('INVALID_STATUS', 'Réactivez d’abord ce compte.');
  if (u.deletionRequestedAt) throw AppError.conflict('ERASED', 'Ce compte a été anonymisé.');
  const code = await issueOtp(db, u.id, 'reset_password');
  const link = `${env.WEB_URL}/mot-de-passe-oublie?email=${encodeURIComponent(u.email)}`;
  await sendMail({
    to: u.email,
    ...(await renderMail(db, 'account_invite', { firstName: u.firstName, code, link })),
    tag: 'account_invite',
    userId: u.id,
    priority: 'critical',
  });
  await auditChange(db, { actorId, action: 'user.invited_by_staff', targetType: 'user', targetId: u.id, ip });
}

/** Création d'un compte au nom d'un client : jamais de mot de passe choisi par l'équipe (aléatoire, puis invitation). */
export async function createUser(db: Db, input: z.infer<typeof createUserBody>, actorId: string, ip?: string) {
  if (await emailTaken(db, input.email)) throw AppError.conflict('EMAIL_TAKEN', 'Un compte existe déjà avec cette adresse.');
  const orgType = ORG_FOR_ACCOUNT[input.accountType as keyof typeof ORG_FOR_ACCOUNT] as string | undefined;
  if (orgType && !input.organizationName) throw AppError.badRequest('ORGANIZATION_REQUIRED', 'Indiquez le nom de la structure (cabinet, agence, laboratoire…).');
  const user = await db.transaction(async (tx) => {
    const [u] = await tx
      .insert(users)
      .values({
        email: input.email,
        passwordHash: await hashPassword(generateToken(32)),
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        accountType: input.accountType,
        kind: 'customer',
        status: 'active',
        // Adresse transmise par le client à l'équipe (comme l'invitation de l'équipe) ; le code reçu la confirme aussi
        emailVerifiedAt: new Date(),
        referralCode: generateReferralCode(),
      })
      .returning();
    if (orgType) {
      const [org] = await tx.insert(organizations).values({ type: orgType as 'cabinet', name: input.organizationName!, city: input.city ?? null }).returning();
      await tx.insert(memberships).values({ userId: u!.id, organizationId: org!.id, role: 'owner' });
      await enqueueTuples(tx, {
        writes: [
          { user: PLATFORM, relation: 'platform', object: orgRef(org!.id) },
          { user: userRef(u!.id), relation: 'owner', object: orgRef(org!.id) },
        ],
      });
      await auditChange(tx, { actorId, action: 'organization.created_by_staff', targetType: 'organization', targetId: org!.id, after: org as unknown as Record<string, unknown>, ip, extra: { onBehalfOf: u!.id } });
    }
    const { passwordHash: _p, ...safe } = u!;
    await auditChange(tx, { actorId, action: 'user.created_by_staff', targetType: 'user', targetId: u!.id, after: { email: safe.email, firstName: safe.firstName, lastName: safe.lastName, phone: safe.phone, accountType: safe.accountType }, ip });
    return u!;
  });
  if (input.sendInvite) await sendInvite(db, user.id, actorId, ip);
  return user;
}

/** « d•••@exemple.ma » : assez pour reconnaître sa propre adresse, sans livrer celle d'une autre personne. */
const maskEmail = (value: string) => value.replace(/^(.)[^@]*/, '$1•••');

async function warnFormerAddress(db: Db, former: { id: string; email: string; firstName: string }, newEmail: string) {
  await sendMail({
    to: former.email,
    ...(await renderMail(db, 'account_email_changed', { firstName: former.firstName, newEmail: maskEmail(newEmail), link: `${env.WEB_URL}/contact` })),
    tag: 'account_email_changed',
    userId: former.id,
    priority: 'critical',
  });
}

export async function updateUser(db: Db, id: string, sent: z.infer<typeof updateUserBody>, actorId: string, ip?: string) {
  const before = await customerOr404(db, id);
  const data = checkedPerson(sent, before);
  if (before.deletionRequestedAt) throw AppError.conflict('ERASED', 'Ce compte a été anonymisé : il ne se modifie plus.');
  if (data.email && data.email.toLowerCase() !== before.email.toLowerCase() && (await emailTaken(db, data.email, id))) throw AppError.conflict('EMAIL_TAKEN', 'Un compte existe déjà avec cette adresse.');
  const emailChanged = !!data.email && data.email.toLowerCase() !== before.email.toLowerCase();
  let invitationAnnulee = false;
  const after = await db.transaction(async (tx) => {
    await assertNotErased(tx, id);
    const [u] = await tx
      .update(users)
      .set({ ...data, ...(emailChanged ? { googleSub: null } : {}), ...((['email', 'firstName', 'lastName', 'phone'] as const).every((k) => data[k] === undefined || data[k] === before[k]) ? KEEP_VERSION : {}) })
      .where(eq(users.id, id))
      .returning();
    if (emailChanged) {
      invitationAnnulee = await suivreAdresse(tx, id, before.email, u!.email);
      // Avec l'adresse : ce que l'ancienne boîte a reçu ou approuvé ne sert plus (codes, appareils), sessions fermées. Codes échus plutôt
      // qu'utilisés : le délai entre deux envois continue de compter
      await tx.update(otpCodes).set({ expiresAt: new Date() }).where(and(eq(otpCodes.userId, id), isNull(otpCodes.consumedAt)));
      await forgetDevices(tx, id);
      await revokeAllSessions(tx, id);
    }
    if (u!.firstName !== before.firstName || u!.lastName !== before.lastName) await touchPending(tx, 'userId', id);
    return u!;
  });
  const pick = (u: typeof before) => ({ email: u.email, firstName: u.firstName, lastName: u.lastName, phone: u.phone, accountType: u.accountType });
  await auditChange(db, { actorId, action: 'user.updated_by_staff', targetType: 'user', targetId: id, before: pick(before), after: pick(after!), ip });
  if (emailChanged) {
    // L'ancienne adresse est prévenue : seul moyen pour le titulaire de découvrir une prise de contrôle. Le changement est déjà fait : un échec d'envoi ne l'annule pas
    await warnFormerAddress(db, before, after!.email).catch((err: unknown) => logger.error({ err, userId: id }, 'Ancienne adresse non prévenue du changement'));
    // Adresse mal saisie à la création : l'invitation qui attendait repart à la bonne. Impossible tout de suite : l'équipe est prévenue
    if (invitationAnnulee)
      await sendInvite(db, id, actorId, ip).catch(async (err: unknown) => {
        logger.warn({ err, userId: id }, 'Invitation non renvoyée à la nouvelle adresse');
        await signalerInvitation(db, after!.email);
      });
  }
  await notify(db, { userId: id, type: 'account.updated_by_staff', ...(await notifText(db, emailChanged ? 'compte_modifie_email' : 'compte_modifie', { email: after!.email })), link: '/espace/profil' });
  return after!;
}

export async function setUserStatus(db: Db, id: string, status: 'active' | 'disabled', reason: string | undefined, actorId: string, ip?: string) {
  const before = await customerOr404(db, id);
  if (before.deletionRequestedAt) throw AppError.conflict('ERASED', 'Ce compte a été anonymisé.');
  await db.transaction(async (tx) => {
    await assertNotErased(tx, id);
    await tx.update(users).set({ status, ...KEEP_VERSION }).where(eq(users.id, id));
    if (status === 'disabled') {
      await revokeAllSessions(tx, id);
      await cancelInvitationsFrom(tx, id);
    }
    await auditChange(tx, { actorId, action: status === 'disabled' ? 'user.disabled' : 'user.enabled', targetType: 'user', targetId: id, before: { status: before.status }, after: { status }, ip, extra: reason ? { reason } : undefined });
  });
}

/** Droit à l'effacement (loi 09-08) exercé par l'équipe : anonymisation identique au libre-service, irréversible. */
export async function eraseUser(db: Db, id: string, input: z.infer<typeof eraseBody>, actorId: string, ip?: string) {
  const u = await customerOr404(db, id);
  if (u.deletionRequestedAt) throw AppError.conflict('ERASED', 'Ce compte est déjà anonymisé.');
  if (u.email.toLowerCase() !== input.confirmEmail.toLowerCase()) throw AppError.badRequest('CONFIRMATION_MISMATCH', 'Recopiez exactement l’adresse e-mail du compte pour confirmer.');
  await anonymizeAccount(db, u, actorId, { reason: input.reason, ...(ip ? { requestIp: ip } : {}) });
  return { erased: true };
}

export async function userHistory(db: Db, id: string) {
  await customerOr404(db, id);
  const rows = await db
    .select({ id: auditLogs.id, action: auditLogs.action, meta: auditLogs.meta, createdAt: auditLogs.createdAt, actorName: sql<string | null>`(select u.first_name || ' ' || u.last_name from users u where u.id = ${auditLogs.actorId})` })
    .from(auditLogs)
    .where(and(eq(auditLogs.targetType, 'user'), eq(auditLogs.targetId, id)))
    .orderBy(desc(auditLogs.createdAt))
    .limit(200);
  return { items: rows };
}

// ======================================================================= Structures

function orgsWhere(q: OrgsQuery): SQL | undefined {
  const ids = parseIds(q.ids);
  return and(
    ids ? inArray(organizations.id, ids) : undefined,
    q.type ? eq(organizations.type, q.type) : undefined,
    q.verificationStatus ? eq(organizations.verificationStatus, q.verificationStatus) : undefined,
    q.q ? or(ilike(organizations.name, like(q.q)), ilike(organizations.city, like(q.q)), isUuid(q.q) ? eq(organizations.id, q.q) : undefined) : undefined,
  );
}

const orgColumns = {
  id: organizations.id,
  name: organizations.name,
  type: organizations.type,
  city: organizations.city,
  verificationStatus: organizations.verificationStatus,
  verifiedAt: organizations.verifiedAt,
  rejectionReason: organizations.rejectionReason,
  createdAt: organizations.createdAt,
  updatedAt: organizations.updatedAt,
  members: sql<number>`(select count(*)::int from memberships m where m.organization_id = "organizations"."id")`,
  ownerEmail: sql<string | null>`(select u.email from memberships m join users u on u.id = m.user_id where m.organization_id = "organizations"."id" and m.role = 'owner' limit 1)`,
};

export async function listOrgs(db: Db, q: OrgsQuery) {
  const where = orgsWhere(q);
  const [items, [total]] = await Promise.all([
    db.select(orgColumns).from(organizations).where(where).orderBy(asc(organizations.name)).limit(q.limit).offset(q.offset),
    db.select({ n: count() }).from(organizations).where(where),
  ]);
  return { items, total: total?.n ?? 0 };
}

async function orgOr404(db: DbOrTx, id: string) {
  const [o] = await db.select().from(organizations).where(eq(organizations.id, id));
  if (!o) throw AppError.notFound('Structure introuvable.');
  return o;
}

export async function getOrg(db: Db, id: string) {
  await orgOr404(db, id);
  const [o] = await db.select(orgColumns).from(organizations).where(eq(organizations.id, id));
  const members = await db
    .select({ userId: users.id, name: sql<string>`${users.firstName} || ' ' || ${users.lastName}`, email: users.email, role: memberships.role, status: users.status })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.organizationId, id))
    .orderBy(asc(users.lastName));
  return { ...o!, memberItems: members, invitations: await listInvitations(db, id, null) };
}

export async function createOrg(db: Db, input: z.infer<typeof createOrgBody>, actorId: string, ip?: string) {
  const owner = await customerOr404(db, input.ownerId);
  if (owner.status === 'disabled' || owner.deletionRequestedAt) throw AppError.badRequest('OWNER_DISABLED', 'Ce compte est désactivé.');
  return db.transaction(async (tx) => {
    await assertNotErased(tx, owner.id);
    // Premier cabinet d'un praticien en attente : la version lue par un collègue ne vaut plus (Z2)
    const doctors = await practicesOf(tx, await lockPractitioners(tx, eq(users.id, owner.id)));
    const [org] = await tx.insert(organizations).values({ type: input.type, name: input.name, city: input.city ?? null }).returning();
    await tx.insert(memberships).values({ userId: owner.id, organizationId: org!.id, role: 'owner' });
    await followPracticeCity(tx, doctors, true);
    await enqueueTuples(tx, {
      writes: [
        { user: PLATFORM, relation: 'platform', object: orgRef(org!.id) },
        { user: userRef(owner.id), relation: 'owner', object: orgRef(org!.id) },
      ],
    });
    await auditChange(tx, { actorId, action: 'organization.created_by_staff', targetType: 'organization', targetId: org!.id, after: org as unknown as Record<string, unknown>, ip, extra: { onBehalfOf: owner.id } });
    return org!;
  });
}

export async function updateOrg(db: Db, id: string, sent: z.infer<typeof updateOrgBody>, actorId: string, ip?: string) {
  await orgOr404(db, id);
  return db.transaction(async (tx) => {
    const people = sent.city !== undefined || sent.type !== undefined ? await lockPractitioners(tx, ownersOf(id)) : [];
    await lockPartnersOf(tx, id);
    const [before] = await tx.select().from(organizations).where(eq(organizations.id, id)).for('update');
    if (!before) throw AppError.notFound('Structure introuvable.');
    const data = checkedStructure(sent, before);
    // Enregistrée à l'identique : ni écriture, ni nouvelle version (Z3)
    if ((['name', 'city', 'type'] as const).every((k) => data[k] === undefined || data[k] === before[k])) return before;
    const doctors = await practicesOf(tx, people);
    const [after] = await tx.update(organizations).set(data).where(eq(organizations.id, id)).returning();
    await auditChange(tx, { actorId, action: 'organization.updated_by_staff', targetType: 'organization', targetId: id, before: before as unknown as Record<string, unknown>, after: after as unknown as Record<string, unknown>, ip });
    // Correction de l'équipe : rien n'est relancé, mais une décision en cours porte sur une version périmée (Y3)
    await followPracticeCity(tx, doctors, true);
    // Nom corrigé par l'équipe : vérifié. Les prochains clients lisent le nom actuel
    if (after!.name !== before.name) {
      await followRename(tx, id, actorId, before);
      await touchPending(tx, 'organizationId', id);
    }
    return after!;
  });
}

/**
 * Membre d'une structure : ajout (compte client existant), changement de rôle, transfert de propriété
 * (le précédent propriétaire devient administrateur). Les droits OpenFGA suivent par l'outbox.
 */
export async function setMember(db: Db, orgId: string, input: z.infer<typeof memberBody>, actorId: string, ip?: string) {
  await orgOr404(db, orgId);
  const u = await customerOr404(db, input.userId);
  if (u.status !== 'active' || u.deletionRequestedAt) throw AppError.badRequest('USER_NOT_ACTIVE', 'Ce compte n’est pas actif.');
  const now = await db.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.organizationId, orgId));
  // Nouveau membre : son accord est demandé, comme pour un responsable (A07-7). Direct : le premier propriétaire d'une structure
  if (!now.some((m) => m.userId === u.id) && now.some((m) => m.role === 'owner')) {
    if (input.role === 'owner') throw AppError.conflict('INVITE_FIRST', 'Cette personne n’est pas encore membre : invitez-la, puis transférez-lui la propriété.');
    await invite(db, actorId, orgId, u.email, input.role, { byStaff: true, ip });
    return { invited: true };
  }
  await db.transaction(async (tx) => {
    // Personnes relues sous verrou, avant les membres : un compte supprimé ou désactivé entre-temps ne reçoit aucun rôle
    const locked = await tx.select({ id: users.id, status: users.status }).from(users).where(inArray(users.id, [u.id, ...now.filter((m) => m.role === 'owner').map((m) => m.userId)])).orderBy(users.id).for(LOCK_PERSON);
    if (locked.find((x) => x.id === u.id)?.status !== 'active') throw AppError.badRequest('USER_NOT_ACTIVE', 'Ce compte n’est pas actif.');
    // Propriété transférée : la ville d'exercice de l'ancien et du nouveau propriétaire peut changer (Y3)
    const people = input.role === 'owner' ? await lockPractitioners(tx, inArray(users.id, [u.id, ...now.filter((m) => m.role === 'owner').map((m) => m.userId)])) : [];
    const members = await lockMembers(tx, orgId);
    const doctors = await practicesOf(tx, people);
    const current = members.find((m) => m.userId === u.id);
    // Partie entre-temps, ou structure qui vient d'avoir son premier propriétaire : une entrée passe de nouveau par son accord
    if (!current && members.some((m) => m.role === 'owner')) throw AppError.conflict('INVITE_FIRST', 'Cette personne n’est pas encore membre : invitez-la, puis transférez-lui la propriété.');
    if (current?.role === 'owner' && input.role !== 'owner') throw AppError.badRequest('OWNER_REQUIRED', 'Désignez d’abord un autre propriétaire (transfert de propriété).');
    if (input.role === 'owner') {
      const owners = members.filter((m) => m.role === 'owner' && m.userId !== u.id);
      for (const o of owners) {
        await tx.update(memberships).set({ role: 'admin' }).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, o.userId)));
        await cancelAdminInvitationsBy(tx, orgId, o.userId);
        await enqueueTuples(tx, { deletes: [{ user: userRef(o.userId), relation: 'owner', object: orgRef(orgId) }], writes: [{ user: userRef(o.userId), relation: 'admin', object: orgRef(orgId) }] });
      }
    }
    if (current) {
      if (current.role === input.role) return;
      // Plus responsable : ses invitations ouvertes tombent
      if (input.role === 'member') await cancelInvitationsBy(tx, orgId, u.id);
      await tx.update(memberships).set({ role: input.role }).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, u.id)));
      await enqueueTuples(tx, { deletes: [{ user: userRef(u.id), relation: current.role, object: orgRef(orgId) }], writes: [{ user: userRef(u.id), relation: input.role, object: orgRef(orgId) }] });
    } else {
      await tx.insert(memberships).values({ userId: u.id, organizationId: orgId, role: input.role });
      await enqueueTuples(tx, { writes: [{ user: userRef(u.id), relation: input.role, object: orgRef(orgId) }] });
      await notify(tx, { userId: u.id, type: 'organization.member_added', ...(await notifText(tx, 'structure_membre_ajoute')), link: '/mon-espace/structures' });
    }
    await followPracticeCity(tx, doctors, true);
    await auditChange(tx, { actorId, action: 'organization.member_set_by_staff', targetType: 'organization', targetId: orgId, before: { role: current?.role ?? null }, after: { role: input.role }, ip, extra: { memberId: u.id } });
  });
  return { invited: false };
}

export async function removeMember(db: Db, orgId: string, userId: string, actorId: string, ip?: string) {
  await orgOr404(db, orgId);
  const [m] = await db.select().from(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
  if (!m) throw AppError.notFound('Membre introuvable.');
  if (m.role === 'owner') throw AppError.badRequest('OWNER_REMOVAL', 'Le propriétaire ne peut pas être retiré : transférez d’abord la propriété.');
  const site = await db.transaction(async (tx) => {
    const left = await detachMember(tx, orgId, userId);
    await auditChange(tx, { actorId, action: 'organization.member_removed_by_staff', targetType: 'organization', targetId: orgId, before: { role: left.role }, after: { role: null }, ip, extra: { memberId: userId, listings: left.listings, kept: left.kept } });
    return left.site;
  });
  await revalidateListings(site);
}
