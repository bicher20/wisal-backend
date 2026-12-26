import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { leads } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { check, PLATFORM } from '../authz/authz.service.js';

/** Pièces d'une demande de financement : le demandeur, ou l'équipe Wisal autorisée sur la demande. */
export async function assertLeadDocAccess(db: Db, leadId: string, userId: string) {
  const [lead] = await db.select({ id: leads.id, requesterId: leads.requesterId, rubric: leads.rubric, closedAt: leads.closedAt }).from(leads).where(eq(leads.id, leadId));
  if (!lead || lead.rubric !== 'finance') throw AppError.notFound('Demande introuvable.');
  if (lead.requesterId === userId) return lead;
  if ((await check(userId, 'can_manage_leads', PLATFORM)) || (await check(userId, 'can_manage', `lead:${lead.id}`))) return lead;
  throw AppError.forbidden();
}
