import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { organizations } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';

type Status = 'pending' | 'approved' | 'rejected';

export async function listForReview(db: Db, status: Status, limit: number, offset: number) {
  return db
    .select()
    .from(organizations)
    .where(eq(organizations.verificationStatus, status))
    .orderBy(desc(organizations.createdAt))
    .limit(limit)
    .offset(offset);
}

/** Décision de l'équipe Wisal (boutons Approuver / Refuser de l'admin). */
export async function decide(
  db: Db,
  input: { organizationId: string; decision: 'approve' | 'reject'; reason?: string | undefined; actorId: string; ip?: string | undefined },
) {
  return db.transaction(async (tx) => {
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, input.organizationId)).for('update');
    if (!org) throw AppError.notFound('Structure introuvable.');
    if (org.verificationStatus !== 'pending') {
      throw AppError.conflict('ALREADY_DECIDED', 'Cette structure a déjà été traitée.');
    }
    const approved = input.decision === 'approve';
    const [updated] = await tx
      .update(organizations)
      .set({
        verificationStatus: approved ? 'approved' : 'rejected',
        verifiedAt: new Date(),
        verifiedById: input.actorId,
        rejectionReason: approved ? null : (input.reason ?? null),
      })
      .where(and(eq(organizations.id, org.id), eq(organizations.verificationStatus, 'pending')))
      .returning();
    await audit(tx, {
      actorId: input.actorId,
      action: approved ? 'organization.approved' : 'organization.rejected',
      targetType: 'organization',
      targetId: org.id,
      meta: input.reason ? { reason: input.reason } : undefined,
      ip: input.ip,
    });
    return updated!;
  });
}
