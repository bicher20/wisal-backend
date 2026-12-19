/**
 * Correspondance CV ↔ offres (#52, 19/12/2026), simple et explicable, sans IA externe.
 *
 * Critères, dans l'ordre du tri (benchmark : LinkedIn « X compétences sur Y », Indeed « correspondance » par critères) :
 *  1. tags communs (vocabulaire commun de l'admin : spécialités, compétences, usages cliniques) ;
 *  2. ville (ville du candidat ou villes où il accepte de travailler) ;
 *  3. niveau d'expérience demandé par l'offre ;
 *  4. métier (catégorie de l'offre = métier du profil) ; puis le plus récent.
 * Un résultat doit partager au moins un tag OU le métier. Chaque critère rempli est renvoyé pour être affiché.
 *
 * Visibilité : côté recruteur, seuls les profils « visibles dans la CVthèque » (`searchable`) de comptes actifs, en
 * version anonyme (mêmes règles que la CVthèque : coordonnées seulement après déblocage) ; côté candidat, ses propres
 * données et les offres publiées non expirées auxquelles il n'a pas encore postulé.
 */
import { and, desc, eq, gt, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { candidateProfiles, cvUnlocks, jobApplications, listings, organizations, tagLinks, users, type Listing } from '../../db/schema.js';
import { photosFor, publicCard } from '../listings/listings.service.js';
import { tagsOf, type TagChip } from '../tags/tags.service.js';
import { anonymousProfile, assertCanManageApplications } from './career.service.js';

export type MatchReasons = {
  /** Tags communs (libellés), et nombre de tags de l'offre (pour « 3 sur 5 »). */
  commonTags: TagChip[];
  jobTagCount: number;
  sameCity: boolean;
  experience: boolean;
  profession: boolean;
};

const MAX = 20;
const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

function reasons(job: Listing, jobTags: TagChip[], cand: { profession: string; city: string; mobilityCities: string[]; experienceLevel: string }, candTags: TagChip[]): MatchReasons {
  const jobSlugs = new Set(jobTags.map((t) => t.slug));
  const wantedLevel = (job.details as { experienceLevel?: string } | null)?.experienceLevel;
  return {
    commonTags: candTags.filter((t) => jobSlugs.has(t.slug)),
    jobTagCount: jobTags.length,
    sameCity: norm(job.city) === norm(cand.city) || cand.mobilityCities.some((c) => norm(c) === norm(job.city)),
    experience: !!wantedLevel && wantedLevel === cand.experienceLevel,
    profession: job.category === cand.profession,
  };
}

/** Ordre : tags communs, puis ville, expérience, métier (le tri est stable : l'ordre d'entrée départage). */
const byMatch = (a: MatchReasons, b: MatchReasons) =>
  b.commonTags.length - a.commonTags.length || Number(b.sameCity) - Number(a.sameCity) || Number(b.experience) - Number(a.experience) || Number(b.profession) - Number(a.profession);

const relevant = (m: MatchReasons) => m.commonTags.length > 0 || m.profession;

/** Recruteur : profils de la CVthèque correspondant à une de ses offres (fiche offre, « Profils correspondants »). */
export async function matchingCandidates(db: Db, job: Listing, recruiterId: string) {
  await assertCanManageApplications(db, job, recruiterId);
  const jobTags = (await tagsOf(db, 'listing', [job.id])).get(job.id) ?? [];
  const jobTagIds = sql`(select tag_id from ${tagLinks} where ${tagLinks.listingId} = ${job.id})`;
  const rows = await db
    .select({ p: candidateProfiles })
    .from(candidateProfiles)
    .innerJoin(users, eq(users.id, candidateProfiles.userId))
    .where(
      and(
        eq(candidateProfiles.visibility, 'searchable'),
        eq(users.status, 'active'),
        isNull(users.deletionRequestedAt),
        ne(candidateProfiles.userId, recruiterId),
        ne(candidateProfiles.userId, job.ownerId),
        or(eq(candidateProfiles.profession, job.category), sql`exists (select 1 from ${tagLinks} tc where tc.candidate_id = ${candidateProfiles.userId} and tc.tag_id in ${jobTagIds})`),
      ),
    )
    .orderBy(desc(candidateProfiles.updatedAt))
    .limit(300);
  const ids = rows.map((r) => r.p.userId);
  const candTags = await tagsOf(db, 'candidate', ids);
  const scored = rows
    .map((r) => ({ p: r.p, match: reasons(job, jobTags, r.p, candTags.get(r.p.userId) ?? []) }))
    .filter((x) => relevant(x.match))
    .sort((a, b) => byMatch(a.match, b.match))
    .slice(0, MAX);
  const shown = scored.map((x) => x.p.userId);
  const unlocked = shown.length ? new Set((await db.select({ c: cvUnlocks.candidateId }).from(cvUnlocks).where(and(eq(cvUnlocks.recruiterId, recruiterId), inArray(cvUnlocks.candidateId, shown)))).map((r) => r.c)) : new Set<string>();
  return {
    jobTags,
    items: scored.map((x) => ({ ...anonymousProfile(x.p), tags: candTags.get(x.p.userId) ?? [], unlocked: unlocked.has(x.p.userId), match: x.match })),
  };
}

/** Candidat : « Offres pour vous » d'après son profil (tags, ville, expérience, métier). */
export async function jobsForCandidate(db: Db, candidateId: string) {
  const [p] = await db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, candidateId));
  if (!p) return { profile: false as const, items: [] };
  const candTags = (await tagsOf(db, 'candidate', [candidateId])).get(candidateId) ?? [];
  const candTagIds = sql`(select tag_id from ${tagLinks} where ${tagLinks.candidateId} = ${candidateId})`;
  const applied = db.select({ id: jobApplications.listingId }).from(jobApplications).where(eq(jobApplications.candidateId, candidateId));
  const rows = await db
    .select({ l: listings, orgName: organizations.name, orgVerified: organizations.verificationStatus })
    .from(listings)
    .leftJoin(organizations, eq(organizations.id, listings.organizationId))
    .where(
      and(
        eq(listings.rubric, 'career'),
        eq(listings.status, 'published'),
        or(isNull(listings.expiresAt), gt(listings.expiresAt, sql`now()`)),
        ne(listings.ownerId, candidateId),
        notInArray(listings.id, applied),
        or(eq(listings.category, p.profession), sql`exists (select 1 from ${tagLinks} tl where tl.listing_id = ${listings.id} and tl.tag_id in ${candTagIds})`),
      ),
    )
    .orderBy(desc(listings.publishedAt))
    .limit(300);
  const jobTags = await tagsOf(db, 'listing', rows.map((r) => r.l.id));
  const scored = rows
    .map((r) => ({ r, match: reasons(r.l, jobTags.get(r.l.id) ?? [], p, candTags) }))
    .filter((x) => relevant(x.match))
    .sort((a, b) => byMatch(a.match, b.match))
    .slice(0, MAX);
  const photos = await photosFor(db, scored.map((x) => x.r.l.id));
  return {
    profile: true as const,
    items: scored.map((x) => ({ ...publicCard({ ...x.r.l, orgName: x.r.orgName, orgVerified: x.r.orgVerified }, photos.get(x.r.l.id)), match: x.match })),
  };
}
