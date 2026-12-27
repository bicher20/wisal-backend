import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { academyRegistrations, candidateProfiles, jobApplications, labOrders, listings, products, proProfiles, supplyOrders, users } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { myTrainingOrganizations } from '../academy/academy.service.js';
import { notHeld } from '../listings/listings.hold.js';
import { IMMO_PUBLISHERS, RECRUITER_TYPES, RESALE_PUBLISHERS } from './publication.js';

/**
 * Ce que le compte utilise vraiment et ce qu'il peut publier : l'espace du site montre d'abord ces entrées. Ce n'est pas un contrôle
 * d'accès (chaque route garde le sien) : une entrée absente ici reste proposée sous « Autres services ».
 * Des oui ou non seulement : ni nombre, ni titre, et rien d'une annonce en attente d'une décision de l'équipe.
 */
export async function accountUsages(db: Db, userId: string) {
  const [u] = await db.select({ kind: users.kind, accountType: users.accountType }).from(users).where(eq(users.id, userId));
  if (!u) throw AppError.unauthorized();
  const orgs = sql`(select m.organization_id from memberships m where m.user_id = ${userId})`;
  const { rows } = await db.execute<Record<'listings' | 'transfers' | 'resales' | 'career' | 'lab' | 'academy' | 'orders' | 'pro', boolean>>(sql`select
    exists(select 1 from ${listings} where ${and(eq(listings.ownerId, userId), eq(listings.rubric, 'immo'), notHeld)}) as listings,
    exists(select 1 from ${listings} where ${and(eq(listings.ownerId, userId), eq(listings.rubric, 'transfer'), notHeld)}) as transfers,
    exists(select 1 from ${products} where ${eq(products.sellerId, userId)}) as resales,
    (exists(select 1 from ${listings} where ${and(eq(listings.ownerId, userId), eq(listings.rubric, 'career'), notHeld)})
      or exists(select 1 from ${jobApplications} where ${eq(jobApplications.candidateId, userId)})
      or exists(select 1 from ${candidateProfiles} where ${eq(candidateProfiles.userId, userId)})
      or exists(select 1 from organization_recruiters r where r.user_id = ${userId})) as career,
    exists(select 1 from ${labOrders} where ${eq(labOrders.dentistId, userId)} or ${labOrders.labOrganizationId} in ${orgs}) as lab,
    exists(select 1 from ${academyRegistrations} where ${eq(academyRegistrations.userId, userId)}) as academy,
    exists(select 1 from ${supplyOrders} where ${eq(supplyOrders.userId, userId)}) as orders,
    exists(select 1 from ${proProfiles} where ${proProfiles.organizationId} in ${orgs}) as pro`);
  const a = rows[0]!;
  const training = (await myTrainingOrganizations(db, userId)).length > 0;
  const staff = u.kind === 'staff';
  const may = (types: ReadonlySet<string>) => staff || types.has(u.accountType);
  return {
    activity: { listings: a.listings, transfers: a.transfers, resales: a.resales, career: a.career, lab: a.lab, academy: a.academy || training, orders: a.orders, pro: a.pro },
    // La revente garde la règle de sa route : praticien, sans exception pour l'équipe
    canPublish: { listing: may(IMMO_PUBLISHERS), resale: RESALE_PUBLISHERS.has(u.accountType), job: may(RECRUITER_TYPES), course: training || staff },
  };
}
