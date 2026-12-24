/**
 * Career — supervision par l'équipe Wisal (droit OpenFGA `can_supervise_career`) : déverrouillages de CV (crédits dépensés)
 * et membres « recruteur » nommés par les structures. Lecture directe des tables métier (plus de lecture du journal d'audit).
 * Minimisation : pour le candidat, nom, métier et ville seulement (ni email, ni téléphone, ni CV).
 */
import { likeEscape } from '../search/search.sql.js';
import { and, count, desc, eq, ilike, or, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../../db/client.js';
import { candidateProfiles, cvUnlocks, organizationRecruiters, organizations, users } from '../../db/schema.js';

const likeOf = (q: string) => `%${likeEscape(q)}%`;

export type CareerAdminQuery = { q?: string | undefined; organizationId?: string | undefined; page: number; pageSize: number };

export async function listCvUnlocks(db: Db, q: CareerAdminQuery) {
  const recruiter = alias(users, 'recruiter');
  const candidate = alias(users, 'candidate');
  const conds: (SQL | undefined)[] = [q.organizationId ? eq(cvUnlocks.organizationId, q.organizationId) : undefined];
  if (q.q) {
    const like = likeOf(q.q);
    conds.push(or(ilike(recruiter.email, like), ilike(recruiter.lastName, like), ilike(candidate.lastName, like), ilike(organizations.name, like)));
  }
  const where = and(...conds);
  const from = () =>
    db
      .select({
        id: cvUnlocks.id,
        createdAt: cvUnlocks.createdAt,
        creditsSpent: cvUnlocks.creditsSpent,
        recruiterId: recruiter.id,
        recruiterFirst: recruiter.firstName,
        recruiterLast: recruiter.lastName,
        recruiterEmail: recruiter.email,
        recruiterType: recruiter.accountType,
        orgId: organizations.id,
        orgName: organizations.name,
        candidateId: candidate.id,
        candidateFirst: candidate.firstName,
        candidateLast: candidate.lastName,
        profession: candidateProfiles.profession,
        city: candidateProfiles.city,
      })
      .from(cvUnlocks)
      .innerJoin(recruiter, eq(recruiter.id, cvUnlocks.recruiterId))
      .innerJoin(candidate, eq(candidate.id, cvUnlocks.candidateId))
      .leftJoin(organizations, eq(organizations.id, cvUnlocks.organizationId))
      .leftJoin(candidateProfiles, eq(candidateProfiles.userId, cvUnlocks.candidateId));
  const rows = await from().where(where).orderBy(desc(cvUnlocks.createdAt), desc(cvUnlocks.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
  const [agg] = await db
    .select({ total: count() })
    .from(cvUnlocks)
    .innerJoin(recruiter, eq(recruiter.id, cvUnlocks.recruiterId))
    .innerJoin(candidate, eq(candidate.id, cvUnlocks.candidateId))
    .leftJoin(organizations, eq(organizations.id, cvUnlocks.organizationId))
    .where(where);
  return {
    items: rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      creditsSpent: r.creditsSpent,
      recruiter: { id: r.recruiterId, name: `${r.recruiterFirst} ${r.recruiterLast}`, email: r.recruiterEmail, accountType: r.recruiterType },
      organization: r.orgId ? { id: r.orgId, name: r.orgName } : null,
      candidate: { id: r.candidateId, name: `${r.candidateFirst} ${r.candidateLast.slice(0, 1)}.`, profession: r.profession, city: r.city },
    })),
    total: agg?.total ?? 0,
    page: q.page,
    pageSize: q.pageSize,
  };
}

export async function listRecruiters(db: Db, q: CareerAdminQuery) {
  const member = alias(users, 'member');
  const granter = alias(users, 'granter');
  const conds: (SQL | undefined)[] = [q.organizationId ? eq(organizationRecruiters.organizationId, q.organizationId) : undefined];
  if (q.q) {
    const like = likeOf(q.q);
    conds.push(or(ilike(member.email, like), ilike(member.lastName, like), ilike(organizations.name, like)));
  }
  const where = and(...conds);
  const rows = await db
    .select({
      organizationId: organizations.id,
      organizationName: organizations.name,
      organizationType: organizations.type,
      userId: member.id,
      first: member.firstName,
      last: member.lastName,
      email: member.email,
      granterFirst: granter.firstName,
      granterLast: granter.lastName,
      createdAt: organizationRecruiters.createdAt,
    })
    .from(organizationRecruiters)
    .innerJoin(organizations, eq(organizations.id, organizationRecruiters.organizationId))
    .innerJoin(member, eq(member.id, organizationRecruiters.userId))
    .leftJoin(granter, eq(granter.id, organizationRecruiters.grantedById))
    .where(where)
    .orderBy(desc(organizationRecruiters.createdAt), organizationRecruiters.userId)
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  const [agg] = await db
    .select({ total: count() })
    .from(organizationRecruiters)
    .innerJoin(organizations, eq(organizations.id, organizationRecruiters.organizationId))
    .innerJoin(member, eq(member.id, organizationRecruiters.userId))
    .where(where);
  return {
    items: rows.map((r) => ({
      organization: { id: r.organizationId, name: r.organizationName, type: r.organizationType },
      user: { id: r.userId, name: `${r.first} ${r.last}`, email: r.email },
      grantedBy: r.granterFirst ? `${r.granterFirst} ${r.granterLast}` : null,
      createdAt: r.createdAt,
    })),
    total: agg?.total ?? 0,
    page: q.page,
    pageSize: q.pageSize,
  };
}
