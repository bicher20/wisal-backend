import { randomBytes } from 'node:crypto';
import { revalidateListings } from '../listings/listings.revalidate.js';
import { notHeld } from '../listings/listings.hold.js';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  academyCourses,
  academyRegistrations,
  academySessions,
  candidateProfiles,
  conversations,
  creditTransactions,
  documents,
  emailDeliveries,
  jobApplications,
  labOrderMessages,
  labOrders,
  labProfiles,
  leadConsents,
  newsletterSubscribers,
  savedSearches,
  favorites,
  leads,
  listings,
  memberships,
  messages,
  notifications,
  organizationInvitations,
  organizations,
  projectRequests,
  products,
  proProfiles,
  sessions,
  supplyOrders,
  trustedDevices,
  users,
} from '../../db/schema.js';
import { requestSiteRevalidation, RUBRIC_WRITE_TAGS } from '../../shared/revalidate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { accentOnly, checkedPerson, checkedStructure, sameName, sameNumber } from '../../shared/validation/noms.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { revokeAllSessions, revokeFamily } from '../auth/session.service.js';
import { forgetDevices } from '../auth/devices.service.js';
import { getBalance } from '../credits/credits.service.js';
import { publicLeadData } from '../leads/leads.service.js';
import { getEmailQueue } from '../../shared/jobs/queues.js';
import { borner } from '../../shared/jobs/producteur.js';
import { retirerAnnules } from '../emails/emails.reprise.js';
import { effacerAnciennesAdresses, effacerContenusCitant } from '../emails/emails.adresse.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { setRegistrationStatus } from '../academy/academy.service.js';
import { myUnlocks } from '../career/career.service.js';
import { followRename, lockPartnersOf } from '../consents/consents.service.js';
import { cancelInvitationsBy } from '../organizations/organizations.invitations.js';
import { noticeIdentity, reportIdentityChange, touchPending, verifiedIdentities } from '../organizations/organizations.identity.js';
import { assertNotImitating } from '../organizations/organizations.imitation.js';
import { assertNotErased, followPracticeCity, KEEP_VERSION, LOCK_PERSON, lockPractitioners, ownersOf, practiceCity, practiceCityOf, practicesOf, practitionerIdentity } from '../organizations/organizations.practice.js';
import { detachMember, lockMembers } from '../organizations/organizations.members.js';
import { closeAllAccess } from '../transfer/transfer.access.js';
import { getMyProject } from '../designbuild/designbuild.service.js';
import { exportCabinetProjects } from '../projets/projets.service.js';
import { myQuotes, orderView } from '../supply/supply.service.js';
import { eraseAccountData, eraseFiles } from './account.erasure.js';

export async function updateProfile(db: Db, userId: string, sent: { firstName?: string; lastName?: string; phone?: string }) {
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(users).where(eq(users.id, userId)).for(LOCK_PERSON);
    if (!before) throw AppError.unauthorized();
    const data = checkedPerson(sent, before);
    // Rien de changé : ni écriture, ni nouvelle version (Y2)
    if ((['firstName', 'lastName', 'phone'] as const).every((k) => data[k] === undefined || data[k] === before[k])) return before;
    // Casse, accents seuls ou espaces : même identité, la nouvelle écriture est gardée (X2)
    const renamed = (data.firstName !== undefined && !sameName(data.firstName, before.firstName)) || (data.lastName !== undefined && !sameName(data.lastName, before.lastName));
    const relaunched = renamed && before.professionalVerification === 'approved';
    const [u] = await tx.update(users).set({ ...data, ...(relaunched ? { professionalVerification: 'pending' as const } : {}) }).where(eq(users.id, userId)).returning();
    if (relaunched) await reportIdentityChange(tx, 'userId', userId, practitionerIdentity(before, await practiceCityOf(tx, userId)));
    else if (before.professionalVerification === 'approved' && (accentOnly(u!.firstName, before.firstName) || accentOnly(u!.lastName, before.lastName))) await noticeIdentity(tx, 'userId', userId);
    if (u!.firstName !== before.firstName || u!.lastName !== before.lastName) await touchPending(tx, 'userId', userId);
    await audit(tx, { actorId: userId, action: 'account.profile_updated', targetType: 'user', targetId: userId, meta: { fields: Object.keys(data), ...(relaunched ? { reverification: true } : {}) } });
    return u!;
  });
}

/** Changement de mot de passe : les autres sessions et appareils de confiance sont révoqués. */
export async function changePassword(db: Db, userId: string, sessionId: string, current: string, next: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u || !(await verifyPassword(u.passwordHash, current))) throw AppError.badRequest('INVALID_PASSWORD', 'Mot de passe actuel incorrect.');
  const passwordHash = await hashPassword(next);
  await db.transaction(async (tx) => {
    // Réinitialisé depuis la vérification : l'ancien mot de passe ne permet plus rien
    const [same] = await tx.update(users).set({ passwordHash, ...KEEP_VERSION }).where(and(eq(users.id, userId), eq(users.passwordHash, u.passwordHash))).returning({ id: users.id });
    if (!same) throw AppError.badRequest('INVALID_PASSWORD', 'Mot de passe actuel incorrect.');
    // Connexion gardée entière : la session a pu être renouvelée par un autre onglet depuis le début de cette requête
    const [current] = await tx.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.id, sessionId));
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), current ? ne(sessions.familyId, current.familyId) : undefined, isNull(sessions.revokedAt)));
    await forgetDevices(tx, userId);
    await audit(tx, { actorId: userId, action: 'account.password_changed', targetType: 'user', targetId: userId });
  });
}

export async function listSessions(db: Db, userId: string, currentId: string) {
  const rows = await db
    .select({ id: sessions.id, userAgent: sessions.userAgent, ip: sessions.ip, createdAt: sessions.createdAt, lastUsedAt: sessions.lastUsedAt })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), sql`${sessions.expiresAt} > now()`))
    .orderBy(desc(sessions.lastUsedAt));
  return rows.map((r) => ({ ...r, current: r.id === currentId }));
}

export async function revokeOwnSession(db: Db, userId: string, sessionId: string) {
  const [s] = await db.select({ familyId: sessions.familyId }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
  if (!s) throw AppError.notFound('Session introuvable.');
  // Renouvelée depuis l'affichage de la liste : c'est la connexion entière qui est fermée
  await revokeFamily(db, userId, s.familyId);
}

// ------------------------------------------------------------------ Organisations (plusieurs cabinets par compte, membres)

const ORG_TYPES_BY_ACCOUNT: Record<string, string[]> = {
  practitioner: ['cabinet'],
  agency: ['agency'],
  supplier: ['supplier'],
  lab: ['lab'],
  training_org: ['training_org'],
  advertiser: ['advertiser'],
};

async function membership(db: Db, userId: string, orgId: string) {
  const [m] = await db.select().from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.organizationId, orgId)));
  return m;
}

/** Propriétaire ou administrateur de la structure (base de données = source de vérité ; OpenFGA suit via l'outbox). */
export async function assertOrgAdmin(db: Db, userId: string, orgId: string) {
  const m = await membership(db, userId, orgId);
  if (!m || m.role === 'member') throw AppError.forbidden();
  return m;
}

export async function createOrganization(db: Db, userId: string, input: { type: string; name: string; city?: string | undefined }) {
  const [u] = await db.select({ accountType: users.accountType }).from(users).where(eq(users.id, userId));
  if (!u || !(ORG_TYPES_BY_ACCOUNT[u.accountType] ?? []).includes(input.type)) throw AppError.forbidden('Type de structure non autorisé pour votre compte.');
  await assertNotImitating(db, input.name);
  return db.transaction(async (tx) => {
    await assertNotErased(tx, userId);
    const doctors = input.type === 'cabinet' ? await practicesOf(tx, await lockPractitioners(tx, eq(users.id, userId))) : [];
    const [org] = await tx.insert(organizations).values({ type: input.type as 'cabinet', name: input.name, city: input.city ?? null }).returning();
    await tx.insert(memberships).values({ userId, organizationId: org!.id, role: 'owner' });
    await followPracticeCity(tx, doctors);
    await enqueueTuples(tx, {
      writes: [
        { user: PLATFORM, relation: 'platform', object: orgRef(org!.id) },
        { user: userRef(userId), relation: 'owner', object: orgRef(org!.id) },
      ],
    });
    await audit(tx, { actorId: userId, action: 'organization.created', targetType: 'organization', targetId: org!.id });
    return org!;
  });
}

export async function updateOrganization(db: Db, userId: string, orgId: string, sent: { name?: string; city?: string }) {
  await assertOrgAdmin(db, userId, orgId);
  const { org, relaunched } = await db.transaction(async (tx) => {
    const people = sent.city !== undefined ? await lockPractitioners(tx, ownersOf(orgId)) : [];
    await lockPartnersOf(tx, orgId);
    const [before] = await tx.select().from(organizations).where(eq(organizations.id, orgId)).for('update');
    if (!before) throw AppError.notFound('Structure introuvable.');
    const data = checkedStructure(sent, before);
    if (data.name !== undefined && data.name !== before.name) await assertNotImitating(tx, data.name, orgId);
    const rewritten = (data.name !== undefined && data.name !== before.name) || (data.city !== undefined && data.city !== before.city);
    if (!rewritten) return { org: before, relaunched: false };
    // Identité vérifiée puis modifiée : à vérifier de nouveau (H1). `verifiedAt` garde la date de la dernière décision
    // Casse, accents seuls ou espaces : même identité (X2). La ville compte là où l'on exerce et où partent les bons, si elle était connue (X3)
    const verified = before.verificationStatus === 'approved';
    const moved = data.city !== undefined && !sameName(data.city, before.city);
    const relaunched = verified && ((data.name !== undefined && !sameName(data.name, before.name)) || (moved && before.city !== null && ['cabinet', 'lab'].includes(before.type)));
    const doctors = await practicesOf(tx, people);
    const [org] = await tx.update(organizations).set({ ...data, ...(relaunched ? { verificationStatus: 'pending' as const } : {}) }).where(eq(organizations.id, orgId)).returning();
    await audit(tx, { actorId: userId, action: 'organization.updated', targetType: 'organization', targetId: orgId, meta: { ...data, ...(relaunched ? { reverification: true } : {}) } });
    await followPracticeCity(tx, doctors);
    if (relaunched) await reportIdentityChange(tx, 'organizationId', orgId, { name: before.name, type: before.type, city: before.city });
    else if (verified && (moved || accentOnly(org!.name, before.name))) await noticeIdentity(tx, 'organizationId', orgId);
    if (relaunched || org!.name !== before.name) await touchPending(tx, 'organizationId', orgId);
    // Nouvelle écriture du même nom vérifié (accents) : rien à décider, les prochains clients la lisent. Autre nom : à la décision de l'équipe
    if (verified && !relaunched && org!.name !== before.name) await followRename(tx, orgId, userId, before);
    return { org: org!, relaunched };
  });
  // Badge retiré tout de suite du site : annonces, annuaires et formations de la structure
  if (relaunched) {
    await revalidateListings(await db.select({ rubric: listings.rubric, slug: listings.slug }).from(listings).where(and(eq(listings.organizationId, orgId), eq(listings.status, 'published'))));
    await requestSiteRevalidation([...new Set([...RUBRIC_WRITE_TAGS.lab, ...RUBRIC_WRITE_TAGS.designbuild, ...RUBRIC_WRITE_TAGS.academy])]);
  }
  return org;
}

export async function listMembers(db: Db, userId: string, orgId: string) {
  if (!(await membership(db, userId, orgId))) throw AppError.forbidden();
  return db
    .select({ userId: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.organizationId, orgId));
}

export async function removeMember(db: Db, actorId: string, orgId: string, memberId: string) {
  const actor = await assertOrgAdmin(db, actorId, orgId);
  const target = await membership(db, memberId, orgId);
  if (!target) throw AppError.notFound('Membre introuvable.');
  if (target.role === 'owner') throw AppError.badRequest('OWNER_REMOVAL', 'Le propriétaire ne peut pas être retiré.');
  if (target.role === 'admin' && actor.role !== 'owner') throw AppError.forbidden();
  const site = await db.transaction(async (tx) => {
    const left = await detachMember(tx, orgId, memberId);
    // Rôle relu sous verrou : la personne a pu être nommée administratrice entre-temps
    if (left.role === 'admin' && actor.role !== 'owner') throw AppError.forbidden();
    await audit(tx, { actorId, action: 'organization.member_removed', targetType: 'organization', targetId: orgId, meta: { memberId, listings: left.listings, kept: left.kept, held: left.held } });
    return left.site;
  });
  await revalidateListings(site);
}

// ------------------------------------------------------------------ Vérification praticien (badge)

export async function requestProfessionalVerification(db: Db, userId: string, professionalNumber: string) {
  await db.transaction(async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for(LOCK_PERSON);
    if (u?.accountType !== 'practitioner') throw AppError.forbidden('Réservé aux praticiens.');
    // Déjà vérifié : un autre numéro relance la vérification (H1), le même ne change rien
    const verified = u.professionalVerification === 'approved';
    if (verified && sameNumber(u.professionalNumber, professionalNumber)) throw AppError.conflict('ALREADY_VERIFIED', 'Votre compte est déjà vérifié.');
    // Même numéro redemandé pendant l'attente : la version lue par l'équipe reste bonne (Y2)
    if (u.professionalVerification === 'pending' && u.professionalNumber === professionalNumber) return;
    await tx.update(users).set({ professionalVerification: 'pending', professionalNumber }).where(eq(users.id, userId));
    if (verified) await reportIdentityChange(tx, 'userId', userId, practitionerIdentity(u, await practiceCityOf(tx, userId)));
    await audit(tx, { actorId: userId, action: 'account.verification_requested', targetType: 'user', targetId: userId, ...(verified ? { meta: { reverification: true } } : {}) });
  });
}

/** File de vérification. `updatedAt` : version affichée, à renvoyer avec la décision (une connexion ne la change pas). `previous` : identité vérifiée avant le changement (H1). */
export async function listVerifications(db: Db, status: 'pending' | 'approved' | 'rejected') {
  const rows = await db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone, professionalNumber: users.professionalNumber, city: practiceCity, verifiedAt: users.professionalVerifiedAt, updatedAt: users.updatedAt, createdAt: users.createdAt })
    .from(users)
    .where(eq(users.professionalVerification, status))
    .orderBy(desc(users.updatedAt));
  const before = status === 'pending' ? await verifiedIdentities(db, 'userId', rows.map((r) => ({ id: r.id, decidedAt: r.verifiedAt }))) : new Map();
  return rows.map((r) => ({ ...r, previous: before.get(r.id) ?? null }));
}

export const decideVerification = (db: Db, userId: string, decision: 'approve' | 'reject', actorId: string, reason?: string, updatedAt?: Date) => db.transaction((tx) => decideVerificationTx(tx, userId, decision, actorId, reason, updatedAt));

async function decideVerificationTx(db: DbOrTx, userId: string, decision: 'approve' | 'reject', actorId: string, reason?: string, updatedAt?: Date) {
  const [u] = await db.select().from(users).where(eq(users.id, userId)).for(LOCK_PERSON);
  if (!u || u.professionalVerification !== 'pending') throw AppError.conflict('NOT_PENDING', 'Aucune demande de vérification en attente.');
  if (updatedAt && updatedAt.getTime() !== u.updatedAt.getTime()) throw AppError.conflict('VERIFICATION_CHANGED', 'Ce compte a changé depuis l’affichage : relisez sa fiche avant de décider.');
  const approved = decision === 'approve';
  await db.update(users).set({ professionalVerification: approved ? 'approved' : 'rejected', professionalVerifiedAt: approved ? new Date() : null }).where(eq(users.id, userId));
  await notify(db, { userId, type: approved ? 'account.verified' : 'account.verification_rejected', ...(approved ? await notifText(db, 'compte_verifie') : { ...(await notifText(db, 'compte_verification_refusee')), body: reason }) });
  await audit(db, { actorId, action: `account.verification_${approved ? 'approved' : 'rejected'}`, targetType: 'user', targetId: userId, meta: reason ? { reason } : undefined });
}

// ------------------------------------------------------------------ Protection des données : export et suppression

/** Inscriptions aux formations du compte (toutes, annulées comprises). */
const exportRegistrations = (db: Db, userId: string) =>
  db
    .select({
      id: academyRegistrations.id,
      course: academyCourses.title,
      startsAt: academySessions.startsAt,
      city: academySessions.city,
      status: academyRegistrations.status,
      message: academyRegistrations.message,
      partnerConsent: academyRegistrations.partnerConsent,
      contactNoticeAt: academyRegistrations.contactNoticeAt,
      contactNoticeVersion: academyRegistrations.contactNoticeVersion,
      paidOnline: academyRegistrations.paidOnline,
      cancelledAt: academyRegistrations.cancelledAt,
      createdAt: academyRegistrations.createdAt,
    })
    .from(academyRegistrations)
    .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
    .leftJoin(academySessions, eq(academySessions.id, academyRegistrations.sessionId))
    .where(eq(academyRegistrations.userId, userId))
    .orderBy(desc(academyRegistrations.createdAt));

/** Demandes du compte : mêmes données que dans son espace (ni commercial attribué, ni annonceur, ni prix de cession masqué). */
async function exportRequests(db: Db, userId: string) {
  const rows = await db
    .select({
      id: leads.id,
      reference: leads.reference,
      rubric: leads.rubric,
      type: leads.type,
      guestName: leads.guestName,
      guestEmail: leads.guestEmail,
      guestPhone: leads.guestPhone,
      subjectType: leads.subjectType,
      subjectId: leads.subjectId,
      city: leads.city,
      message: leads.message,
      data: leads.data,
      source: leads.source,
      partnerConsentAt: leads.partnerConsentAt,
      firstContactAt: leads.firstContactAt,
      closedAt: leads.closedAt,
      createdAt: leads.createdAt,
    })
    .from(leads)
    .where(eq(leads.requesterId, userId));
  const given = rows.length ? await db.select().from(leadConsents).where(inArray(leadConsents.leadId, rows.map((r) => r.id))).orderBy(asc(leadConsents.grantedAt)) : [];
  return rows.map((r) => ({ ...r, data: publicLeadData(r.data), consents: given.filter((c) => c.leadId === r.id).map(({ partnerName, origin, grantedAt, withdrawnAt, textVersion }) => ({ partnerName, origin, grantedAt, withdrawnAt, textVersion })) }));
}

/** Bons envoyés à un laboratoire, avec leurs échanges. Lecture seule : l'export ne marque aucun message comme lu. */
async function exportLabOrders(db: Db, userId: string) {
  const rows = await db.select({ o: labOrders, lab: organizations.name }).from(labOrders).innerJoin(organizations, eq(organizations.id, labOrders.labOrganizationId)).where(eq(labOrders.dentistId, userId)).orderBy(desc(labOrders.createdAt));
  const thread = rows.length
    ? await db.select({ orderId: labOrderMessages.orderId, fromLab: labOrderMessages.fromLab, body: labOrderMessages.body, createdAt: labOrderMessages.createdAt }).from(labOrderMessages).where(inArray(labOrderMessages.orderId, rows.map((r) => r.o.id))).orderBy(asc(labOrderMessages.createdAt))
    : [];
  return rows.map(({ o: { dentistId: _d, ...o }, lab }) => ({ ...o, lab, messages: thread.filter((m) => m.orderId === o.id).map(({ orderId: _o, ...m }) => m) }));
}

/** Projets d'aménagement et de travaux : mêmes données que dans son espace (devis reçus, frise, pièces). */
async function exportProjects(db: Db, userId: string) {
  const rows = await db.select({ id: projectRequests.id }).from(projectRequests).innerJoin(leads, eq(leads.id, projectRequests.leadId)).where(eq(leads.requesterId, userId)).orderBy(desc(projectRequests.createdAt));
  const out = [];
  for (const { id } of rows) out.push(await getMyProject(db, userId, id));
  return out;
}

/** Échanges avec l'équipe Wisal (messagerie). */
async function exportConversations(db: Db, userId: string) {
  const rows = await db.select({ id: conversations.id, subject: conversations.subject, status: conversations.status, createdAt: conversations.createdAt }).from(conversations).where(eq(conversations.userId, userId)).orderBy(desc(conversations.createdAt));
  const thread = rows.length
    ? await db.select({ conversationId: messages.conversationId, fromStaff: messages.fromStaff, body: messages.body, createdAt: messages.createdAt }).from(messages).where(inArray(messages.conversationId, rows.map((r) => r.id))).orderBy(asc(messages.createdAt))
    : [];
  return rows.map((c) => ({ ...c, messages: thread.filter((m) => m.conversationId === c.id).map(({ conversationId: _c, ...m }) => m) }));
}

async function exportOrders(db: Db, userId: string) {
  const out = [];
  for (const o of await db.select().from(supplyOrders).where(eq(supplyOrders.userId, userId)).orderBy(desc(supplyOrders.createdAt))) out.push(await orderView(db, o));
  return out;
}

/** Export de toutes les données personnelles du compte (loi 09-08). */
export async function exportData(db: Db, userId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw AppError.unauthorized();
  const { passwordHash: _p, totpSecretEnc: _t, totpLastCounter: _c, googleSub: _g, ...profile } = u;
  const orgs = await db.select({ org: organizations, role: memberships.role }).from(memberships).innerJoin(organizations, eq(organizations.id, memberships.organizationId)).where(eq(memberships.userId, userId));
  return {
    exportedAt: new Date().toISOString(),
    profile,
    organizations: orgs,
    listings: (await db.select().from(listings).where(and(eq(listings.ownerId, userId), notHeld))).map(({ moderatedById: _m, ...l }) => l),
    requests: await exportRequests(db, userId),
    credits: { balance: await getBalance(db, userId), transactions: await db.select().from(creditTransactions).where(eq(creditTransactions.userId, userId)) },
    favorites: await db.select().from(favorites).where(eq(favorites.userId, userId)),
    notifications: await db.select().from(notifications).where(eq(notifications.userId, userId)),
    sessions: await db.select({ createdAt: sessions.createdAt, ip: sessions.ip, userAgent: sessions.userAgent }).from(sessions).where(eq(sessions.userId, userId)),
    candidateProfile: (await db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, userId)))[0] ?? null,
    // Note privée du recruteur : jamais montrée au candidat (docs/rubriques/career.md, point 4)
    jobApplications: (await db.select().from(jobApplications).where(eq(jobApplications.candidateId, userId))).map(({ recruiterNote: _n, ...a }) => a),
    alerts: await db.select().from(savedSearches).where(eq(savedSearches.userId, userId)),
    academyRegistrations: await exportRegistrations(db, userId),
    // Qui a débloqué mon profil candidat : mêmes données que dans son espace
    profileUnlocks: await myUnlocks(db, userId),
    // Liste des documents déposés (le contenu se télécharge depuis chaque dossier)
    documents: await db.select({ id: documents.id, contextType: documents.contextType, contextId: documents.contextId, filename: documents.filename, mime: documents.mime, sizeBytes: documents.sizeBytes, createdAt: documents.createdAt }).from(documents).where(and(eq(documents.uploadedById, userId), sql`not exists (select 1 from listings held where held.id = ${documents.contextId} and held.held_at is not null)`)).orderBy(desc(documents.createdAt)),
    labOrders: await exportLabOrders(db, userId),
    projects: await exportProjects(db, userId),
    cabinetProjects: await exportCabinetProjects(db, userId),
    conversations: await exportConversations(db, userId),
    supplyOrders: await exportOrders(db, userId),
    supplyQuotes: await myQuotes(db, userId, null),
    // Invitations reçues : seulement si l'adresse est confirmée
    invitations: u.emailVerifiedAt
      ? await db
          .select({ organization: organizations.name, role: organizationInvitations.role, sentAt: organizationInvitations.lastSentAt, expiresAt: organizationInvitations.expiresAt, acceptedAt: organizationInvitations.acceptedAt, cancelledAt: organizationInvitations.cancelledAt })
          .from(organizationInvitations)
          .innerJoin(organizations, eq(organizations.id, organizationInvitations.organizationId))
          .where(eq(organizationInvitations.email, u.email.toLowerCase()))
      : [],
  };
}

/**
 * Suppression du compte en libre-service : données personnelles effacées (anonymisation),
 * annonces archivées, accès révoqués. Les demandes déjà traitées restent rattachées au compte anonymisé
 * (obligations comptables et de traçabilité), sans aucune donnée identifiante.
 */
export async function deleteAccount(db: Db, userId: string, password: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u || !(await verifyPassword(u.passwordHash, password))) throw AppError.badRequest('INVALID_PASSWORD', 'Mot de passe incorrect.');
  if (u.kind === 'staff') throw AppError.forbidden('Un compte de l’équipe Wisal est supprimé par un super admin.');
  await anonymizeAccount(db, u, userId);
}

/**
 * Inscriptions à venir d'un compte supprimé (A03-13), par le même chemin que si la personne les annulait : la place revient à la
 * liste d'attente, l'organisme voit l'annulation. Les candidatures sont effacées avec le compte (`eraseAccountData`).
 * Après la suppression validée : si elle échoue, rien n'a été annulé. Une annulation en erreur n'arrête pas les autres ; elle
 * est écrite au journal d'audit pour être reprise à la main (B5, E4).
 * E-learning confirmé et accessible : le service est rendu, l'inscription reste. Sans adresse d'accès, il ne l'est pas : elle est
 * annulée, et l'équipe voit le remboursement à examiner si elle était payée.
 */
async function cancelCommitments(db: Db, userId: string, actorId: string | null) {
  const registrations = await db
    .select({ id: academyRegistrations.id })
    .from(academyRegistrations)
    .innerJoin(academyCourses, eq(academyCourses.id, academyRegistrations.courseId))
    .leftJoin(academySessions, eq(academySessions.id, academyRegistrations.sessionId))
    .where(
      and(
        eq(academyRegistrations.userId, userId),
        inArray(academyRegistrations.status, ['confirmed', 'waitlisted', 'pending_payment']),
        or(gt(academySessions.startsAt, new Date()), and(isNull(academyRegistrations.sessionId), or(ne(academyRegistrations.status, 'confirmed'), isNull(academyCourses.elearningUrl)))),
      ),
    );
  for (const { id } of registrations) {
    try {
      await setRegistrationStatus(db, userId, id, 'cancelled');
    } catch (err) {
      logger.error({ err, userId, registrationId: id }, 'Compte supprimé : engagement non annulé');
      await audit(db, { actorId, action: 'account.commitment_failed', targetType: 'academy_registration', targetId: id, meta: { userId } });
    }
  }
}

/**
 * Anonymisation d'un compte (loi 09-08) : suppression en libre-service (`actorId` = le compte), automatisation
 * « Comptes inactifs » (`actorId` null) ou droit à l'effacement exercé par un super admin de l'équipe (ADMIN-CRUD-2,
 * `meta.byStaff`). Refusée (TRANSFER_OWNERSHIP) si le compte possède une structure qui a d'autres membres.
 */
export async function anonymizeAccount(db: Db, u: typeof users.$inferSelect, actorId: string | null, meta?: Record<string, unknown>) {
  const userId = u.id;
  const ownedBy = (d: DbOrTx) => d.select({ orgId: memberships.organizationId }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.role, 'owner'))).orderBy(memberships.organizationId);
  const transferFirst = () => AppError.conflict('TRANSFER_OWNERSHIP', 'Transférez d’abord la propriété de vos structures aux autres membres.');
  const before = (await ownedBy(db)).map((o) => o.orgId);
  if (before.length) {
    const [others] = await db.select({ n: sql<number>`count(*)::int` }).from(memberships).where(and(inArray(memberships.organizationId, before), ne(memberships.userId, userId)));
    if (others!.n > 0) throw transferFirst();
  }
  const removed = await db.transaction(async (tx) => {
    // Double envoi, ou équipe et titulaire en même temps : la seconde demande attend la première, puis ne refait rien
    const [now] = await tx.select({ deletedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, userId)).for(LOCK_PERSON);
    if (!now || now.deletedAt) return null;
    await tx
      .update(users)
      .set({
        email: `supprime-${u.id}@wisal.invalid`,
        googleSub: null,
        firstName: 'Compte',
        lastName: 'supprimé',
        phone: '',
        passwordHash: await hashPassword(randomBytes(32).toString('hex')),
        status: 'disabled',
        totpSecretEnc: null,
        totpEnabledAt: null,
        professionalNumber: null,
        deletionRequestedAt: new Date(),
      })
      .where(eq(users.id, userId));
    // Relu sous verrou : un membre arrivé pendant la demande compte, sinon la structure resterait sans propriétaire
    const owned = await ownedBy(tx);
    for (const { orgId } of owned) if ((await lockMembers(tx, orgId)).length > 1) throw transferFirst();
    await revokeAllSessions(tx, userId);
    await tx.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
    await tx.delete(favorites).where(eq(favorites.userId, userId));
    // Structures dont il était simple membre ou administrateur : même départ qu'un retrait, ses annonces de structure passent au
    // responsable et restent en ligne (décision du 23/12/2026)
    const left = await tx.select({ orgId: memberships.organizationId }).from(memberships).where(and(eq(memberships.userId, userId), ne(memberships.role, 'owner'))).orderBy(memberships.organizationId);
    for (const { orgId } of left) {
      const gone = await detachMember(tx, orgId, userId);
      await audit(tx, { actorId, action: 'organization.member_account_deleted', targetType: 'organization', targetId: orgId, meta: { memberId: userId, listings: gone.listings, kept: gone.kept, held: gone.held } });
    }
    // Après les verrous des structures : un membre qui supprime son compte au même instant efface son nom des avis reçus ici, structure
    // déjà verrouillée ; l'ordre inverse les ferait s'attendre sans fin
    await tx.delete(notifications).where(eq(notifications.userId, userId));
    // Structures dont il était le seul membre : plus personne pour répondre, leurs fiches quittent les annuaires (A04-4)
    const orgIds = owned.map((o) => o.orgId);
    // Structure avant ses fiches, ordre commun : l'équipe peut la renommer au même instant
    if (orgIds.length) await tx.select({ id: organizations.id }).from(organizations).where(inArray(organizations.id, orgIds)).orderBy(organizations.id).for('update');
    for (const orgId of orgIds) await cancelInvitationsBy(tx, orgId);
    // Invitations reçues à son adresse confirmée
    if (u.emailVerifiedAt) await tx.delete(organizationInvitations).where(eq(organizationInvitations.email, u.email.toLowerCase()));
    const labs = orgIds.length ? await tx.update(labProfiles).set({ published: false }).where(and(inArray(labProfiles.organizationId, orgIds), eq(labProfiles.published, true))).returning({ id: labProfiles.organizationId }) : [];
    const pros = orgIds.length ? await tx.update(proProfiles).set({ status: 'suspended', rejectionReason: 'Compte supprimé : fiche retirée de l’annuaire.' }).where(and(inArray(proProfiles.organizationId, orgIds), inArray(proProfiles.status, ['published', 'pending']))).returning({ id: proProfiles.id }) : [];
    const live = await tx.select({ rubric: listings.rubric, slug: listings.slug }).from(listings).where(and(eq(listings.ownerId, userId), eq(listings.status, 'published')));
    const archived = await tx.update(listings).set({ status: 'archived', addressPrivate: null }).where(eq(listings.ownerId, userId)).returning({ id: listings.id, rubric: listings.rubric, title: listings.title });
    // Cessions : plus aucun repreneur n'ouvre le dossier d'un compte supprimé
    for (const l of archived) await closeAllAccess(tx, l, actorId);
    // Profil candidat (CVthèque), alertes et inscription à la newsletter : effacés (loi 09-08, minimisation)
    await tx.delete(candidateProfiles).where(eq(candidateProfiles.userId, userId));
    await tx.delete(savedSearches).where(eq(savedSearches.userId, userId));
    await tx.delete(newsletterSubscribers).where(sql`lower(${newsletterSubscribers.email}) = ${u.email.toLowerCase()}`);
    // Pièces de ses dossiers, candidatures et coordonnées saisies : rien ne reste sans durée légale (A11-4, décision du 23/12/2026)
    const resales = await tx.select({ id: products.id }).from(products).where(and(eq(products.sellerId, userId), eq(products.status, 'published')));
    const files = await eraseAccountData(tx, userId, actorId, u.email);
    // Journal des e-mails (tech-07) : l'adresse est remplacée par celle du compte anonymisé (ligne gardée pour les
    // statistiques d'envoi) et le contenu conservé pour le renvoi est effacé.
    const erased = `supprime-${u.id}@wisal.invalid`;
    // Une suppression à la fois sur le journal : deux personnes qui se sont écrit effacent chacune son nom des e-mails de l'autre
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('wisal.effacement.emails', 0))`);
    const mail = u.email.toLowerCase();
    await tx
      .update(emailDeliveries)
      .set({ recipients: sql`(select array_agg(case when lower(r) = ${mail} then ${erased} else r end) from unnest(${emailDeliveries.recipients}) r)`, payload: null })
      .where(sql`exists (select 1 from unnest(${emailDeliveries.recipients}) r where lower(r) = ${mail})`);
    await effacerAnciennesAdresses(tx, userId, erased);
    // Adresse jamais confirmée : rien ne prouve que ces messages parlent de lui (S7)
    if (u.emailVerifiedAt) await effacerContenusCitant(tx, u);
    // Structures dont ce compte était le seul membre (admin-19) : retirées de la file « à valider » (plus personne pour
    // répondre à la vérification) ; elles restent rattachées aux demandes et commandes passées.
    const alone = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .innerJoin(memberships, and(eq(memberships.organizationId, organizations.id), eq(memberships.userId, userId)))
      .where(and(eq(organizations.verificationStatus, 'pending'), sql`not exists (select 1 from memberships m where m.organization_id = ${organizations.id} and m.user_id <> ${userId})`));
    if (alone.length)
      await tx
        .update(organizations)
        .set({ verificationStatus: 'rejected', rejectionReason: 'Compte supprimé : structure retirée de la file de validation.' })
        .where(inArray(organizations.id, alone.map((o) => o.id)));
    await audit(tx, { actorId, action: actorId === null ? 'account.anonymized_inactive' : 'account.deleted', targetType: 'user', targetId: userId, ...(actorId !== null && actorId !== userId ? { meta: { byStaff: true, ...(meta ?? {}) } } : {}) });
    return { live, files, tags: [...(labs.length ? RUBRIC_WRITE_TAGS.lab : []), ...(pros.length ? RUBRIC_WRITE_TAGS.designbuild : []), ...(resales.length ? RUBRIC_WRITE_TAGS.equip : [])] };
  });
  if (!removed) return;
  // Fichiers effacés seulement une fois la suppression validée (R9). Un échec ne l'annule pas : reprise la nuit
  if (removed.files) await eraseFiles(db, removed.files).catch((err: unknown) => logger.error({ err, userId }, 'Compte supprimé : fichiers à reprendre'));
  await cancelCommitments(db, userId, actorId);
  // Ses e-mails en attente quittent la file tout de suite, avec leur contenu ; sinon au passage de la reprise (15 minutes au plus)
  await borner(() => retirerAnnules(db, getEmailQueue())).catch((err: unknown) => logger.warn({ err, userId }, 'Compte supprimé : e-mails en attente à retirer par la reprise'));
  // Annonces retirées avec le compte : le site les retire tout de suite
  await revalidateListings(removed.live);
  if (removed.tags.length) await requestSiteRevalidation([...new Set(removed.tags)]);
}
