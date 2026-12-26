import { and, asc, count, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { auditLogs, memberships, organizationInvitations, organizations, users, type OrganizationInvitation } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { apresValidation } from '../../shared/envoi-contexte.js';
import { INVITATION_JOURS } from '../../shared/email/policy.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateToken, hashToken } from '../../shared/utils/crypto.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, orgRef, userRef } from '../authz/authz.service.js';
import { renderMail } from '../emails/emails.templates.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { getSetting } from '../settings/settings.service.js';
import { lockMembers } from './organizations.members.js';
import { LOCK_PERSON } from './organizations.practice.js';

/**
 * Invitations dans une structure (A07-7, décision du 23/12/2026) : à accepter, 7 jours, liées à l'adresse invitée. Aucune réponse ne dit
 * si l'adresse a un compte : même statut, même texte, même e-mail, mêmes écritures. Seule exception, une personne déjà membre, que
 * l'administrateur voit dans sa liste. Le jeton n'existe que dans l'e-mail ; la base n'en garde que l'empreinte.
 */
const DAY = 24 * 3600_000;
export const INVITATION_DAYS = INVITATION_JOURS;
/** Une invitation finie (acceptée, annulée, expirée) est effacée après ce délai : adresse d'une personne parfois sans compte. */
const KEEP_DAYS = 30;

type InviteRole = 'admin' | 'member';
/** Geste de l'équipe Wisal : sans contrôle de rôle dans la structure, journalisé avec son adresse IP comme ses autres gestes. */
type StaffAction = { byStaff?: boolean; ip?: string | undefined };
const open = and(isNull(organizationInvitations.acceptedAt), isNull(organizationInvitations.cancelledAt));
/** Destinataire dans le journal d'audit : compté, jamais lisible. */
const mark = (email: string) => hashToken(`invitation:${email}`).slice(0, 32);
const SENT = 'organization.invitation_sent';

/** Qui invite : le propriétaire ou un administrateur de la structure ; seul le propriétaire invite un administrateur. `null` : l'équipe Wisal. */
async function assertMayInvite(tx: DbOrTx, orgId: string, userId: string, role: InviteRole): Promise<void> {
  const [m] = await tx.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
  if (!m || m.role === 'member') throw AppError.forbidden();
  if (role === 'admin' && m.role !== 'owner') throw AppError.forbidden('Seul le propriétaire nomme des administrateurs.');
}

type Limits = { perDay: number; open: number; perAddress: number; perRecipient: number };

/**
 * Limites d'envoi, sous verrou de la structure. Dépassées pour la structure : refus clair. Pour le destinataire, toutes structures
 * confondues : rien n'est dit (`false`), un refus révélerait d'autres invitations.
 */
async function mayMail(tx: DbOrTx, orgId: string, email: string, limits: Limits): Promise<boolean> {
  const since = gt(auditLogs.createdAt, new Date(Date.now() - DAY));
  const [n] = await tx
    .select({ all: count(), same: sql<number>`count(*) filter (where ${auditLogs.meta}->>'to' = ${mark(email)})::int` })
    .from(auditLogs)
    .where(and(eq(auditLogs.targetType, 'organization'), eq(auditLogs.targetId, orgId), eq(auditLogs.action, SENT), since));
  if (n!.all >= limits.perDay || n!.same >= limits.perAddress) throw AppError.tooMany('Trop d’invitations envoyées aujourd’hui. Réessayez demain.');
  const [r] = await tx.select({ n: count() }).from(auditLogs).where(and(eq(auditLogs.action, SENT), since, sql`${auditLogs.meta}->>'to' = ${mark(email)}`));
  return r!.n < limits.perRecipient;
}

type Outgoing = { email: string; token: string; organization: string } | null;

/** Écrit (ou renouvelle) l'invitation et son envoi. Le jeton précédent ne vaut plus rien. */
async function issue(tx: DbOrTx, orgId: string, email: string, role: InviteRole, actorId: string, ip?: string): Promise<Outgoing> {
  await lockMembers(tx, orgId);
  // Deux structures qui écrivent au même destinataire comptent ses envois l'une après l'autre
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wisal.invitation:${mark(email)}`}, 0))`);
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  if (!org) throw AppError.notFound('Structure introuvable.');
  const [member] = await tx.select({ id: users.id }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.organizationId, orgId), sql`lower(${users.email}) = ${email}`));
  if (member) throw AppError.conflict('ALREADY_MEMBER', 'Cette personne fait déjà partie de la structure.');
  const limits = await getSetting(tx, 'organizations.invitationLimits');
  const mail = await mayMail(tx, orgId, email, limits);
  const [current] = await tx.select().from(organizationInvitations).where(and(eq(organizationInvitations.organizationId, orgId), eq(organizationInvitations.email, email), open)).for('update');
  if (!current) {
    const [n] = await tx.select({ n: count() }).from(organizationInvitations).where(and(eq(organizationInvitations.organizationId, orgId), open, gt(organizationInvitations.expiresAt, new Date())));
    if (n!.n >= limits.open) throw AppError.tooMany('Trop d’invitations en attente : annulez celles qui ne servent plus.');
  }
  const token = generateToken(32);
  const now = new Date();
  // Renvoi que le destinataire ne peut pas recevoir aujourd'hui : l'ancien lien reste le bon (U6). Rien ne le dit, comme pour un envoi neuf
  const fields = { role, ...(mail || !current ? { tokenHash: hashToken(token) } : {}), invitedById: actorId, expiresAt: new Date(now.getTime() + INVITATION_DAYS * DAY), lastSentAt: now };
  const [row] = current
    ? await tx.update(organizationInvitations).set({ ...fields, sendCount: sql`${organizationInvitations.sendCount} + 1` }).where(eq(organizationInvitations.id, current.id)).returning()
    : await tx.insert(organizationInvitations).values({ organizationId: orgId, email, ...fields, tokenHash: hashToken(token) }).returning();
  await audit(tx, { actorId, action: mail ? SENT : 'organization.invitation_withheld', targetType: 'organization', targetId: orgId, meta: { invitationId: row!.id, role, to: mark(email) }, ip });
  return mail ? { email, token, organization: org.name } : null;
}

async function deliver(db: Db, m: Outgoing): Promise<void> {
  if (!m) return;
  // Après la validation. Échec jamais dit à la personne (il révélerait qu'un e-mail devait partir) ; avec une clé d'envoi, le même geste renvoyé le refait
  await apresValidation(db, (d) => send(d, m), 'refaire').catch((err: unknown) => logger.error({ err }, 'E-mail d’invitation non envoyé : à renvoyer depuis la liste'));
}

async function send(db: Db, m: NonNullable<Outgoing>): Promise<void> {
  // Après « # » : le jeton n'arrive ni au serveur du site, ni dans ses journaux
  const link = `${env.WEB_URL}/invitation#${m.token}`;
  await sendMail({ to: m.email, ...(await renderMail(db, 'organization_invite', { organization: m.organization, days: INVITATION_DAYS, link })), tag: 'organization_invite', userId: null });
}

/** Invitation par un responsable de la structure, ou par l'équipe Wisal (`byStaff`). */
export async function invite(db: Db, actorId: string, orgId: string, rawEmail: string, role: InviteRole, opts: StaffAction = {}): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  if (!opts.byStaff) await assertMayInvite(db, orgId, actorId, role);
  await deliver(db, await db.transaction((tx) => issue(tx, orgId, email, role, actorId, opts.ip)));
}

async function ofOrg(db: DbOrTx, orgId: string, id: string): Promise<OrganizationInvitation> {
  const [i] = await db.select().from(organizationInvitations).where(and(eq(organizationInvitations.id, id), eq(organizationInvitations.organizationId, orgId), open));
  if (!i) throw AppError.notFound('Invitation introuvable.');
  return i;
}

/** Renvoi par un responsable, ou par l'équipe Wisal (`byStaff`) : mêmes limites, même réponse. L'invitation vaut alors au nom de qui la renvoie. */
export async function resendInvitation(db: Db, actorId: string, orgId: string, id: string, opts: StaffAction = {}): Promise<void> {
  if (!opts.byStaff) await assertMayInvite(db, orgId, actorId, 'member');
  const i = await ofOrg(db, orgId, id);
  await invite(db, actorId, orgId, i.email, i.role as InviteRole, opts);
}

export async function cancelInvitation(db: Db, actorId: string, orgId: string, id: string, opts: StaffAction = {}): Promise<void> {
  if (!opts.byStaff) await assertMayInvite(db, orgId, actorId, 'member');
  await db.transaction(async (tx) => {
    const i = await ofOrg(tx, orgId, id);
    const gone = await tx.update(organizationInvitations).set({ cancelledAt: new Date() }).where(and(eq(organizationInvitations.id, i.id), open)).returning({ id: organizationInvitations.id });
    if (!gone.length) throw AppError.notFound('Invitation introuvable.');
    await audit(tx, { actorId, action: 'organization.invitation_cancelled', targetType: 'organization', targetId: orgId, meta: { invitationId: i.id }, ip: opts.ip });
  });
}

/** Invitations ouvertes. Ni état du compte, ni indice : seulement l'adresse saisie, le rôle et la date. */
export async function listInvitations(db: Db, orgId: string, viewerId: string | null) {
  if (viewerId) await assertMayInvite(db, orgId, viewerId, 'member');
  const rows = await db.select().from(organizationInvitations).where(and(eq(organizationInvitations.organizationId, orgId), open)).orderBy(asc(organizationInvitations.email));
  return rows.map((i) => ({ id: i.id, email: i.email, role: i.role, sentAt: i.lastSentAt, expiresAt: i.expiresAt, expired: i.expiresAt <= new Date() }));
}

// ------------------------------------------------------------------ Côté invité

const invalid = () => AppError.badRequest('INVITATION_INVALID', 'Cette invitation n’est plus valable. Demandez à la personne qui vous a invité de vous la renvoyer.');

/** L'auteur pourrait encore envoyer cette invitation : compte actif, et rôle suffisant s'il n'est pas de l'équipe Wisal (U5, U7). */
async function stillBacked(db: DbOrTx, i: Pick<OrganizationInvitation, 'organizationId' | 'invitedById' | 'role'>): Promise<boolean> {
  if (!i.invitedById) return false;
  const [by] = await db
    .select({ kind: users.kind, status: users.status, role: memberships.role })
    .from(users)
    .leftJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.organizationId, i.organizationId)))
    .where(eq(users.id, i.invitedById));
  if (by?.status !== 'active') return false;
  return by.kind === 'staff' || by.role === 'owner' || (by.role === 'admin' && i.role === 'member');
}

/** Page du lien, sans connexion : nom de la structure et rôle. Jamais l'adresse invitée ni l'existence d'un compte. */
export async function viewInvitation(db: Db, token: string) {
  const [i] = await db
    .select({ i: organizationInvitations, organization: organizations.name })
    .from(organizationInvitations)
    .innerJoin(organizations, eq(organizations.id, organizationInvitations.organizationId))
    .where(and(eq(organizationInvitations.tokenHash, hashToken(token)), open, gt(organizationInvitations.expiresAt, new Date())));
  if (!i || !(await stillBacked(db, i.i))) throw invalid();
  return { organization: i.organization, role: i.i.role, expiresAt: i.i.expiresAt };
}

/** Acceptation : une seule fois, par le compte qui a confirmé l'adresse invitée. Un second clic de la même personne réussit sans effet. */
export async function acceptInvitation(db: Db, userId: string, token: string) {
  return db.transaction(async (tx) => {
    const [found] = await tx.select().from(organizationInvitations).where(eq(organizationInvitations.tokenHash, hashToken(token)));
    if (!found) throw invalid();
    // Personnes, puis membres, puis l'invitation : l'ordre d'une suppression de compte (anonymizeAccount), sinon les deux s'attendraient sans fin
    // Même verrou qu'une suppression ou une désactivation : elle attend, et voit l'adhésion ; un simple « key share » la laissait passer
    await tx.select({ id: users.id }).from(users).where(inArray(users.id, [userId, ...(found.invitedById ? [found.invitedById] : [])])).orderBy(users.id).for(LOCK_PERSON);
    await lockMembers(tx, found.organizationId);
    const [i] = await tx.select().from(organizationInvitations).where(and(eq(organizationInvitations.id, found.id), eq(organizationInvitations.tokenHash, found.tokenHash))).for('update');
    const [u] = await tx.select().from(users).where(eq(users.id, userId));
    if (!i || !u) throw invalid();
    if (u.email.toLowerCase() !== i.email || !u.emailVerifiedAt || u.kind !== 'customer') throw new AppError(403, 'INVITATION_OTHER_ADDRESS', 'Cette invitation est liée à une autre adresse : connectez-vous avec le compte de l’adresse qui a reçu l’e-mail.');
    const result = { organizationId: i.organizationId };
    // Lu une fois les verrous obtenus : l'adhésion du premier de deux clics simultanés est visible
    const [already] = await tx.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.organizationId, i.organizationId), eq(memberships.userId, userId)));
    if (i.acceptedAt && already) return result;
    if (i.acceptedAt || i.cancelledAt || i.expiresAt <= new Date() || !(await stillBacked(tx, i))) throw invalid();
    await tx.update(organizationInvitations).set({ acceptedAt: new Date() }).where(eq(organizationInvitations.id, i.id));
    if (already) return result;
    await tx.insert(memberships).values({ userId, organizationId: i.organizationId, role: i.role });
    await enqueueTuples(tx, { writes: [{ user: userRef(userId), relation: i.role, object: orgRef(i.organizationId) }] });
    if (i.invitedById) await notify(tx, { userId: i.invitedById, type: 'organization.invitation_accepted', ...(await notifText(tx, 'structure_invitation_acceptee', { nom: `${u.firstName} ${u.lastName}`.trim() })), link: '/espace/profil' });
    await audit(tx, { actorId: userId, action: 'organization.member_added', targetType: 'organization', targetId: i.organizationId, meta: { memberId: userId, role: i.role, invitationId: i.id } });
    return result;
  });
}

// ------------------------------------------------------------------ Nettoyage

/** Auteur parti ou qui n'est plus responsable, ou structure sans membre : ses invitations ouvertes ne valent plus rien. */
export async function cancelInvitationsBy(tx: DbOrTx, orgId: string, invitedById?: string): Promise<void> {
  await tx.update(organizationInvitations).set({ cancelledAt: new Date() }).where(and(eq(organizationInvitations.organizationId, orgId), open, invitedById ? eq(organizationInvitations.invitedById, invitedById) : undefined));
}

/** Compte désactivé : tout ce qu'il a envoyé et qui n'est pas encore accepté tombe, dans toutes les structures (U7). */
export async function cancelInvitationsFrom(tx: DbOrTx, invitedById: string): Promise<void> {
  await tx.update(organizationInvitations).set({ cancelledAt: new Date() }).where(and(open, eq(organizationInvitations.invitedById, invitedById)));
}

/** Ancien propriétaire devenu administrateur : il ne nomme plus d'administrateur (U5). */
export async function cancelAdminInvitationsBy(tx: DbOrTx, orgId: string, invitedById: string): Promise<void> {
  await tx.update(organizationInvitations).set({ cancelledAt: new Date() }).where(and(open, eq(organizationInvitations.organizationId, orgId), eq(organizationInvitations.invitedById, invitedById), eq(organizationInvitations.role, 'admin')));
}

/** Passage de la nuit : invitations finies depuis 30 jours. Le journal d'audit garde l'identifiant, jamais l'adresse. */
export async function purgeEndedInvitations(db: Db, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - KEEP_DAYS * DAY);
  const gone = await db
    .delete(organizationInvitations)
    .where(or(lt(organizationInvitations.acceptedAt, before), lt(organizationInvitations.cancelledAt, before), lt(organizationInvitations.expiresAt, before)))
    .returning({ id: organizationInvitations.id });
  return gone.length;
}
