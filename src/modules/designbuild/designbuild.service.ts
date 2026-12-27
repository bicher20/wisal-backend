import { resolveStaffTags, setContentTags, tagFilterConditions, tagsOf, tagsOfOne } from '../tags/tags.service.js';
import { isActiveCode } from '../taxonomy/taxonomy.cache.js';
import { randomUUID } from 'node:crypto';
import { and, arrayContains, asc, count, desc, eq, exists, ilike, inArray, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  documents,
  inspirations,
  leadEvents,
  leadLostReasons,
  leads,
  listings,
  memberships,
  organizations,
  proPhotos,
  proProfiles,
  projectEvents,
  projectForwards,
  projectQuotes,
  projectRequests,
  users,
  type Lead,
  type Partner,
} from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { renderMail } from '../emails/emails.templates.js';
import { storage } from '../../shared/storage/storage.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { slugify, uniqueSlug } from '../../shared/utils/slug.js';
import { assertNotImitating } from '../organizations/organizations.imitation.js';
import { env } from '../../config/env.js';
import { audit } from '../audit/audit.service.js';
import { deleteDocument, getDocument, releaseDocumentFiles, supprimerDocuments } from '../documents/documents.service.js';
import { enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { acceptedOrganizations, ensurePartner, grantMine, organizationOffer, requestConsents, shownName, withdrawOrganization } from '../consents/consents.service.js';
import { createLead, type GuestContact } from '../leads/leads.service.js';
import { closingReason, mailAlert, moveLead, tellOwner, type TeamAlert } from '../leads/leads.suivi.js';
import { journeyFor, journeys, promisedCallback } from '../leads/leads.parcours.js';
import { addEvent, amountText, announceStatus, isClosed, lockProject, notifyCancelled, projectForLead, quotesFor } from './designbuild.lien.js';
import { notifText, notify } from '../notifications/notifications.service.js';
import { getSetting } from '../settings/settings.service.js';
import { EXEMPLE, preuve, structureVerifiee } from '../confiance/confiance.js';
import { estVraiePhoto, vraiesPhotos, type Origine } from '../uploads/origine.js';
import { imageOptions, processImage } from '../uploads/images.js';
import { BUILD_TRADES, DESIGN_SERVICES, type CreateProjectInput } from './designbuild.schema.js';
import { fmt } from '../../shared/utils/message.js';
import { historyText, listLabels, refreshContentCache, textOf } from '../content/content.service.js';

type Profile = typeof proProfiles.$inferSelect;
export type Rubric = 'design' | 'build';

export const MAX_PORTFOLIO_PHOTOS = 20;
export const PRO_ORG_TYPES = ['design_firm', 'contractor'] as const;
const LEAD_TYPES: Record<Rubric, string> = { design: 'brief_conception', build: 'devis_travaux' };
// @dictionnaire rubriques
export const RUBRIC_NAMES: Record<Rubric, string> = { design: 'Aménagement', build: 'Travaux' };

const photoUrls = (key: string) => ({ large: storage.publicUrl(`${key}-lg.webp`), small: storage.publicUrl(`${key}-sm.webp`) });

// ================================================================ Fiches professionnelles (public)

type ProPhoto = { id: string; caption: string | null; large: string; small: string; width: number; height: number; origine: Origine };

/** Vraies photos seulement ; `toutes` : le professionnel et l'équipe voient aussi les autres images, avec leur origine. */
async function photosFor(db: DbOrTx, profileIds: string[], toutes = false) {
  const map = new Map<string, ProPhoto[]>();
  if (profileIds.length === 0) return map;
  const rows = await db.select().from(proPhotos).where(and(inArray(proPhotos.profileId, profileIds), toutes ? undefined : vraiesPhotos(proPhotos.origine))).orderBy(asc(proPhotos.position), asc(proPhotos.createdAt));
  for (const r of rows) {
    const list = map.get(r.profileId) ?? [];
    list.push({ id: r.id, caption: r.caption, ...photoUrls(r.storageKey), width: r.width, height: r.height, origine: r.origine });
    map.set(r.profileId, list);
  }
  return map;
}

/** Fiche et structure, avec la qualité d'exemple (celle de la fiche ou de la structure). */
const ligne = { p: proProfiles, name: organizations.name, verificationStatus: organizations.verificationStatus, exemple: EXEMPLE.pro() };

function publicProfile(p: Profile, org: { name: string; verificationStatus: string; exemple: boolean }, photos: ProPhoto[]) {
  return {
    id: p.id,
    slug: p.slug,
    name: org.name,
    verified: preuve(org.exemple, org.verificationStatus === 'approved'),
    isExample: org.exemple,
    rubrics: p.rubrics,
    headline: p.headline,
    services: p.services,
    cities: p.cities,
    priceMinMad: p.priceMinMad,
    priceMaxMad: p.priceMaxMad,
    priceUnit: p.priceUnit,
    yearsExperience: p.yearsExperience,
    dentalProjectsCount: p.dentalProjectsCount,
    cover: photos[0]?.small ?? null,
    photosCount: photos.length,
  };
}

export const proVisible = (rubric?: Rubric): SQL => and(eq(proProfiles.status, 'published'), rubric ? arrayContains(proProfiles.rubrics, [rubric]) : undefined)!;

export async function searchPros(
  db: Db,
  f: { rubric?: Rubric | undefined; city?: string | undefined; service?: string | undefined; verified?: 'true' | undefined; q?: string | undefined; page: number; perPage: number },
) {
  const where: SQL[] = [proVisible(f.rubric)];
  if (f.city) where.push(sql`exists (select 1 from unnest(${proProfiles.cities}) c where lower(c) = lower(${f.city}))`);
  if (f.service) where.push(arrayContains(proProfiles.services, [f.service]));
  if (f.verified) where.push(structureVerifiee(EXEMPLE.pro()));
  if (f.q) {
    const like = `%${likeEscape(f.q)}%`;
    where.push(or(ilike(organizations.name, like), ilike(proProfiles.headline, like), ilike(proProfiles.description, like))!);
  }
  const cond = and(...where);
  const [{ total }] = (await db.select({ total: count() }).from(proProfiles).innerJoin(organizations, eq(organizations.id, proProfiles.organizationId)).where(cond)) as [{ total: number }];
  const rows = await db
    .select(ligne)
    .from(proProfiles)
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .where(cond)
    // Vérifiés d'abord, puis les fiches les plus récemment publiées
    .orderBy(sql`${structureVerifiee(EXEMPLE.pro())} desc`, desc(proProfiles.publishedAt))
    .limit(f.perPage)
    .offset((f.page - 1) * f.perPage);
  const photos = await photosFor(db, rows.map((r) => r.p.id));
  return {
    items: rows.map((r) => publicProfile(r.p, r, photos.get(r.p.id) ?? [])),
    total,
    page: f.page,
    perPage: f.perPage,
    pages: Math.max(1, Math.ceil(total / f.perPage)),
  };
}

export async function getPublicPro(db: Db, slug: string) {
  const [row] = await db
    .select({ ...ligne, city: organizations.city })
    .from(proProfiles)
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .where(and(eq(proProfiles.slug, slug), eq(proProfiles.status, 'published')));
  if (!row) throw AppError.notFound('Professionnel introuvable.');
  const photos = (await photosFor(db, [row.p.id])).get(row.p.id) ?? [];
  return { ...publicProfile(row.p, row, photos), description: row.p.description, website: row.p.website, photos, publishedAt: row.p.publishedAt };
}

// ================================================================ Espace professionnel

/** Organisations professionnelles dont l'utilisateur est membre (rôle inclus). Source de vérité : la table memberships. */
async function proMemberships(db: DbOrTx, userId: string) {
  return db
    .select({ organizationId: memberships.organizationId, role: memberships.role, type: organizations.type, name: organizations.name })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(eq(memberships.userId, userId));
}

/** Fiche dont l'utilisateur est membre ; `manage` exige propriétaire ou administrateur de la structure. */
async function profileForMember(db: DbOrTx, userId: string, profileId: string, manage: boolean) {
  const [row] = await db
    .select({ p: proProfiles, role: memberships.role })
    .from(proProfiles)
    .innerJoin(memberships, and(eq(memberships.organizationId, proProfiles.organizationId), eq(memberships.userId, userId)))
    .where(eq(proProfiles.id, profileId));
  // Même réponse que « introuvable » pour un non-membre : pas de fuite d'existence
  if (!row) throw AppError.notFound('Fiche introuvable.');
  if (manage && row.role === 'member') throw AppError.forbidden('Réservé aux administrateurs de la structure.');
  return row.p;
}

export async function myProfiles(db: Db, userId: string) {
  const rows = await db
    .select({ p: proProfiles, role: memberships.role, name: organizations.name, verificationStatus: organizations.verificationStatus })
    .from(proProfiles)
    .innerJoin(memberships, and(eq(memberships.organizationId, proProfiles.organizationId), eq(memberships.userId, userId)))
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .orderBy(desc(proProfiles.createdAt));
  const photos = await photosFor(db, rows.map((r) => r.p.id), true);
  return rows.map((r) => ({
    ...r.p,
    organizationName: r.name,
    verified: r.verificationStatus === 'approved',
    verificationStatus: r.verificationStatus,
    role: r.role,
    photos: photos.get(r.p.id) ?? [],
  }));
}

type ProfileInput = {
  organizationId?: string | undefined;
  organizationName?: string | undefined;
  rubrics: Rubric[];
  headline: string;
  description: string;
  services: string[];
  cities: string[];
  priceMinMad?: number | undefined;
  priceMaxMad?: number | undefined;
  priceUnit?: 'per_m2' | 'per_project' | 'per_day' | undefined;
  yearsExperience?: number | undefined;
  dentalProjectsCount?: number | undefined;
  website?: string | undefined;
};

export function checkServicesMatchRubrics(rubrics: Rubric[], services: string[]) {
  const bad = services.filter((s) => !((rubrics.includes('design') && isActiveCode('design.service', s, DESIGN_SERVICES)) || (rubrics.includes('build') && isActiveCode('build.trade', s, BUILD_TRADES))));
  if (bad.length) throw AppError.badRequest('INVALID_SERVICES', 'Certains services ne correspondent pas aux rubriques choisies.', { services: bad });
}

/** Crée la fiche (et, si besoin, la structure professionnelle). Une fiche par structure. */
export async function createProfile(db: Db, userId: string, input: ProfileInput) {
  const [u] = await db.select({ kind: users.kind }).from(users).where(eq(users.id, userId));
  if (!u) throw AppError.unauthorized();
  if (u.kind === 'staff') throw AppError.forbidden('Un compte de l’équipe Wisal ne peut pas créer de fiche professionnelle.');
  checkServicesMatchRubrics(input.rubrics, input.services);
  const { organizationId, organizationName, ...fields } = input;

  return db.transaction(async (tx) => {
    let orgId = organizationId;
    if (orgId) {
      const m = (await proMemberships(tx, userId)).find((x) => x.organizationId === orgId);
      if (!m) throw AppError.notFound('Structure introuvable.');
      if (m.role === 'member') throw AppError.forbidden('Réservé aux administrateurs de la structure.');
      if (!(PRO_ORG_TYPES as readonly string[]).includes(m.type)) throw AppError.badRequest('ORG_TYPE', 'Cette structure n’est pas un cabinet de conception ni une entreprise de travaux.');
    } else {
      const type = input.rubrics.includes('design') ? 'design_firm' : 'contractor';
      await assertNotImitating(tx, organizationName!);
      const [org] = await tx.insert(organizations).values({ type, name: organizationName!, city: input.cities[0] ?? null }).returning();
      orgId = org!.id;
      await tx.insert(memberships).values({ userId, organizationId: orgId, role: 'owner' });
      await enqueueTuples(tx, {
        writes: [
          { user: PLATFORM, relation: 'platform', object: orgRef(orgId) },
          { user: userRef(userId), relation: 'owner', object: orgRef(orgId) },
        ],
      });
      await audit(tx, { actorId: userId, action: 'organization.created', targetType: 'organization', targetId: orgId });
    }
    const [existing] = await tx.select({ id: proProfiles.id }).from(proProfiles).where(eq(proProfiles.organizationId, orgId));
    if (existing) throw AppError.conflict('PROFILE_EXISTS', 'Cette structure a déjà une fiche professionnelle.');
    const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
    const [profile] = await tx
      .insert(proProfiles)
      .values({ ...fields, organizationId: orgId, slug: uniqueSlug(org!.name) })
      .returning();
    await audit(tx, { actorId: userId, action: 'pro_profile.created', targetType: 'pro_profile', targetId: profile!.id });
    return profile!;
  });
}

/** Une fiche publiée modifiée (texte ou photo) repasse en modération : le contenu public doit avoir été relu. */
const afterChange = (status: Profile['status']) => (status === 'published' || status === 'rejected' ? 'pending' : status);

export async function updateProfile(db: Db, userId: string, profileId: string, data: Record<string, unknown>) {
  const p = await profileForMember(db, userId, profileId, true);
  const rubrics = (data.rubrics as Rubric[] | undefined) ?? (p.rubrics as Rubric[]);
  const services = (data.services as string[] | undefined) ?? p.services;
  checkServicesMatchRubrics(rubrics, services);
  const min = data.priceMinMad === undefined ? p.priceMinMad : (data.priceMinMad as number | null);
  const max = data.priceMaxMad === undefined ? p.priceMaxMad : (data.priceMaxMad as number | null);
  if (min !== null && max !== null && min > max) throw AppError.badRequest('INVALID_PRICE', 'Le prix maximum doit être supérieur au minimum.');
  const status = afterChange(p.status);
  const [updated] = await db
    .update(proProfiles)
    .set({ ...data, status, submittedAt: status === 'pending' ? new Date() : p.submittedAt })
    .where(eq(proProfiles.id, p.id))
    .returning();
  await audit(db, { actorId: userId, action: 'pro_profile.updated', targetType: 'pro_profile', targetId: p.id, meta: { fields: Object.keys(data) } });
  return updated!;
}

export async function submitProfile(db: Db, userId: string, profileId: string) {
  const p = await profileForMember(db, userId, profileId, true);
  if (p.status === 'suspended') throw AppError.forbidden('Fiche suspendue : contactez l’équipe Wisal.');
  if (p.status === 'pending' || p.status === 'published') return p;
  const [updated] = await db.update(proProfiles).set({ status: 'pending', submittedAt: new Date(), rejectionReason: null }).where(eq(proProfiles.id, p.id)).returning();
  return updated!;
}

export async function addProPhotos(db: Db, userId: string, profileId: string, files: { buffer: Buffer; caption?: string | undefined }[]) {
  const p = await profileForMember(db, userId, profileId, true);
  const [{ n }] = (await db.select({ n: count() }).from(proPhotos).where(eq(proPhotos.profileId, p.id))) as [{ n: number }];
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
  const { inserted, status } = await db.transaction(async (tx) => {
    const [now] = await tx.select({ status: proProfiles.status }).from(proProfiles).where(eq(proProfiles.id, p.id)).for('update');
    const status = afterChange(now!.status);
    // Photo ajoutée : la date de modification change toujours, un modérateur ne valide pas une photo qu'il n'a pas vue
    await tx.update(proProfiles).set(status !== now!.status ? { status, submittedAt: new Date() } : { updatedAt: new Date() }).where(eq(proProfiles.id, p.id));
    return { inserted: await tx.insert(proPhotos).values(rows).returning(), status };
  });
  return { items: inserted.map((r) => ({ id: r.id, caption: r.caption, ...photoUrls(r.storageKey), width: r.width, height: r.height })), status };
}

export async function deleteProPhoto(db: Db, userId: string, profileId: string, photoId: string) {
  const p = await profileForMember(db, userId, profileId, true);
  const row = await db.transaction(async (tx) => {
    await tx.update(proProfiles).set({ updatedAt: new Date() }).where(eq(proProfiles.id, p.id));
    const [gone] = await tx.delete(proPhotos).where(and(eq(proPhotos.id, photoId), eq(proPhotos.profileId, p.id))).returning();
    if (!gone) throw AppError.notFound('Photo introuvable.');
    return gone;
  });
  await storage.delete('public', `${row.storageKey}-lg.webp`);
  await storage.delete('public', `${row.storageKey}-sm.webp`);
}

// ================================================================ Demandes de projet (praticien)

export async function createProject(db: Db, who: string | GuestContact, input: CreateProjectInput) {
  if (input.listingId) {
    const [l] = await db.select({ id: listings.id, rubric: listings.rubric }).from(listings).where(eq(listings.id, input.listingId));
    if (!l || l.rubric !== 'immo') throw AppError.badRequest('INVALID_LISTING', 'Annonce Immo introuvable.');
  }
  let wished: string[] = [];
  if (input.wishedProfileIds.length) {
    const rows = await db
      .select({ id: proProfiles.id })
      .from(proProfiles)
      .where(and(inArray(proProfiles.id, input.wishedProfileIds), eq(proProfiles.status, 'published'), arrayContains(proProfiles.rubrics, [input.rubric])));
    wished = rows.map((r) => r.id);
  }
  // Accord nommé dès le formulaire : seulement pour un professionnel souhaité
  const accepted = input.professionalConsents;
  if (accepted?.some((c) => !wished.includes(c.profileId))) throw AppError.badRequest('INVALID_PROFILES', 'Professionnel introuvable, non publié ou hors rubrique.');
  const orgs = accepted?.length ? await db.select({ id: proProfiles.id, organizationId: proProfiles.organizationId }).from(proProfiles).where(inArray(proProfiles.id, accepted.map((c) => c.profileId))) : [];
  const shareWith = accepted && orgs.map((o) => ({ organizationId: o.organizationId, consentVersion: accepted.find((c) => c.profileId === o.id)!.consentVersion }));
  let project: { id: string } | undefined;
  const lead = await createLead(db, who, {
    rubric: input.rubric,
    type: LEAD_TYPES[input.rubric],
    subjectType: 'project_request',
    city: input.city,
    message: input.message,
    data: { details: input.details, listingId: input.listingId ?? null, wishedProfileIds: wished },
    source: input.source,
    partnerConsent: input.partnerConsent,
    partnerConsents: input.partnerConsents,
    cabinetProjectId: input.cabinetProjectId,
  }, {
    shareWith,
    // Double envoi : même projet, sauf s'il a été annulé ou terminé entre-temps
    repeat: async (tx, previous) => {
      [project] = await tx.select({ id: projectRequests.id }).from(projectRequests).where(and(eq(projectRequests.leadId, previous.id), notInArray(projectRequests.status, ['cancelled', 'completed'])));
      return Boolean(project);
    },
    // Demande et projet dans la même transaction : jamais d'accusé de réception pour un projet absent
    within: async (tx, l) => {
      const [req] = await tx
        .insert(projectRequests)
        .values({ leadId: l.id, rubric: input.rubric, details: input.details, city: input.city, listingId: input.listingId ?? null, wishedProfileIds: wished })
        .returning();
      await tx.update(leads).set({ subjectId: req!.id }).where(eq(leads.id, l.id));
      await addEvent(tx, req!.id, 'received', typeof who === 'string' ? who : null, { key: 'historique.projet.recue' });
      project = req;
    },
  });
  return { id: project!.id, reference: lead.reference, leadId: lead.id, callbackBy: await promisedCallback(db, lead) };
}

/** Demande + lead associé ; le demandeur (compte) est celui du lead. */
async function requestWithLead(db: DbOrTx, requestId: string) {
  const [row] = await db
    .select({ r: projectRequests, lead: leads, requesterId: leads.requesterId, reference: leads.reference, message: leads.message, guestName: leads.guestName, guestEmail: leads.guestEmail, guestPhone: leads.guestPhone, requesterErased: sql<boolean>`${users.deletionRequestedAt} is not null` })
    .from(projectRequests)
    .innerJoin(leads, eq(leads.id, projectRequests.leadId))
    .leftJoin(users, eq(users.id, leads.requesterId))
    .where(eq(projectRequests.id, requestId));
  if (!row) throw AppError.notFound('Demande introuvable.');
  return row;
}

export async function listMyProjects(db: Db, userId: string) {
  const rows = await db
    .select({ r: projectRequests, reference: leads.reference, cabinetProjectId: leads.cabinetProjectId })
    .from(projectRequests)
    .innerJoin(leads, eq(leads.id, projectRequests.leadId))
    .where(eq(leads.requesterId, userId))
    .orderBy(desc(projectRequests.createdAt));
  const quotes = await quotesFor(db, rows.map((r) => r.r.id));
  const suites = await journeys(db, rows.map((r) => r.r.leadId));
  return rows.map(({ r, reference, cabinetProjectId }) => ({
    id: r.id,
    /** Étape de la suite commune (`statut.demande`). */
    step: suites.get(r.leadId)!.step,
    stepLabel: suites.get(r.leadId)!.stepLabel,
    reference,
    /** Projet de cabinet auquel elle est rattachée. */
    cabinetProjectId,
    rubric: r.rubric,
    city: r.city,
    status: r.status,
    details: r.details,
    createdAt: r.createdAt,
    forwardsCount: quotes.filter((q) => q.requestId === r.id).length,
    quotesCount: quotes.filter((q) => q.requestId === r.id && q.quoteId).length,
  }));
}

export async function getMyProject(db: Db, userId: string, requestId: string) {
  const row = await requestWithLead(db, requestId);
  if (row.requesterId !== userId) throw AppError.notFound('Demande introuvable.');
  const [events, quotes, docs] = await Promise.all([
    db.select({ type: projectEvents.type, note: projectEvents.note, messageKey: projectEvents.messageKey, messageVars: projectEvents.messageVars, createdAt: projectEvents.createdAt }).from(projectEvents).where(eq(projectEvents.requestId, requestId)).orderBy(asc(projectEvents.createdAt)),
    quotesFor(db, [requestId]),
    db.select({ id: documents.id, filename: documents.filename, mime: documents.mime, sizeBytes: documents.sizeBytes, createdAt: documents.createdAt }).from(documents).where(and(eq(documents.contextType, 'project_request'), eq(documents.contextId, requestId))).orderBy(desc(documents.createdAt)),
  ]);
  const professionals = [];
  for (const q of quotes.filter((x) => x.forwardStatus !== 'declined')) {
    const { offer, active } = await organizationOffer(db, q.organizationId);
    professionals.push({ forwardId: q.forwardId, name: q.proName, slug: q.profileSlug, consentAt: q.consentAt, consent: offer, canConsent: active });
  }
  return {
    id: row.r.id,
    reference: row.reference,
    rubric: row.r.rubric,
    city: row.r.city,
    status: row.r.status,
    journey: await journeyFor(db, row.r.leadId),
    details: row.r.details,
    message: row.message,
    listingId: row.r.listingId,
    /** Au moins un professionnel accepté (ancien site). Le détail est dans `professionals`. */
    partnerConsent: quotes.some((q) => q.consentAt),
    createdAt: row.r.createdAt,
    timeline: events.map((e) => ({ type: e.type, note: historyText(e), createdAt: e.createdAt })),
    // Devis : seulement les réponses. Professionnels sollicités, sauf ceux qui ont décliné : le praticien accepte chacun d'eux (A06-1)
    quotes: quotes.filter((q) => q.quoteId).map(({ requestId: _r, forwardStatus: _s, forwardedAt: _f, viewedAt: _v, respondedAt: _a, declineReason: _d, consentAt: _c, organizationId: _o, ...q }) => q),
    // `consent` : nom, texte et empreinte à montrer puis à renvoyer pour ce professionnel
    professionals,
    documents: docs,
  };
}

/** Annulation par le praticien : le CRM passe à « Perdu » en même temps, sans relance programmée. */
export async function cancelMyProject(db: Db, userId: string, requestId: string) {
  const row = await requestWithLead(db, requestId);
  if (row.requesterId !== userId) throw AppError.notFound('Demande introuvable.');
  await db.transaction(async (tx) => {
    const { lead, request } = await lockProject(tx, requestId);
    if (isClosed(request.status)) throw AppError.badRequest('CLOSED', 'Cette demande est déjà clôturée.');
    await tx.update(projectRequests).set({ status: 'cancelled' }).where(eq(projectRequests.id, requestId));
    await addEvent(tx, requestId, 'cancelled', userId, { key: 'historique.projet.annulee' });
    await notifyCancelled(tx, lead, requestId, 'projet_annule', userId);
    const [other] = await tx.select().from(leadLostReasons).where(eq(leadLostReasons.key, 'other'));
    const meta = { kind: 'project_cancelled', requestId };
    const body = textOf('historique.crm.annulee');
    // Demande déjà close dans le CRM (avant le 27/12/2026) : l'annulation y reste écrite
    if (!(await moveLead(tx, lead, 'lost', { actorId: userId, body, meta, ...(other ? { reason: { ...other, recontactAfterDays: null } } : {}) }))) await tx.insert(leadEvents).values({ leadId: lead.id, type: 'note', actorId: userId, body, meta });
  });
}

/**
 * Le praticien retient une proposition. Le professionnel et le responsable sont prévenus ; ses coordonnées ne s'ouvrent pas pour autant (accord
 * à part, `setProfessionalConsent`). Il peut changer d'avis tant que la demande n'est pas close : l'ancien choix est prévenu aussi.
 */
export async function chooseQuote(db: Db, userId: string, requestId: string, forwardId: string) {
  if ((await requestWithLead(db, requestId)).requesterId !== userId) throw AppError.notFound('Demande introuvable.');
  const alert = await db.transaction(async (tx) => {
    const { lead, request } = await lockProject(tx, requestId);
    return retainQuote(tx, lead, request, forwardId, { actorId: userId });
  });
  await mailAlert(db, alert);
  return getMyProject(db, userId, requestId);
}

/**
 * Choix d'un client sans compte, enregistré par l'équipe : `note` dit comment il l'a donné. Mêmes effets que son propre choix, donc jamais ses
 * coordonnées ni son accord. Avec un compte actif, c'est à lui de choisir (relu sous le verrou : il a pu s'inscrire entre-temps).
 */
export async function recordChoice(db: Db, input: { leadId: string; forwardId: string; note: string; actorId: string; assignedOnly?: boolean; ip?: string | undefined }) {
  const [found] = await db.select({ id: projectRequests.id }).from(projectRequests).where(eq(projectRequests.leadId, input.leadId));
  if (!found) throw AppError.notFound('Demande introuvable.');
  const alert = await db.transaction(async (tx) => {
    const { lead, request } = await lockProject(tx, found.id);
    if (input.assignedOnly && lead.assigneeId !== input.actorId) throw AppError.forbidden();
    const [client] = lead.requesterId ? await tx.select({ status: users.status }).from(users).where(eq(users.id, lead.requesterId)) : [];
    if (client?.status === 'active') throw AppError.conflict('CLIENT_HAS_ACCOUNT', 'Ce praticien a un compte : c’est à lui de retenir une proposition, depuis son espace.');
    const before = request.chosenForwardId;
    const alert = await retainQuote(tx, lead, request, input.forwardId, input);
    if (before !== input.forwardId) await audit(tx, { actorId: input.actorId, action: 'project.choice_recorded', targetType: 'project_request', targetId: request.id, ip: input.ip, meta: { forwardId: input.forwardId, previousForwardId: before } });
    return alert;
  });
  await mailAlert(db, alert);
  return projectForLead(db, input.leadId, !input.assignedOnly);
}

/** Proposition retenue, demande et projet verrouillés. `note` : choix rapporté par l'équipe. Même proposition : rien de plus. */
async function retainQuote(tx: DbOrTx, lead: Lead, request: typeof projectRequests.$inferSelect, forwardId: string, by: { actorId: string; note?: string }): Promise<TeamAlert> {
  if (isClosed(request.status)) throw AppError.badRequest('CLOSED', 'Cette demande est clôturée.');
  if (request.chosenForwardId === forwardId) return null;
  const [f] = await tx
    .select({ name: organizations.name, profileStatus: proProfiles.status, amountMad: projectQuotes.amountMad })
    .from(projectForwards)
    .innerJoin(projectQuotes, eq(projectQuotes.forwardId, projectForwards.id))
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .where(and(eq(projectForwards.id, forwardId), eq(projectForwards.requestId, request.id)));
  if (!f) throw AppError.badRequest('NO_QUOTE', 'Ce professionnel n’a pas envoyé de devis pour cette demande.');
  if (f.profileStatus === 'suspended') throw AppError.badRequest('PRO_UNAVAILABLE', 'Ce professionnel n’est plus disponible : choisissez une autre proposition ou écrivez à l’équipe Wisal.');
  await tx.update(projectRequests).set({ chosenForwardId: forwardId, chosenAt: new Date(), status: 'in_progress' }).where(eq(projectRequests.id, request.id));
  await addEvent(tx, request.id, 'quote_chosen', by.actorId, { key: 'historique.projet.choix', vars: { professionnel: f.name } });
  const vars = { professionnel: f.name, montant: amountText(f.amountMad) };
  // Le responsable qui enregistre lui-même le choix n'a pas à en être prévenu
  const alert = lead.assigneeId === by.actorId ? null : await tellOwner(tx, lead, 'project.quote_chosen', 'projet_choix_equipe', vars);
  await notifyPro(tx, forwardId, 'project.quote_chosen', 'projet_choisi_pro', lead.reference);
  if (request.chosenForwardId) await notifyPro(tx, request.chosenForwardId, 'project.quote_unchosen', 'projet_choix_change_pro', lead.reference);
  const body = by.note ? `${textOf('historique.crm.choix_equipe', vars)}\n${by.note}` : textOf('historique.crm.choix', vars);
  await tx.insert(leadEvents).values({ leadId: lead.id, type: 'note', actorId: by.actorId, body, meta: { kind: 'quote_chosen', forwardId, proName: f.name, amountMad: f.amountMad, previousForwardId: request.chosenForwardId, ...(by.note ? { recordedByTeam: true } : {}) } });
  await moveLead(tx, lead, 'offer', { actorId: by.actorId });
  return alert;
}

/** Membres actifs de la structure d'une transmission. */
async function notifyPro(tx: DbOrTx, forwardId: string, type: string, name: string, reference: string) {
  const members = await tx
    .select({ userId: memberships.userId })
    .from(projectForwards)
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(memberships, eq(memberships.organizationId, proProfiles.organizationId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(projectForwards.id, forwardId), ne(proProfiles.status, 'suspended'), eq(users.status, 'active')));
  const text = await notifText(tx, name, { reference });
  await notify(tx, members.map((m) => ({ userId: m.userId, type, ...text, link: `/espace/pro/demandes/${forwardId}` })));
}

/** Accord du praticien pour un professionnel sollicité (`seen` : version du texte lu), ou retrait (`seen` nul). */
export async function setProfessionalConsent(db: Db, userId: string, requestId: string, forwardId: string, seen: string | null) {
  const [f] = await db
    .select({ leadId: projectRequests.leadId, organizationId: proProfiles.organizationId })
    .from(projectForwards)
    .innerJoin(projectRequests, eq(projectRequests.id, projectForwards.requestId))
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(leads, eq(leads.id, projectRequests.leadId))
    .where(and(eq(projectForwards.id, forwardId), eq(projectRequests.id, requestId), eq(leads.requesterId, userId)));
  if (!f) throw AppError.notFound('Demande introuvable.');
  if (seen === null) await withdrawOrganization(db, userId, f.leadId, f.organizationId);
  else await grantMine(db, userId, f.leadId, (await ensurePartner(db, f.organizationId)).id, seen);
}

/** Dépôt de pièces (plans, photos du local) : réservé au demandeur connecté. */
export async function assertRequester(db: DbOrTx, userId: string, requestId: string) {
  const row = await requestWithLead(db, requestId);
  if (row.requesterId !== userId) throw AppError.notFound('Demande introuvable.');
  if (row.r.status === 'cancelled' || row.r.status === 'completed') throw AppError.badRequest('CLOSED', 'Cette demande est clôturée.');
  return row;
}

// ================================================================ Professionnels : demandes transmises

/**
 * Coordonnées, message libre et pièces du projet : quand le praticien a accepté CE professionnel (accord nommé, A06-1 ; un ancien
 * accord général n'ouvre rien), tant que son compte existe (R2), et jusqu'à l'annulation ; après la fin du projet, seulement pour un professionnel
 * qui a envoyé un devis. Le reste (ville, besoin structuré, son propre devis) reste lisible.
 */
const seesProject = (f: { status: string; consented: boolean }, row: { r: { status: string }; requesterErased: boolean }) =>
  f.consented && !row.requesterErased && row.r.status !== 'cancelled' && (row.r.status !== 'completed' || f.status === 'quoted');

/**
 * Transmission visible par un membre de la structure du professionnel destinataire. Fiche suspendue par l'équipe : plus aucun
 * accès. Une fiche modifiée, donc en vérification, garde les affaires en cours (A06-8).
 */
async function forwardForMember(db: DbOrTx, userId: string, forwardId: string) {
  const [row] = await db
    .select({ f: projectForwards, role: memberships.role, profileStatus: proProfiles.status, organizationId: proProfiles.organizationId, proName: organizations.name })
    .from(projectForwards)
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .innerJoin(memberships, and(eq(memberships.organizationId, proProfiles.organizationId), eq(memberships.userId, userId)))
    .where(eq(projectForwards.id, forwardId));
  if (!row) throw AppError.notFound('Demande introuvable.');
  if (row.profileStatus === 'suspended') throw AppError.forbidden('Fiche suspendue : contactez l’équipe Wisal.');
  return row;
}

export async function listProRequests(db: Db, userId: string) {
  const rows = await db
    .select({ f: projectForwards, r: projectRequests, reference: leads.reference, profileName: organizations.name, quoteId: projectQuotes.id })
    .from(projectForwards)
    .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .innerJoin(memberships, and(eq(memberships.organizationId, proProfiles.organizationId), eq(memberships.userId, userId)))
    .innerJoin(projectRequests, eq(projectRequests.id, projectForwards.requestId))
    .innerJoin(leads, eq(leads.id, projectRequests.leadId))
    .leftJoin(projectQuotes, eq(projectQuotes.forwardId, projectForwards.id))
    .where(ne(proProfiles.status, 'suspended'))
    .orderBy(desc(projectForwards.createdAt));
  return rows.map((x) => ({
    forwardId: x.f.id,
    reference: x.reference,
    rubric: x.r.rubric,
    city: x.r.city,
    details: x.r.details,
    projectStatus: x.r.status,
    status: x.f.status,
    profileName: x.profileName,
    hasQuote: !!x.quoteId,
    forwardedAt: x.f.createdAt,
  }));
}

export async function getProRequest(db: Db, userId: string, forwardId: string) {
  const { f, organizationId } = await forwardForMember(db, userId, forwardId);
  const row = await requestWithLead(db, f.requestId);
  if (f.status === 'sent') {
    await db.update(projectForwards).set({ status: 'viewed', viewedAt: new Date() }).where(and(eq(projectForwards.id, f.id), eq(projectForwards.status, 'sent')));
  }
  const open = seesProject({ status: f.status, consented: (await acceptedOrganizations(db, row.lead.id)).has(organizationId) }, row);
  let contact: { name: string; email: string | null; phone: string | null } | null = null;
  if (open) {
    if (row.guestName) {
      // Envoyée sans connexion : le consentement ne porte que sur les coordonnées saisies, même si l'adresse est celle d'un compte (A04-3)
      contact = { name: row.guestName, email: row.guestEmail, phone: row.guestPhone };
    } else if (row.requesterId) {
      const [u] = await db.select({ firstName: users.firstName, lastName: users.lastName, email: users.email, phone: users.phone }).from(users).where(eq(users.id, row.requesterId));
      if (u) contact = { name: `${u.firstName} ${u.lastName}`.trim(), email: u.email, phone: u.phone };
    }
  }
  const [quote] = await db.select().from(projectQuotes).where(eq(projectQuotes.forwardId, f.id));
  const docs = !open ? [] : await db
    .select({ id: documents.id, filename: documents.filename, mime: documents.mime, sizeBytes: documents.sizeBytes, createdAt: documents.createdAt })
    .from(documents)
    .where(and(eq(documents.contextType, 'project_request'), eq(documents.contextId, f.requestId)))
    .orderBy(desc(documents.createdAt));
  return {
    forwardId: f.id,
    reference: row.reference,
    rubric: row.r.rubric,
    city: row.r.city,
    details: row.r.details,
    message: open ? row.message : null,
    noteFromWisal: f.noteToPro,
    status: f.status === 'sent' ? 'viewed' : f.status,
    projectStatus: row.r.status,
    contact,
    documents: docs,
    quote: quote ?? null,
    forwardedAt: f.createdAt,
  };
}

export async function submitQuote(
  db: Db,
  userId: string,
  forwardId: string,
  input: { amountMad?: number | undefined; delayWeeks?: number | undefined; message: string; validUntil?: Date | undefined },
  storeFile?: (requestId: string) => Promise<string | null>,
) {
  const { f, role, proName } = await forwardForMember(db, userId, forwardId);
  if (role === 'member') throw AppError.forbidden('Réservé aux administrateurs de la structure.');
  if (f.status === 'declined') throw AppError.badRequest('DECLINED', 'Vous avez décliné cette demande.');
  const row = await requestWithLead(db, f.requestId);
  if (row.r.status === 'cancelled' || row.r.status === 'completed') throw AppError.badRequest('CLOSED', 'Cette demande est clôturée.');
  const [already] = await db.select({ id: projectQuotes.id }).from(projectQuotes).where(eq(projectQuotes.forwardId, f.id));
  if (already) throw AppError.conflict('QUOTE_EXISTS', 'Un devis a déjà été envoyé pour cette demande.');
  const documentId = storeFile ? await storeFile(f.requestId) : null;
  const { quote, alert } = await db.transaction(async (tx) => {
    // Relu sous verrou : le projet a pu être clôturé, ou la demande déclinée, pendant l'enregistrement du PDF (R1)
    const { lead, request: now } = await lockProject(tx, f.requestId);
    if (isClosed(now.status)) throw AppError.badRequest('CLOSED', 'Cette demande est clôturée.');
    const [forward] = await tx.select({ status: projectForwards.status }).from(projectForwards).where(eq(projectForwards.id, f.id)).for('update');
    if (forward?.status === 'declined') throw AppError.badRequest('DECLINED', 'Vous avez décliné cette demande.');
    if (forward?.status === 'quoted') throw AppError.conflict('QUOTE_EXISTS', 'Un devis a déjà été envoyé pour cette demande.');
    const [q] = await tx
      .insert(projectQuotes)
      .values({ forwardId: f.id, amountMad: input.amountMad ?? null, delayWeeks: input.delayWeeks ?? null, message: input.message, validUntil: input.validUntil ?? null, documentId, createdById: userId })
      .returning();
    await tx.update(projectForwards).set({ status: 'quoted', respondedAt: new Date() }).where(eq(projectForwards.id, f.id));
    if (now.status === 'received' || now.status === 'forwarded') await tx.update(projectRequests).set({ status: 'quoted' }).where(eq(projectRequests.id, f.requestId));
    await addEvent(tx, f.requestId, 'quote_received', userId, { key: 'historique.projet.devis_recu' });
    const montant = amountText(input.amountMad ?? null);
    const alert = await tellOwner(tx, lead, 'project.quote', 'projet_devis_equipe', { professionnel: proName, montant });
    const delai = input.delayWeeks ? textOf('historique.crm.semaines', { nombre: input.delayWeeks }) : textOf('historique.crm.non_indique');
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'note', actorId: userId, body: textOf('historique.crm.devis', { professionnel: proName, montant, delai }), meta: { kind: 'pro_quote', forwardId: f.id, proName, amountMad: input.amountMad ?? null, delayWeeks: input.delayWeeks ?? null } });
    await moveLead(tx, lead, 'offer', { actorId: userId });
    if (row.requesterId) {
      await notify(tx, { userId: row.requesterId, type: 'project.quote', title: (await notifText(tx, 'projet_devis')).title, body: `${listLabels('rubriques', RUBRIC_NAMES)[row.r.rubric as Rubric]} · ${row.reference}`, link: `/espace/projets/demandes/${f.requestId}` });
    }
    return { quote: q!, alert };
  }).catch(async (err: unknown) => {
    if (documentId) await deleteDocument(db, documentId, { actorId: userId });
    throw err;
  });
  await mailAlert(db, alert);
  const to = row.requesterId ? (await db.select({ email: users.email, firstName: users.firstName }).from(users).where(eq(users.id, row.requesterId)))[0] : row.guestEmail ? { email: row.guestEmail, firstName: row.guestName ?? '' } : undefined;
  if (to) {
    const link = row.requesterId ? `${env.WEB_URL}/espace/projets/demandes/${f.requestId}` : `${env.WEB_URL}/inscription`;
    await sendMail({ to: to.email, ...(await renderMail(db, row.requesterId ? 'project_quote' : 'project_quote_guest', { firstName: to.firstName, reference: row.reference, link })), tag: 'project_quote', userId: row.requesterId });
  }
  return quote;
}

export async function declineRequest(db: Db, userId: string, forwardId: string, reason: string) {
  const { f, role, proName } = await forwardForMember(db, userId, forwardId);
  if (role === 'member') throw AppError.forbidden('Réservé aux administrateurs de la structure.');
  const alert = await db.transaction(async (tx) => {
    const { lead, request } = await lockProject(tx, f.requestId);
    const [now] = await tx.select({ status: projectForwards.status }).from(projectForwards).where(eq(projectForwards.id, f.id)).for('update');
    if (now?.status === 'quoted') throw AppError.badRequest('QUOTED', 'Un devis a déjà été envoyé.');
    // Refus envoyé deux fois : le premier compte
    if (now?.status === 'declined') return null;
    await tx.update(projectForwards).set({ status: 'declined', declineReason: reason, respondedAt: new Date() }).where(eq(projectForwards.id, f.id));
    // Demande déjà close : la réponse est gardée, plus personne n'a à agir
    const alert = isClosed(request.status) ? null : await tellOwner(tx, lead, 'project.declined', 'projet_refus_equipe', { professionnel: proName, motif: reason });
    await refreshContentCache(tx);
    await tx.insert(leadEvents).values({ leadId: lead.id, type: 'note', actorId: userId, body: textOf('historique.crm.refus', { professionnel: proName, motif: reason }), meta: { kind: 'pro_declined', forwardId: f.id, proName, reason } });
    return alert;
  });
  await mailAlert(db, alert);
}

/** Le praticien retire une pièce de son projet, tant qu'il n'est ni annulé ni terminé (journalisé). */
export async function removeProjectDocument(db: Db, userId: string, requestId: string, docId: string) {
  await assertRequester(db, userId, requestId);
  const doc = await documentOf(db, docId, 'project_request', requestId);
  await deleteDocument(db, doc.id, { actorId: userId });
}

/** Le professionnel retire le PDF de son devis ; montant, délai et message restent. Même limite que pour l'envoyer. */
export async function removeQuoteDocument(db: Db, userId: string, forwardId: string, docId: string) {
  const { f, role } = await forwardForMember(db, userId, forwardId);
  if (role === 'member') throw AppError.forbidden('Réservé aux administrateurs de la structure.');
  const { r } = await requestWithLead(db, f.requestId);
  if (r.status === 'cancelled' || r.status === 'completed') throw AppError.badRequest('CLOSED', 'Cette demande est clôturée.');
  const doc = await documentOf(db, docId, 'project_quote', forwardId);
  // Lien et document retirés ensemble ; le fichier après validation (R9)
  const gone = await db.transaction(async (tx) => {
    await tx.update(projectQuotes).set({ documentId: null }).where(and(eq(projectQuotes.forwardId, forwardId), eq(projectQuotes.documentId, docId)));
    return supprimerDocuments(tx, eq(documents.id, doc.id), userId);
  });
  await releaseDocumentFiles(db, gone.map((d) => d.storageKey));
}

async function documentOf(db: Db, docId: string, contextType: string, contextId: string) {
  const doc = await getDocument(db, docId);
  if (doc.contextType !== contextType || doc.contextId !== contextId) throw AppError.notFound('Document introuvable.');
  return doc;
}

// ================================================================ Accès aux documents (pièces du projet, devis PDF)

/**
 * Qui peut lire une pièce :
 * - pièce du projet (`project_request`) : le demandeur, l'équipe commerciale, les professionnels à qui la demande a été transmise
 *   (tant qu'ils y ont accès : voir `seesProject`) ;
 * - devis PDF (`project_quote`) : le demandeur, l'équipe, la structure qui l'a émis.
 * Jamais un professionnel dont la fiche est suspendue.
 */
export async function canReadProjectDocument(db: Db, userId: string, doc: { contextType: string; contextId: string }, isSales: boolean): Promise<boolean> {
  if (doc.contextType === 'project_request') {
    const row = await requestWithLead(db, doc.contextId).catch(() => null);
    if (!row) return false;
    if (row.requesterId === userId || isSales) return true;
    const forwards = await db
      .select({ status: projectForwards.status, organizationId: proProfiles.organizationId })
      .from(projectForwards)
      .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
      .innerJoin(memberships, and(eq(memberships.organizationId, proProfiles.organizationId), eq(memberships.userId, userId)))
      .where(and(eq(projectForwards.requestId, doc.contextId), ne(proProfiles.status, 'suspended')));
    const accepted = await acceptedOrganizations(db, row.lead.id);
    return forwards.some((f) => seesProject({ status: f.status, consented: accepted.has(f.organizationId) }, row));
  }
  if (doc.contextType === 'project_quote') {
    // contextId = forwardId
    const [row] = await db
      .select({ requestId: projectForwards.requestId, orgId: proProfiles.organizationId, profileStatus: proProfiles.status })
      .from(projectForwards)
      .innerJoin(proProfiles, eq(proProfiles.id, projectForwards.profileId))
      .where(eq(projectForwards.id, doc.contextId));
    if (!row) return false;
    if (isSales) return true;
    const req = await requestWithLead(db, row.requestId);
    if (req.requesterId === userId) return true;
    if (row.profileStatus === 'suspended') return false;
    const [m] = await db.select({ u: memberships.userId }).from(memberships).where(and(eq(memberships.organizationId, row.orgId), eq(memberships.userId, userId)));
    return !!m;
  }
  return false;
}

// ================================================================ Équipe Wisal

export async function adminListProjects(db: Db, f: { rubric?: Rubric | undefined; status?: string | undefined; page: number; perPage: number }) {
  const where: SQL[] = [];
  if (f.rubric) where.push(eq(projectRequests.rubric, f.rubric));
  if (f.status) where.push(eq(projectRequests.status, f.status as 'received'));
  const cond = where.length ? and(...where) : undefined;
  const [{ total }] = (await db.select({ total: count() }).from(projectRequests).where(cond)) as [{ total: number }];
  const rows = await db
    .select({ r: projectRequests, reference: leads.reference, leadId: leads.id })
    .from(projectRequests)
    .innerJoin(leads, eq(leads.id, projectRequests.leadId))
    .where(cond)
    .orderBy(desc(projectRequests.createdAt))
    .limit(f.perPage)
    .offset((f.page - 1) * f.perPage);
  return { items: rows.map((x) => ({ ...x.r, reference: x.reference })), total, page: f.page, perPage: f.perPage };
}

export async function adminGetProject(db: Db, requestId: string) {
  const row = await requestWithLead(db, requestId);
  const [closing] = row.lead.lostReasonId ? await db.select({ key: leadLostReasons.key, label: leadLostReasons.label }).from(leadLostReasons).where(eq(leadLostReasons.id, row.lead.lostReasonId)) : [];
  const [events, quotes, docs] = await Promise.all([
    db.select().from(projectEvents).where(eq(projectEvents.requestId, requestId)).orderBy(asc(projectEvents.createdAt)),
    quotesFor(db, [requestId]),
    db.select({ id: documents.id, filename: documents.filename, mime: documents.mime, sizeBytes: documents.sizeBytes }).from(documents).where(and(eq(documents.contextType, 'project_request'), eq(documents.contextId, requestId))),
  ]);
  // `lostReason` : motif de clôture, pour l'équipe seulement
  return { ...row.r, reference: row.reference, lostReason: closing ?? null, partnerConsent: quotes.some((q) => q.consentAt), generalConsentAt: row.lead.partnerConsentAt, events: events.map(({ messageKey: _k, messageVars: _v, ...e }) => ({ ...e, note: historyText({ note: e.note, messageKey: _k, messageVars: _v }) })), forwards: quotes, documents: docs };
}

/** Fiche dont la structure a au moins un compte actif : sinon personne ne lirait la demande (A04-4). */
const hasActiveMember = (db: DbOrTx) =>
  exists(db.select({ x: sql`1` }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.organizationId, proProfiles.organizationId), eq(users.status, 'active'))));

/**
 * Transmission par l'équipe : fiches publiées de la bonne rubrique, plafond réglable. Le professionnel ne reçoit d'abord que la ville et
 * le besoin structuré ; coordonnées, message et pièces s'ouvrent quand le praticien l'accepte (voir `seesProject`), ce qui lui est demandé
 * ici. Sans accord, rien de personnel n'est transmis : le CRM le note sans dire « transmis au partenaire ». Transmettre de nouveau au même
 * professionnel redemande l'accord.
 */
export async function forwardProject(db: Db, staffId: string, requestId: string, input: { profileIds: string[]; noteToPro?: string | undefined }) {
  const row = await requestWithLead(db, requestId);
  if (row.r.status === 'cancelled' || row.r.status === 'completed') throw AppError.badRequest('CLOSED', 'Cette demande est clôturée.');
  const max = await getSetting(db, 'designbuild.maxForwards');
  const ids = [...new Set(input.profileIds)];
  const profiles = await db
    .select({ id: proProfiles.id, organizationId: proProfiles.organizationId, name: organizations.name })
    .from(proProfiles)
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .where(and(inArray(proProfiles.id, ids), eq(proProfiles.status, 'published'), arrayContains(proProfiles.rubrics, [row.r.rubric]), hasActiveMember(db)));
  if (profiles.length !== ids.length) throw AppError.badRequest('INVALID_PROFILES', 'Professionnel introuvable, non publié ou hors rubrique.');
  const named = new Map<string, Partner>();
  for (const p of profiles) {
    const partner = await ensurePartner(db, p.organizationId);
    named.set(p.organizationId, { ...partner, name: await shownName(db, partner) });
  }
  const { created, sent, mail } = await db.transaction(async (tx) => {
    // Verrouillés avant de compter : deux transmissions simultanées ne dépassent pas le maximum, ni ne suivent une annulation ; un accord ou un
    // retrait simultané est vu ici, ou voit la transmission
    const { lead, request: now } = await lockProject(tx, requestId);
    if (isClosed(now.status)) throw AppError.badRequest('CLOSED', 'Cette demande est clôturée.');
    const existing = await tx.select({ profileId: projectForwards.profileId }).from(projectForwards).where(eq(projectForwards.requestId, requestId));
    const fresh = profiles.filter((p) => !existing.some((e) => e.profileId === p.id));
    if (existing.length + fresh.length > max) throw AppError.badRequest('TOO_MANY_FORWARDS', fmt('{max} professionnels maximum par demande.', { max }));
    const chosen = profiles.map((p) => ({ ...p, partner: named.get(p.organizationId)! }));
    const accepted = await acceptedOrganizations(tx, lead.id);
    const consented = new Set(chosen.filter((p) => accepted.has(p.organizationId)).map((p) => p.partner.id));
    const mail = await requestConsents(tx, lead, chosen.map((p) => p.partner), staffId);
    const sent = chosen.filter((p) => fresh.some((f) => f.id === p.id));
    if (sent.length === 0) return { created: [], sent, mail };
    const inserted = await tx
      .insert(projectForwards)
      .values(sent.map((p) => ({ requestId, profileId: p.id, forwardedById: staffId, contactShared: consented.has(p.partner.id), noteToPro: input.noteToPro ?? null })))
      .returning();
    if (now.status === 'received') await tx.update(projectRequests).set({ status: 'forwarded' }).where(eq(projectRequests.id, requestId));
    await addEvent(tx, requestId, 'forwarded', staffId, fresh.length > 1 ? { key: 'historique.projet.transmise_plusieurs', vars: { nombre: fresh.length } } : { key: 'historique.projet.transmise_un' });
    await tx.insert(leadEvents).values(
      sent.map((p) => {
        const contactShared = consented.has(p.partner.id);
        return { leadId: row.r.leadId, type: contactShared ? ('transferred_to_partner' as const) : ('note' as const), actorId: staffId, meta: { kind: 'project_forwarded', partnerId: p.partner.id, partnerName: p.partner.name, profiles: [{ id: p.id, name: p.name }], contactShared } };
      }),
    );
    // Notification aux membres des structures destinataires
    const members = await tx.select({ userId: memberships.userId, organizationId: memberships.organizationId }).from(memberships).where(inArray(memberships.organizationId, sent.map((p) => p.organizationId)));
    const nt = await notifText(tx, 'projet_transmis');
    await notify(
      tx,
      members.map((m) => {
        const fw = inserted.find((x) => sent.find((p) => p.id === x.profileId)?.organizationId === m.organizationId)!;
        return { userId: m.userId, type: 'project.forwarded', title: nt.title, body: `${listLabels('rubriques', RUBRIC_NAMES)[row.r.rubric as Rubric]} · ${row.r.city}`, link: `/espace/pro/demandes/${fw.id}` };
      }),
    );
    await audit(tx, { actorId: staffId, action: 'project.forwarded', targetType: 'project_request', targetId: requestId, meta: { profileIds: sent.map((p) => p.id), consented: sent.filter((p) => consented.has(p.partner.id)).map((p) => p.id) } });
    return { created: inserted, sent, mail };
  });
  if (mail) await sendMail(mail);
  if (!sent.length) return created;
  // Emails aux propriétaires/administrateurs des structures (hors transaction)
  const admins = await db
    .select({ id: users.id, email: users.email, firstName: users.firstName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(inArray(memberships.organizationId, sent.map((p) => p.organizationId)), inArray(memberships.role, ['owner', 'admin']), eq(users.status, 'active')));
  for (const a of admins) {
    const link = `${env.WEB_URL}/espace/pro/demandes`;
    await sendMail({
      to: a.email,
      ...(await renderMail(db, 'project_forwarded', { firstName: a.firstName, rubric: listLabels('rubriques', RUBRIC_NAMES)[row.r.rubric as Rubric], city: row.r.city, link })),
      tag: 'project_forwarded',
      userId: a.id,
    });
  }
  return created;
}

/** Avancement donné par l'équipe. Terminé : le CRM passe à « Gagné » ; annulé : à « Perdu », avec un motif obligatoire (jamais montré au praticien). */
export async function setProjectStatus(db: Db, staffId: string, requestId: string, status: 'in_progress' | 'completed' | 'cancelled', note?: string, lostReason?: string) {
  await db.transaction(async (tx) => {
    // Même verrou que le devis, la transmission, le changement d'étape du CRM et l'annulation par le praticien (R1)
    const { lead, request } = await lockProject(tx, requestId);
    if (isClosed(request.status)) throw AppError.badRequest('CLOSED', 'Cette demande est déjà clôturée.');
    const reason = status === 'cancelled' ? await closingReason(tx, lostReason) : undefined;
    await tx.update(projectRequests).set({ status, completedAt: status === 'completed' ? new Date() : null }).where(eq(projectRequests.id, requestId));
    await announceStatus(tx, lead, requestId, status, staffId, note);
    if (status !== 'in_progress') await moveLead(tx, lead, status === 'completed' ? 'won' : 'lost', { actorId: staffId, body: note ?? null, ...(reason ? { reason } : {}), meta: { kind: `project_${status}`, requestId } });
    await audit(tx, { actorId: staffId, action: 'project.status', targetType: 'project_request', targetId: requestId, meta: { status, ...(reason ? { lostReason: reason.key } : {}) } });
  });
}

export async function adminListProfiles(db: Db, status: string | undefined, page: number, perPage: number) {
  const cond = status ? eq(proProfiles.status, status as 'pending') : undefined;
  const rows = await db
    .select({ p: proProfiles, name: organizations.name, verificationStatus: organizations.verificationStatus })
    .from(proProfiles)
    .innerJoin(organizations, eq(organizations.id, proProfiles.organizationId))
    .where(cond)
    .orderBy(desc(proProfiles.submittedAt), desc(proProfiles.createdAt))
    .limit(perPage)
    .offset((page - 1) * perPage);
  const [{ total }] = (await db.select({ total: count() }).from(proProfiles).where(cond)) as [{ total: number }];
  const photos = await photosFor(db, rows.map((r) => r.p.id), true);
  return { items: rows.map((r) => ({ ...r.p, organizationName: r.name, verified: r.verificationStatus === 'approved', photos: photos.get(r.p.id) ?? [] })), total, page, perPage };
}

type ProfileDecision = { decision: 'approve' | 'reject' | 'suspend'; reason?: string | undefined; updatedAt?: Date | undefined };

export const moderateProfile = (db: Db, staffId: string, profileId: string, input: ProfileDecision) => db.transaction((tx) => moderateProfileTx(tx, staffId, profileId, input));

async function moderateProfileTx(db: DbOrTx, staffId: string, profileId: string, { decision, reason, updatedAt }: ProfileDecision) {
  const [p] = await db.select().from(proProfiles).where(eq(proProfiles.id, profileId)).for('update');
  if (!p) throw AppError.notFound('Fiche introuvable.');
  if (updatedAt && updatedAt.getTime() !== p.updatedAt.getTime()) throw AppError.conflict('PROFILE_CHANGED', 'Le professionnel a modifié sa fiche ou ses photos depuis leur affichage : rechargez-la avant de décider.');
  const set =
    decision === 'approve'
      ? { status: 'published' as const, publishedAt: p.publishedAt ?? new Date(), rejectionReason: null }
      : { status: decision === 'reject' ? ('rejected' as const) : ('suspended' as const), rejectionReason: reason ?? null };
  const [updated] = await db.update(proProfiles).set(set).where(eq(proProfiles.id, p.id)).returning();
  await audit(db, { actorId: staffId, action: `pro_profile.${decision}`, targetType: 'pro_profile', targetId: p.id, meta: reason ? { reason } : {} });
  const owners = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.organizationId, p.organizationId), inArray(memberships.role, ['owner', 'admin'])));
  const nt = await notifText(db, `fiche_pro_${decision}`);
  await notify(db, owners.map((o) => ({ userId: o.userId, type: 'pro_profile.moderated', title: nt.title, body: reason ?? undefined, link: '/espace/pro' })));
  return updated!;
}

// ================================================================ Galerie d'inspiration

function publicInspiration(i: typeof inspirations.$inferSelect) {
  return {
    id: i.id,
    isExample: i.isExample,
    slug: i.slug,
    rubric: i.rubric,
    title: i.title,
    description: i.description,
    tags: i.tags,
    profileId: i.profileId,
    /** Vraie photo seulement ; sinon null, et le site écrit « Photo à venir ». */
    image: i.storageKey && estVraiePhoto(i.origine) ? photoUrls(i.storageKey) : null,
    width: i.width,
    height: i.height,
    publishedAt: i.publishedAt,
  };
}

export async function listInspirations(db: Db, f: { rubric?: Rubric | undefined; tag?: string[] | undefined; page: number; perPage: number }) {
  const where: SQL[] = [eq(inspirations.status, 'published')];
  if (f.rubric) where.push(eq(inspirations.rubric, f.rubric));
  if (f.tag?.length) where.push(...(await tagFilterConditions(db, 'inspiration', f.tag, sql`${inspirations.id}`)));
  const cond = and(...where);
  const [{ total }] = (await db.select({ total: count() }).from(inspirations).where(cond)) as [{ total: number }];
  const rows = await db.select().from(inspirations).where(cond).orderBy(asc(inspirations.position), desc(inspirations.publishedAt)).limit(f.perPage).offset((f.page - 1) * f.perPage);
  const chips = await tagsOf(db, 'inspiration', rows.map((r) => r.id));
  return { items: rows.map((r) => ({ ...publicInspiration(r), tagItems: chips.get(r.id) ?? [] })), total, page: f.page, perPage: f.perPage };
}

export async function getInspiration(db: Db, slug: string) {
  const [row] = await db.select().from(inspirations).where(and(eq(inspirations.slug, slug), eq(inspirations.status, 'published')));
  if (!row) throw AppError.notFound('Inspiration introuvable.');
  let pro: { slug: string; name: string } | null = null;
  if (row.profileId) {
    const [p] = await db.select({ slug: proProfiles.slug, name: organizations.name, status: proProfiles.status }).from(proProfiles).innerJoin(organizations, eq(organizations.id, proProfiles.organizationId)).where(eq(proProfiles.id, row.profileId));
    if (p && p.status === 'published') pro = { slug: p.slug, name: p.name };
  }
  return { ...publicInspiration(row), tagItems: await tagsOfOne(db, 'inspiration', row.id), pro };
}

export async function adminListInspirations(db: Db) {
  const rows = await db.select().from(inspirations).orderBy(asc(inspirations.position), desc(inspirations.createdAt)).limit(500);
  return rows.map((i) => ({ ...publicInspiration(i), image: i.storageKey ? photoUrls(i.storageKey) : null, origine: i.origine, status: i.status, position: i.position }));
}

export async function createInspiration(db: Db, staffId: string, input: { rubric: Rubric; title: string; description: string; tags: string[]; profileId?: string | undefined; position: number }) {
  return db.transaction(async (tx) => {
    const chosen = await resolveStaffTags(tx, 'inspiration', input.tags, 'space', staffId);
    const [row] = await tx
      .insert(inspirations)
      .values({ ...input, tags: chosen.map((t) => t.slug), profileId: input.profileId ?? null, slug: `${slugify(input.title, 60)}-${randomUUID().slice(0, 6)}`, createdById: staffId })
      .returning();
    await setContentTags(tx, 'inspiration', row!.id, { manual: chosen });
    await audit(tx, { actorId: staffId, action: 'inspiration.created', targetType: 'inspiration', targetId: row!.id });
    return row!;
  });
}

export async function updateInspiration(db: Db, staffId: string, id: string, data: Record<string, unknown>) {
  const [cur] = await db.select().from(inspirations).where(eq(inspirations.id, id));
  if (!cur) throw AppError.notFound('Inspiration introuvable.');
  if (data.status === 'published' && !cur.storageKey) throw AppError.badRequest('NO_IMAGE', 'Ajoutez une image avant de publier.');
  return db.transaction(async (tx) => {
    const chosen = Array.isArray(data.tags) ? await resolveStaffTags(tx, 'inspiration', data.tags as string[], 'space', staffId) : undefined;
    const set = { ...data, ...(chosen ? { tags: chosen.map((t) => t.slug) } : {}), ...(data.status === 'published' && !cur.publishedAt ? { publishedAt: new Date() } : {}) };
    const [row] = await tx.update(inspirations).set(set).where(eq(inspirations.id, id)).returning();
    if (chosen) await setContentTags(tx, 'inspiration', id, { manual: chosen });
    await audit(tx, { actorId: staffId, action: 'inspiration.updated', targetType: 'inspiration', targetId: id, meta: { fields: Object.keys(data) } });
    return row!;
  });
}

export async function setInspirationImage(db: Db, staffId: string, id: string, buffer: Buffer) {
  const [cur] = await db.select().from(inspirations).where(eq(inspirations.id, id));
  if (!cur) throw AppError.notFound('Inspiration introuvable.');
  const img = await processImage(buffer);
  const key = `inspirations/${id}/${randomUUID()}`;
  await storage.put('public', `${key}-lg.webp`, img.large, 'image/webp');
  await storage.put('public', `${key}-sm.webp`, img.small, 'image/webp');
  if (cur.storageKey) {
    await storage.delete('public', `${cur.storageKey}-lg.webp`);
    await storage.delete('public', `${cur.storageKey}-sm.webp`);
  }
  const [row] = await db.update(inspirations).set({ storageKey: key, width: img.width, height: img.height, origine: 'photo' }).where(eq(inspirations.id, id)).returning();
  await audit(db, { actorId: staffId, action: 'inspiration.image', targetType: 'inspiration', targetId: id });
  return publicInspiration(row!);
}

export async function deleteInspiration(db: Db, staffId: string, id: string) {
  const [row] = await db.delete(inspirations).where(eq(inspirations.id, id)).returning();
  if (!row) throw AppError.notFound('Inspiration introuvable.');
  if (row.storageKey) {
    await storage.delete('public', `${row.storageKey}-lg.webp`);
    await storage.delete('public', `${row.storageKey}-sm.webp`);
  }
  await audit(db, { actorId: staffId, action: 'inspiration.deleted', targetType: 'inspiration', targetId: id });
}
