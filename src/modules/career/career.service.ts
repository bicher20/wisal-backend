import { listingDeletability } from '../listings/listings.delete.js';
import { textOf } from '../content/content.service.js';
import { tagFilterConditions, tagsOf, tagsOfOne } from '../tags/tags.service.js';
import { termLabel } from '../taxonomy/taxonomy.cache.js';
import type { z } from 'zod';
import { and, asc, count, desc, eq, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { env } from '../../config/env.js';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  campusEvents, candidateProfiles,
  cvUnlocks,
  jobApplicationEvents,
  jobApplications,
  listings,
  memberships,
  organizationRecruiters,
  organizations,
  users,
  type Listing,
} from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { escape } from '../../shared/email/templates.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { RECRUITER_TYPES } from '../account/publication.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, orgRef, userRef } from '../authz/authz.service.js';
import { renderMail } from '../emails/emails.templates.js';
import { listLabels, refreshContentCache } from '../content/content.service.js';
import { getBalance, spendCredits, spentOn } from '../credits/credits.service.js';
import { deleteDocument, getDocument, signedLink, storeDocument } from '../documents/documents.service.js';
import { getListingOr404, KEEP_UPDATED_AT } from '../listings/listings.service.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { lockMembers, stillActsFor } from '../organizations/organizations.members.js';
import { getSetting } from '../settings/settings.service.js';
import { APPLICATION_STATUSES, type campusEventPatch, PROFESSIONS, type ProfileInput } from './career.schema.js';

type AppStatus = keyof typeof APPLICATION_STATUSES;
type Profile = typeof candidateProfiles.$inferSelect;

const listingRef = (id: string) => `listing:${id}`;

export async function getUser(db: DbOrTx, id: string) {
  const [u] = await db.select().from(users).where(eq(users.id, id));
  if (!u) throw AppError.unauthorized();
  return u;
}

export async function assertRecruiter(db: DbOrTx, userId: string) {
  const u = await getUser(db, userId);
  if (u.kind !== 'staff' && !RECRUITER_TYPES.has(u.accountType)) {
    throw AppError.forbidden('Réservé aux structures qui recrutent (cabinets, laboratoires, fournisseurs, organismes de formation).');
  }
  return u;
}

// ------------------------------------------------------------------ Profil candidat

export async function getProfile(db: DbOrTx, userId: string): Promise<Profile | null> {
  const [p] = await db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, userId));
  return p ?? null;
}

export async function upsertProfile(db: Db, userId: string, input: ProfileInput): Promise<Profile> {
  const values = {
    ...input,
    availableFrom: input.availableFrom ?? null,
    summary: input.summary ?? null,
    school: input.school ?? null,
    graduationYear: input.graduationYear ?? null,
  };
  const [p] = await db
    .insert(candidateProfiles)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: candidateProfiles.userId, set: values })
    .returning();
  await audit(db, { actorId: userId, action: 'career.profile_saved', targetType: 'user', targetId: userId, meta: { visibility: input.visibility } });
  return p!;
}

/** CV du profil : remplace l'ancien fichier (les candidatures déjà envoyées gardent leur copie). */
export async function setProfileCv(db: Db, userId: string, file: { buffer: Buffer; originalname: string }) {
  const profile = await getProfile(db, userId);
  if (!profile) throw AppError.badRequest('PROFILE_REQUIRED', 'Complétez d’abord votre profil candidat.');
  const doc = await storeDocument(db, { contextType: 'career_cv', contextId: userId, buffer: file.buffer, originalName: file.originalname, uploadedById: userId }, { limit: 'cv' });
  await db.update(candidateProfiles).set({ cvDocumentId: doc.id }).where(eq(candidateProfiles.userId, userId));
  if (profile.cvDocumentId && !(await cvUsedByApplication(db, profile.cvDocumentId))) await deleteDocument(db, profile.cvDocumentId);
  return { id: doc.id, filename: doc.filename, sizeBytes: doc.sizeBytes };
}

async function cvUsedByApplication(db: DbOrTx, documentId: string) {
  const [r] = await db.select({ id: jobApplications.id }).from(jobApplications).where(eq(jobApplications.cvDocumentId, documentId)).limit(1);
  return Boolean(r);
}

export async function removeProfileCv(db: Db, userId: string) {
  const profile = await getProfile(db, userId);
  if (!profile?.cvDocumentId) return;
  await db.update(candidateProfiles).set({ cvDocumentId: null }).where(eq(candidateProfiles.userId, userId));
  if (!(await cvUsedByApplication(db, profile.cvDocumentId))) await deleteDocument(db, profile.cvDocumentId);
}

export async function cvMeta(db: Db, documentId: string | null) {
  if (!documentId) return null;
  const d = await getDocument(db, documentId).catch(() => null);
  return d ? { id: d.id, filename: d.filename, sizeBytes: d.sizeBytes, createdAt: d.createdAt } : null;
}

// ------------------------------------------------------------------ Candidatures

async function loadLiveJob(db: Db, listingId: string): Promise<Listing> {
  const l = await getListingOr404(db, listingId);
  if (l.rubric !== 'career' || l.status !== 'published' || !l.expiresAt || l.expiresAt < new Date()) throw AppError.notFound('Offre introuvable ou expirée.');
  return l;
}

export async function apply(db: Db, candidateId: string, listingId: string, input: { coverLetter?: string | undefined; file?: { buffer: Buffer; originalname: string } | undefined }) {
  const job = await loadLiveJob(db, listingId);
  if (job.ownerId === candidateId) throw AppError.badRequest('OWN_JOB', 'Vous ne pouvez pas postuler à votre propre offre.');
  const [existing] = await db.select({ id: jobApplications.id }).from(jobApplications).where(and(eq(jobApplications.listingId, listingId), eq(jobApplications.candidateId, candidateId)));
  if (existing) throw AppError.conflict('ALREADY_APPLIED', 'Vous avez déjà postulé à cette offre.');
  const profile = await getProfile(db, candidateId);
  let cvDocumentId: string;
  if (input.file) {
    const doc = await storeDocument(db, { contextType: 'career_application', contextId: listingId, buffer: input.file.buffer, originalName: input.file.originalname, uploadedById: candidateId }, { limit: 'cv' });
    cvDocumentId = doc.id;
  } else if (profile?.cvDocumentId) {
    cvDocumentId = profile.cvDocumentId;
  } else {
    throw AppError.badRequest('CV_REQUIRED', 'Joignez votre CV (ou ajoutez-le à votre profil) pour postuler.');
  }
  const app = await db.transaction(async (tx) => {
    const [a] = await tx
      .insert(jobApplications)
      .values({ listingId, candidateId, coverLetter: input.coverLetter ?? null, cvDocumentId })
      .onConflictDoNothing()
      .returning();
    if (!a) throw AppError.conflict('ALREADY_APPLIED', 'Vous avez déjà postulé à cette offre.');
    await tx.insert(jobApplicationEvents).values({ applicationId: a.id, actorId: candidateId, fromStatus: null, toStatus: 'submitted' });
    await tx.update(listings).set({ contactsCount: sql`${listings.contactsCount} + 1`, ...KEEP_UPDATED_AT }).where(eq(listings.id, listingId));
    await notify(tx, { userId: job.ownerId, type: 'career.application', title: (await notifText(tx, 'emploi_candidature')).title, body: job.title, link: `/espace/career/offres/${job.id}` });
    await audit(tx, { actorId: candidateId, action: 'career.applied', targetType: 'listing', targetId: listingId, meta: { applicationId: a.id } });
    return a;
  });
  const owner = await getUser(db, job.ownerId);
  const candidate = await getUser(db, candidateId);
  const link = `${env.WEB_URL}/espace/career/offres/${job.id}`;
  const vars = { firstName: owner.firstName, jobTitle: job.title, candidateName: `${candidate.firstName} ${candidate.lastName}`, link };
  // Recruteur suspendu : plus aucun nom de candidat par e-mail. La candidature est enregistrée, il la lira s'il est rétabli
  if (owner.status === 'active') await sendMail({
    to: owner.email,
    ...(await renderMail(db, 'career_application_new', vars)),
    tag: 'career_application_new',
    userId: owner.id,
  });
  return { id: app.id, status: app.status };
}

export async function myApplications(db: Db, candidateId: string) {
  return db
    .select({
      id: jobApplications.id,
      status: jobApplications.status,
      statusChangedAt: jobApplications.statusChangedAt,
      createdAt: jobApplications.createdAt,
      job: { id: listings.id, slug: listings.slug, title: listings.title, city: listings.city, transaction: listings.transaction, category: listings.category, status: listings.status },
      organization: organizations.name,
    })
    .from(jobApplications)
    .innerJoin(listings, eq(listings.id, jobApplications.listingId))
    .leftJoin(organizations, eq(organizations.id, listings.organizationId))
    .where(eq(jobApplications.candidateId, candidateId))
    .orderBy(desc(jobApplications.createdAt));
}

export async function myApplicationFor(db: Db, candidateId: string, listingId: string) {
  const [a] = await db
    .select({ id: jobApplications.id, status: jobApplications.status, createdAt: jobApplications.createdAt })
    .from(jobApplications)
    .where(and(eq(jobApplications.listingId, listingId), eq(jobApplications.candidateId, candidateId)));
  return a ?? null;
}

export async function applicationTimeline(db: Db, applicationId: string) {
  return db
    .select({ toStatus: jobApplicationEvents.toStatus, createdAt: jobApplicationEvents.createdAt })
    .from(jobApplicationEvents)
    .where(eq(jobApplicationEvents.applicationId, applicationId))
    .orderBy(asc(jobApplicationEvents.createdAt));
}

export async function withdraw(db: Db, candidateId: string, applicationId: string) {
  // Verrou : le retrait aboutit même si le recruteur ouvre ou déplace la candidature au même moment
  await db.transaction(async (tx) => {
    const [a] = await tx.select().from(jobApplications).where(eq(jobApplications.id, applicationId)).for('update');
    if (!a || a.candidateId !== candidateId) throw AppError.notFound('Candidature introuvable.');
    if (['hired', 'rejected', 'withdrawn'].includes(a.status)) throw AppError.conflict('INVALID_STATUS', 'Cette candidature ne peut plus être retirée.');
    await changeStatus(tx, a, 'withdrawn', candidateId);
  });
}

/** Change l'étape seulement si la candidature est encore à celle qui a été lue ; sinon rien n'est écrit et renvoie `false`. */
async function changeStatus(db: DbOrTx, a: typeof jobApplications.$inferSelect, to: AppStatus, actorId: string, note?: string): Promise<boolean> {
  const changed = await db
    .update(jobApplications)
    .set({ status: to, statusChangedAt: new Date(), ...(note !== undefined ? { recruiterNote: note } : {}) })
    .where(and(eq(jobApplications.id, a.id), eq(jobApplications.status, a.status)))
    .returning({ id: jobApplications.id });
  if (!changed.length) return false;
  // Simple mise à jour de la note : pas de nouvelle étape dans l'historique
  if (a.status !== to) await db.insert(jobApplicationEvents).values({ applicationId: a.id, actorId, fromStatus: a.status, toStatus: to });
  return true;
}

// ------------------------------------------------------------------ Côté recruteur

/** Droit de traiter les candidatures d'une offre : propriétaire, admin ou recruteur de la structure, équipe Wisal. */
export async function assertCanManageApplications(db: Db, listing: Listing, userId: string) {
  if (listing.rubric !== 'career') throw AppError.notFound('Offre introuvable.');
  if (!(await managesApplications(db, listing, userId))) throw AppError.forbidden();
}

/** Droit d'OpenFGA confirmé par la base : une personne partie ou un recruteur retiré ne lit plus aucun CV, même si la file est en retard. */
async function managesApplications(db: Db, listing: Pick<Listing, 'id' | 'ownerId' | 'organizationId'>, userId: string): Promise<boolean> {
  return listing.ownerId === userId || ((await check(userId, 'can_manage_applications', listingRef(listing.id))) && (await stillActsFor(db, listing.organizationId, userId, { recruiter: true })));
}

export async function jobApplicationsFor(db: Db, listing: Listing, userId: string, status?: AppStatus) {
  await assertCanManageApplications(db, listing, userId);
  const where: SQL[] = [eq(jobApplications.listingId, listing.id)];
  if (status) where.push(eq(jobApplications.status, status));
  const rows = await db
    .select({
      id: jobApplications.id,
      status: jobApplications.status,
      createdAt: jobApplications.createdAt,
      statusChangedAt: jobApplications.statusChangedAt,
      candidate: { id: users.id, firstName: users.firstName, lastName: users.lastName },
      headline: candidateProfiles.headline,
      experienceLevel: candidateProfiles.experienceLevel,
      city: candidateProfiles.city,
    })
    .from(jobApplications)
    .innerJoin(users, eq(users.id, jobApplications.candidateId))
    .leftJoin(candidateProfiles, eq(candidateProfiles.userId, jobApplications.candidateId))
    .where(and(...where))
    .orderBy(desc(jobApplications.createdAt));
  const counts = await db
    .select({ status: jobApplications.status, n: count() })
    .from(jobApplications)
    .where(eq(jobApplications.listingId, listing.id))
    .groupBy(jobApplications.status);
  // Candidature retirée : le recruteur garde la trace (nom, date), plus rien du profil
  const items = rows.map((r) => (r.status === 'withdrawn' ? { ...r, headline: null, experienceLevel: null, city: null } : r));
  return { items, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) };
}

async function loadApplicationForRecruiter(db: Db, applicationId: string, userId: string) {
  const [a] = await db.select().from(jobApplications).where(eq(jobApplications.id, applicationId));
  if (!a) throw AppError.notFound('Candidature introuvable.');
  const listing = await getListingOr404(db, a.listingId);
  await assertCanManageApplications(db, listing, userId);
  return { a, listing };
}

/** Détail d'une candidature pour le recruteur. La première ouverture la marque « vue ». */
export async function applicationForRecruiter(db: Db, applicationId: string, userId: string) {
  const { a: read, listing } = await loadApplicationForRecruiter(db, applicationId, userId);
  if (read.status === 'submitted') await changeStatus(db, read, 'viewed', userId);
  // Relue après l'écriture : le candidat a pu la retirer entre-temps
  const [a] = await db.select().from(jobApplications).where(eq(jobApplications.id, read.id));
  if (!a) throw AppError.notFound('Candidature introuvable.');
  const withdrawn = a.status === 'withdrawn';
  const candidate = await getUser(db, a.candidateId);
  const profile = withdrawn ? null : await getProfile(db, a.candidateId);
  return {
    id: a.id,
    status: a.status,
    createdAt: a.createdAt,
    coverLetter: withdrawn ? null : a.coverLetter,
    recruiterNote: a.recruiterNote,
    job: { id: listing.id, title: listing.title, slug: listing.slug },
    // Postuler vaut consentement : le recruteur voit les coordonnées et le profil complet du candidat. Retirer sa candidature y met fin.
    candidate: { id: candidate.id, firstName: candidate.firstName, lastName: candidate.lastName, email: withdrawn ? null : candidate.email, phone: withdrawn ? null : candidate.phone },
    profile: profile && profile.visibility !== 'hidden' ? fullProfile(profile) : null,
    cv: withdrawn ? null : await cvMeta(db, a.cvDocumentId),
    timeline: await applicationTimeline(db, a.id),
  };
}

export async function setApplicationStatus(db: Db, applicationId: string, userId: string, to: AppStatus, note?: string) {
  const { a, listing } = await loadApplicationForRecruiter(db, applicationId, userId);
  if (a.status === 'withdrawn') throw AppError.conflict('WITHDRAWN', 'Le candidat a retiré sa candidature.');
  if (a.status === to && note === undefined) return { id: a.id, status: a.status };
  // Libellé du statut modifiable dans l'admin (Libellés et listes > Statuts)
  await refreshContentCache(db);
  const statusLabel = listLabels('statut.candidature', APPLICATION_STATUSES)[to];
  await db.transaction(async (tx) => {
    if (!(await changeStatus(tx, a, to, userId, note))) {
      const [now] = await tx.select({ status: jobApplications.status }).from(jobApplications).where(eq(jobApplications.id, a.id));
      if (now?.status === 'withdrawn') throw AppError.conflict('WITHDRAWN', 'Le candidat a retiré sa candidature.');
      throw AppError.conflict('STATUS_CHANGED', 'Cette candidature vient de changer d’étape : rechargez la page.');
    }
    await audit(tx, { actorId: userId, action: 'career.application_status', targetType: 'job_application', targetId: a.id, meta: { from: a.status, to } });
    if (to !== a.status && to !== 'viewed') {
      await notify(tx, { userId: a.candidateId, type: 'career.application_status', title: (await notifText(tx, 'emploi_statut', { statut: statusLabel })).title, body: listing.title, link: '/espace/career/candidatures' });
    }
  });
  // Le candidat est prévenu des étapes importantes (pas de la simple lecture)
  if (to !== a.status && ['shortlisted', 'interview', 'offer', 'hired', 'rejected'].includes(to)) {
    const candidate = await getUser(db, a.candidateId);
    const link = `${env.WEB_URL}/espace/career/candidatures`;
    const vars = { firstName: candidate.firstName, jobTitle: listing.title, status: statusLabel, statusLower: statusLabel.toLowerCase(), link };
    await sendMail({
      to: candidate.email,
      ...(await renderMail(db, 'career_application_status', vars)),
      tag: 'career_application_status',
      userId: candidate.id,
    });
  }
  return { id: a.id, status: to };
}

export async function applicationCvLink(db: Db, applicationId: string, userId: string) {
  const { a } = await loadApplicationForRecruiter(db, applicationId, userId);
  if (a.status === 'withdrawn') throw AppError.conflict('WITHDRAWN', 'Le candidat a retiré sa candidature.');
  return signedLink(a.cvDocumentId, userId);
}

/**
 * Téléchargement d'un CV par son adresse signée : le droit est relu à ce moment-là, l'adresse seule ne suffit pas. Le candidat ; qui
 * traite une candidature non retirée qui porte ce CV ; un recruteur qui voit le profil complet, pour le CV qui s'y trouve aujourd'hui.
 */
export async function assertCanReadCv(db: Db, doc: { id: string; uploadedById: string | null }, userId: string): Promise<void> {
  if (doc.uploadedById === userId) return;
  const rows = await db
    .select({ id: listings.id, ownerId: listings.ownerId, organizationId: listings.organizationId })
    .from(jobApplications)
    .innerJoin(listings, eq(listings.id, jobApplications.listingId))
    .where(and(eq(jobApplications.cvDocumentId, doc.id), ne(jobApplications.status, 'withdrawn')));
  for (const l of rows) if (await managesApplications(db, l, userId)) return;
  const [p] = await db.select({ candidateId: candidateProfiles.userId, visibility: candidateProfiles.visibility }).from(candidateProfiles).where(eq(candidateProfiles.cvDocumentId, doc.id));
  if (p && ((await isUnlocked(db, userId, p.candidateId)) || (p.visibility !== 'hidden' && (await isApplicantOf(db, p.candidateId, userId))))) return;
  throw AppError.forbidden('Lien invalide ou expiré.');
}

// ------------------------------------------------------------------ CVthèque (crédits)

export function anonymousProfile(p: Profile) {
  return {
    id: p.userId,
    headline: p.headline,
    profession: p.profession,
    professionLabel: termLabel('career.profession', p.profession, PROFESSIONS),
    specialties: p.specialties,
    experienceLevel: p.experienceLevel,
    yearsExperience: p.yearsExperience,
    city: p.city,
    mobilityCities: p.mobilityCities,
    contractTypes: p.contractTypes,
    availableFrom: p.availableFrom,
    skills: p.skills,
    languages: p.languages,
    isStudent: p.isStudent,
    graduationYear: p.graduationYear,
    hasCv: Boolean(p.cvDocumentId),
    updatedAt: p.updatedAt,
  };
}

/** Profil de démonstration (compte d'exemple) : signalé comme tel, jamais vendu contre un crédit. */
async function isExampleCandidate(db: DbOrTx, candidateId: string) {
  const [u] = await db.select({ e: users.isExample }).from(users).where(eq(users.id, candidateId));
  return u?.e ?? false;
}

function fullProfile(p: Profile) {
  return { ...anonymousProfile(p), summary: p.summary, experiences: p.experiences, education: p.education, school: p.school };
}

/** Candidat ayant postulé à une offre que ce recruteur peut gérer (accès gratuit à son profil). */
async function isApplicantOf(db: Db, candidateId: string, recruiterId: string): Promise<boolean> {
  const rows = await db
    .select({ id: listings.id, ownerId: listings.ownerId, organizationId: listings.organizationId })
    .from(jobApplications)
    .innerJoin(listings, eq(listings.id, jobApplications.listingId))
    .where(and(eq(jobApplications.candidateId, candidateId), ne(jobApplications.status, 'withdrawn')));
  for (const r of rows) if (await managesApplications(db, r, recruiterId)) return true;
  return false;
}

/** Compte présent dans la CVthèque : actif, sans suppression demandée. Même règle pour la liste, la fiche ouverte par son adresse et le déblocage. */
const activeCandidate = () => and(eq(users.status, 'active'), isNull(users.deletionRequestedAt))!;
async function inCvLibrary(db: DbOrTx, candidateId: string) {
  const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, candidateId), activeCandidate()));
  return Boolean(u);
}

async function isUnlocked(db: DbOrTx, recruiterId: string, candidateId: string) {
  const [u] = await db.select({ id: cvUnlocks.id }).from(cvUnlocks).where(and(eq(cvUnlocks.recruiterId, recruiterId), eq(cvUnlocks.candidateId, candidateId)));
  return Boolean(u);
}

export async function searchCandidates(
  db: Db,
  recruiterId: string,
  f: { profession?: string | undefined; city?: string | undefined; experienceLevel?: string | undefined; contractType?: string | undefined; specialty?: string | undefined; student?: 'true' | 'false' | undefined; q?: string | undefined; tag?: string[] | undefined; page: number; perPage: number },
) {
  await assertRecruiter(db, recruiterId);
  const where: SQL[] = [eq(candidateProfiles.visibility, 'searchable'), activeCandidate(), ne(candidateProfiles.userId, recruiterId)];
  if (f.profession) where.push(eq(candidateProfiles.profession, f.profession));
  if (f.city) where.push(or(sql`lower(${candidateProfiles.city}) = ${f.city.toLowerCase()}`, sql`${candidateProfiles.mobilityCities} @> ${JSON.stringify([f.city])}::jsonb`)!);
  if (f.experienceLevel) where.push(eq(candidateProfiles.experienceLevel, f.experienceLevel));
  if (f.contractType) where.push(sql`${candidateProfiles.contractTypes} @> ${JSON.stringify([f.contractType])}::jsonb`);
  if (f.specialty) where.push(sql`${candidateProfiles.specialties} @> ${JSON.stringify([f.specialty])}::jsonb`);
  if (f.student) where.push(eq(candidateProfiles.isStudent, f.student === 'true'));
  if (f.tag?.length) where.push(...(await tagFilterConditions(db, 'candidate', f.tag, sql`${candidateProfiles.userId}`)));
  if (f.q) {
    const like = `%${likeEscape(f.q)}%`;
    where.push(or(sql`${candidateProfiles.headline} ilike ${like}`, sql`${candidateProfiles.skills}::text ilike ${like}`)!);
  }
  const rows = await db
    .select({ p: candidateProfiles, isExample: users.isExample })
    .from(candidateProfiles)
    .innerJoin(users, eq(users.id, candidateProfiles.userId))
    .where(and(...where))
    .orderBy(desc(candidateProfiles.updatedAt))
    .limit(f.perPage)
    .offset((f.page - 1) * f.perPage);
  const [{ total }] = (await db
    .select({ total: count() })
    .from(candidateProfiles)
    .innerJoin(users, eq(users.id, candidateProfiles.userId))
    .where(and(...where))) as [{ total: number }];
  const ids = rows.map((r) => r.p.userId);
  const unlocked = ids.length
    ? new Set((await db.select({ c: cvUnlocks.candidateId }).from(cvUnlocks).where(and(eq(cvUnlocks.recruiterId, recruiterId), inArray(cvUnlocks.candidateId, ids)))).map((r) => r.c))
    : new Set<string>();
  const cost = (await getSetting(db, 'credits.costs')).cvUnlock;
  const tagMap = await tagsOf(db, 'candidate', ids);
  return {
    items: rows.map((r) => ({ ...anonymousProfile(r.p), isExample: r.isExample, tags: tagMap.get(r.p.userId) ?? [], unlocked: unlocked.has(r.p.userId) })),
    total,
    page: f.page,
    perPage: f.perPage,
    pages: Math.ceil(total / f.perPage),
    unlockCost: cost,
    balance: await getBalance(db, recruiterId),
  };
}

/** Profil vu par un recruteur : complet s'il est débloqué ou si le candidat a postulé chez lui, anonyme sinon. */
export async function candidateForRecruiter(db: Db, recruiterId: string, candidateId: string) {
  await assertRecruiter(db, recruiterId);
  const p = await getProfile(db, candidateId);
  if (!p) throw AppError.notFound('Profil introuvable.');
  // Un déblocage est conservé même si le candidat se masque ensuite (décision du 23/12/2026) ; supprimer son compte y met fin
  const unlocked = await isUnlocked(db, recruiterId, candidateId);
  if (p.visibility === 'hidden' && !unlocked) throw AppError.notFound('Profil introuvable.');
  const applicant = !unlocked && (await isApplicantOf(db, candidateId, recruiterId));
  if (!unlocked && !applicant) {
    if (p.visibility !== 'searchable' || !(await inCvLibrary(db, candidateId))) throw AppError.notFound('Profil introuvable.');
    return { access: 'anonymous' as const, profile: { ...anonymousProfile(p), isExample: await isExampleCandidate(db, candidateId), tags: await tagsOfOne(db, 'candidate', p.userId) }, unlockCost: (await getSetting(db, 'credits.costs')).cvUnlock };
  }
  const u = await getUser(db, candidateId);
  return {
    access: unlocked ? ('unlocked' as const) : ('applicant' as const),
    profile: { ...fullProfile(p), tags: await tagsOfOne(db, 'candidate', p.userId) },
    contact: { firstName: u.firstName, lastName: u.lastName, email: u.email, phone: u.phone },
    cv: await cvMeta(db, p.cvDocumentId),
  };
}

/**
 * Débloque un profil de la CVthèque. Débit, déblocage, journal et avis au candidat : tout ou rien, dans une transaction. Les deux comptes sont
 * verrouillés : deux clics simultanés font un seul débit et une seule trace, et un candidat qui se retire au même instant n'est jamais vendu.
 * Déjà débloqué : rien n'est débité. Le déblocage est conservé (accès permanent).
 */
export async function unlockCandidate(db: Db, recruiterId: string, candidateId: string, ip?: string) {
  const recruiter = await assertRecruiter(db, recruiterId);
  if (recruiterId === candidateId) throw AppError.badRequest('SELF_UNLOCK', 'Vous ne pouvez pas débloquer votre propre profil.');
  const charged = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(inArray(users.id, [recruiterId, candidateId])).orderBy(users.id).for('update');
    const [p] = await tx.select().from(candidateProfiles).where(eq(candidateProfiles.userId, candidateId)).for('share');
    if (!p || p.visibility !== 'searchable' || !(await inCvLibrary(tx, candidateId))) throw AppError.notFound('Profil introuvable.');
    if (await isUnlocked(tx, recruiterId, candidateId)) return 0;
    if (await isExampleCandidate(tx, candidateId)) throw AppError.badRequest('EXAMPLE_PROFILE', 'Ce profil est un exemple : il ne se débloque pas, et aucun crédit n’est pris.');
    const referenceId = `cv_unlock:${candidateId}`;
    // Payé avant cette version, puis arrêt avant l'ouverture : le débit déjà fait compte, même si le solde est vide depuis
    const paid = await spentOn(tx, recruiterId, referenceId);
    const cost = paid ?? (await getSetting(tx, 'credits.costs')).cvUnlock;
    if (paid === null && cost > 0) await spendCredits(tx, { userId: recruiterId, amount: cost, referenceId, note: textOf('api.credits.note_cv', { profil: p.headline }) });
    const [membership] = await tx
      .select({ organizationId: memberships.organizationId })
      .from(memberships)
      .where(eq(memberships.userId, recruiterId))
      .limit(1);
    await tx.insert(cvUnlocks).values({ recruiterId, candidateId, organizationId: membership?.organizationId ?? null, creditsSpent: cost });
    await audit(tx, { actorId: recruiterId, action: 'career.cv_unlocked', targetType: 'user', targetId: candidateId, ip, meta: { charged: cost, recruiterType: recruiter.accountType } });
    await notify(tx, { userId: candidateId, type: 'career.cv_unlocked', ...(await notifText(tx, 'emploi_profil_consulte')), link: '/espace/career/profil' });
    return paid === null ? cost : 0;
  });
  return { charged, balance: await getBalance(db, recruiterId), ...(await candidateForRecruiter(db, recruiterId, candidateId)) };
}

export async function candidateCvLinkForRecruiter(db: Db, recruiterId: string, candidateId: string) {
  const view = await candidateForRecruiter(db, recruiterId, candidateId);
  if (view.access === 'anonymous') throw new AppError(402, 'UNLOCK_REQUIRED', 'Débloquez ce profil pour télécharger le CV.');
  if (!view.cv) throw AppError.notFound('Ce candidat n’a pas encore déposé de CV.');
  return signedLink(view.cv.id, recruiterId);
}

/** Transparence : qui a débloqué mon profil. */
export async function myUnlocks(db: Db, candidateId: string) {
  return db
    .select({ createdAt: cvUnlocks.createdAt, organization: organizations.name, recruiterFirstName: users.firstName })
    .from(cvUnlocks)
    .innerJoin(users, eq(users.id, cvUnlocks.recruiterId))
    .leftJoin(organizations, eq(organizations.id, cvUnlocks.organizationId))
    .where(eq(cvUnlocks.candidateId, candidateId))
    .orderBy(desc(cvUnlocks.createdAt));
}

/** Liste des offres que le recruteur peut gérer (les siennes, ou celles de sa structure s'il y est recruteur). */
export async function manageableJobs(db: Db, userId: string) {
  const orgIds = (await db.select({ o: organizationRecruiters.organizationId }).from(organizationRecruiters).where(eq(organizationRecruiters.userId, userId))).map((r) => r.o);
  const adminOrgs = (await db.select({ o: memberships.organizationId }).from(memberships).where(and(eq(memberships.userId, userId), inArray(memberships.role, ['owner', 'admin'])))).map((r) => r.o);
  const all = [...new Set([...orgIds, ...adminOrgs])];
  const rows = await db
    .select()
    .from(listings)
    .where(and(eq(listings.rubric, 'career'), or(eq(listings.ownerId, userId), all.length ? inArray(listings.organizationId, all) : sql`false`)))
    .orderBy(desc(listings.updatedAt));
  const counts = rows.length
    ? await db
        .select({ listingId: jobApplications.listingId, total: count(), fresh: sql<number>`count(*) filter (where ${jobApplications.status} = 'submitted')::int` })
        .from(jobApplications)
        .where(inArray(jobApplications.listingId, rows.map((r) => r.id)))
        .groupBy(jobApplications.listingId)
    : [];
  const byId = new Map(counts.map((c) => [c.listingId, c]));
  const deletion = await listingDeletability(db, rows.map((r) => r.id));
  return rows.map((l) => ({
    id: l.id,
    slug: l.slug,
    title: l.title,
    city: l.city,
    transaction: l.transaction,
    category: l.category,
    status: l.status,
    rejectionReason: l.rejectionReason,
    publishedAt: l.publishedAt,
    expiresAt: l.expiresAt,
    viewsCount: l.viewsCount,
    canEdit: l.ownerId === userId || adminOrgs.includes(l.organizationId ?? ''),
    /** Suppression définitive : propriétaire de l'offre seulement, et sans candidature ni paiement liés. */
    canDelete: l.ownerId === userId,
    ...deletion.get(l.id)!,
    applications: byId.get(l.id)?.total ?? 0,
    newApplications: byId.get(l.id)?.fresh ?? 0,
  }));
}

// ------------------------------------------------------------------ Recruteurs d'une structure

async function assertOrgAdmin(db: Db, actorId: string, orgId: string) {
  const [m] = await db.select().from(memberships).where(and(eq(memberships.userId, actorId), eq(memberships.organizationId, orgId)));
  if (!m || !['owner', 'admin'].includes(m.role)) throw AppError.forbidden('Réservé aux administrateurs de la structure.');
}

export async function listRecruiters(db: Db, actorId: string, orgId: string) {
  await assertOrgAdmin(db, actorId, orgId);
  return db
    .select({ userId: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, createdAt: organizationRecruiters.createdAt })
    .from(organizationRecruiters)
    .innerJoin(users, eq(users.id, organizationRecruiters.userId))
    .where(eq(organizationRecruiters.organizationId, orgId));
}

/** Donne le droit de traiter les candidatures à un membre existant de la structure. */
export async function grantRecruiter(db: Db, actorId: string, orgId: string, userId: string) {
  await assertOrgAdmin(db, actorId, orgId);
  await db.transaction(async (tx) => {
    // Lus sous verrou : la personne nommée ne peut pas être retirée au même instant et garder l'accès aux CV (B5, E3)
    if (!(await lockMembers(tx, orgId)).some((m) => m.userId === userId)) throw AppError.badRequest('NOT_MEMBER', 'Ajoutez d’abord cette personne comme membre de la structure.');
    const inserted = await tx.insert(organizationRecruiters).values({ organizationId: orgId, userId, grantedById: actorId }).onConflictDoNothing().returning();
    if (inserted.length) {
      await enqueueTuples(tx, { writes: [{ user: userRef(userId), relation: 'recruiter', object: orgRef(orgId) }] });
      await audit(tx, { actorId, action: 'career.recruiter_granted', targetType: 'organization', targetId: orgId, meta: { userId } });
    }
  });
}

export async function revokeRecruiter(db: Db, actorId: string, orgId: string, userId: string) {
  await assertOrgAdmin(db, actorId, orgId);
  await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(organizationRecruiters)
      .where(and(eq(organizationRecruiters.organizationId, orgId), eq(organizationRecruiters.userId, userId)))
      .returning();
    if (deleted.length) {
      await enqueueTuples(tx, { deletes: [{ user: userRef(userId), relation: 'recruiter', object: orgRef(orgId) }] });
      await audit(tx, { actorId, action: 'career.recruiter_revoked', targetType: 'organization', targetId: orgId, meta: { userId } });
    }
  });
}

// ------------------------------------------------------------------ Tâche quotidienne

type PendingReminders = { ownerId: string; firstName: string; jobs: Map<string, { title: string; n: number }>; appIds: string[] };

/** Relance les recruteurs dont des candidatures attendent une réponse depuis N jours (une relance par candidature). Un envoi en échec est journalisé et repris au passage suivant, sans priver les autres recruteurs. Renvoie le nombre d'e-mails envoyés. */
export async function runApplicationReminders(db: Db): Promise<number> {
  const days = await getSetting(db, 'career.applicationReminderDays');
  const before = new Date(Date.now() - days * 24 * 3600_000);
  const rows = await db
    .select({ appId: jobApplications.id, listingId: listings.id, title: listings.title, ownerId: users.id, ownerEmail: users.email, ownerFirstName: users.firstName })
    .from(jobApplications)
    .innerJoin(listings, eq(listings.id, jobApplications.listingId))
    .innerJoin(users, eq(users.id, listings.ownerId))
    .where(and(eq(jobApplications.status, 'submitted'), lt(jobApplications.createdAt, before), isNull(jobApplications.reminderSentAt), eq(listings.status, 'published')))
    .limit(2000);
  const byOwner = new Map<string, PendingReminders>();
  for (const r of rows) {
    const o: PendingReminders = byOwner.get(r.ownerEmail) ?? { ownerId: r.ownerId, firstName: r.ownerFirstName, jobs: new Map(), appIds: [] };
    const j = o.jobs.get(r.listingId) ?? { title: r.title, n: 0 };
    j.n++;
    o.jobs.set(r.listingId, j);
    o.appIds.push(r.appId);
    byOwner.set(r.ownerEmail, o);
  }
  let sent = 0;
  for (const [email, o] of byOwner) {
    try {
      // Candidatures tenues jusqu'à la marque : une tâche lancée deux fois attend, puis n'a plus rien à envoyer. Envoi en échec : rien n'est marqué
      const told = await db.transaction(async (tx) => {
        const open = await tx.select({ id: jobApplications.id }).from(jobApplications).where(and(inArray(jobApplications.id, o.appIds), isNull(jobApplications.reminderSentAt))).orderBy(jobApplications.id).for('update');
        if (open.length !== o.appIds.length) return false;
        await remindOwner(db, email, o);
        await tx.update(jobApplications).set({ reminderSentAt: new Date() }).where(inArray(jobApplications.id, o.appIds));
        return true;
      });
      if (told) sent++;
    } catch (err) {
      logger.error({ err, listingIds: [...o.jobs.keys()] }, 'Relance de candidatures non envoyée');
    }
  }
  return sent;
}

async function remindOwner(db: Db, email: string, o: PendingReminders) {
  const total = o.appIds.length;
  const link = `${env.WEB_URL}/espace/career/offres`;
  const list = [...o.jobs.values()].map((j) => `<li>${escape(j.title)} : ${j.n}</li>`).join('');
  await sendMail({
    to: email,
    ...(await renderMail(db, 'career_application_reminder', { firstName: o.firstName, total, plural: total > 1 ? '1' : '', jobsHtml: list, link })),
    tag: 'career_application_reminder',
    userId: o.ownerId,
  });
}

// ------------------------------------------------------------------ Campus

/** Modification d'un événement : les dates sont contrôlées avant l'écriture, avec celles déjà enregistrées (A03-17). */
export async function updateCampusEvent(db: Db, id: string, patch: z.infer<typeof campusEventPatch>, actorId: string) {
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(campusEvents).where(eq(campusEvents.id, id)).for('update');
    if (!before) throw AppError.notFound('Événement introuvable.');
    const { startsAt, endsAt } = { ...before, ...patch };
    if (endsAt && startsAt && endsAt < startsAt) throw AppError.badRequest('INVALID_DATES', 'La fin doit suivre le début.');
    if (!Object.keys(patch).length) return before;
    const [after] = await tx.update(campusEvents).set(patch).where(eq(campusEvents.id, id)).returning();
    await audit(tx, { actorId, action: 'campus.event_updated', targetType: 'campus_event', targetId: id, meta: { fields: Object.keys(patch) } });
    return after!;
  });
}

/** Événement Campus à venir ou en cours : même règle pour la liste et le compteur de l'accueil. */
export const evenementAVenir = (): SQL => sql`(${campusEvents.startsAt} >= now() or coalesce(${campusEvents.endsAt} >= now(), false))`;
