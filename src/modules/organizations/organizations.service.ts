import { and, count, desc, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { organizations } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { followRename, lockPartnersOf } from '../consents/consents.service.js';
import { verifiedIdentities } from './organizations.identity.js';

type Status = 'pending' | 'approved' | 'rejected';

type OrgType = (typeof organizations.$inferSelect)['type'];

/** File de vérification : page demandée et nombre total (filtre facultatif par type de structure). */
export async function listForReview(db: Db, status: Status, limit: number, offset: number, type?: OrgType) {
  const where = and(eq(organizations.verificationStatus, status), type ? eq(organizations.type, type) : undefined);
  const items = await db.select().from(organizations).where(where).orderBy(desc(organizations.createdAt), desc(organizations.id)).limit(limit).offset(offset);
  const [agg] = await db.select({ total: count() }).from(organizations).where(where);
  // `previous` : identité vérifiée avant le changement qui a relancé la vérification (H1)
  const before = status === 'pending' ? await verifiedIdentities(db, 'organizationId', items.map((o) => ({ id: o.id, decidedAt: o.verifiedAt }))) : new Map();
  return { items: items.map((o) => ({ ...o, previous: before.get(o.id) ?? null })), total: agg?.total ?? 0 };
}

/** Décision de l'équipe Wisal (boutons Approuver / Refuser de l'admin). */
export async function decide(
  db: Db,
  input: { organizationId: string; decision: 'approve' | 'reject'; reason?: string | undefined; updatedAt?: Date | undefined; actorId: string; ip?: string | undefined },
) {
  return db.transaction(async (tx) => {
    await lockPartnersOf(tx, input.organizationId);
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, input.organizationId)).for('update');
    if (!org) throw AppError.notFound('Structure introuvable.');
    if (org.verificationStatus !== 'pending') {
      throw AppError.conflict('ALREADY_DECIDED', 'Cette structure a déjà été traitée.');
    }
    if (input.updatedAt && input.updatedAt.getTime() !== org.updatedAt.getTime()) throw AppError.conflict('ORGANIZATION_CHANGED', 'Cette structure a changé depuis l’affichage : relisez-la avant de décider.');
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
    if (approved) {
      const last = (await verifiedIdentities(tx, 'organizationId', [{ id: org.id, decidedAt: org.verifiedAt }])).get(org.id);
      await followRename(tx, org.id, input.actorId, last?.name ? { name: last.name, city: last.city ?? null } : undefined);
    }
    return updated!;
  });
}
