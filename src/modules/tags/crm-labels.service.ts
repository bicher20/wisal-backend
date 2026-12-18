/** Étiquettes internes du CRM (leads et organisations) : équipe seulement, jamais servies par une route publique. */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { crmLabelLinks, crmLabels, leads, organizations } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';

export type CrmLabelTarget = 'lead' | 'organization';
export type CrmLabelChip = { id: string; name: string; color: string };
const COL = { lead: crmLabelLinks.leadId, organization: crmLabelLinks.organizationId } as const;

export async function listLabels(db: Db, includeArchived = false) {
  return db
    .select({ id: crmLabels.id, name: crmLabels.name, color: crmLabels.color, archived: crmLabels.archived, sortOrder: crmLabels.sortOrder, usage: sql<number>`(select count(*)::int from crm_label_links l where l.label_id = ${crmLabels.id})` })
    .from(crmLabels)
    .where(includeArchived ? undefined : eq(crmLabels.archived, false))
    .orderBy(asc(crmLabels.sortOrder), asc(crmLabels.name));
}

export async function createLabel(db: Db, input: { name: string; color: (typeof crmLabels.$inferInsert)['color'] }, actorId: string) {
  const [dup] = await db.select({ id: crmLabels.id }).from(crmLabels).where(sql`lower(${crmLabels.name}) = lower(${input.name})`);
  if (dup) throw AppError.conflict('LABEL_EXISTS', 'Cette étiquette existe déjà.');
  const [l] = await db.insert(crmLabels).values(input).returning();
  await audit(db, { actorId, action: 'crm_label.created', targetType: 'crm_label', targetId: l!.id, meta: { name: input.name } });
  return l!;
}

export async function updateLabel(db: Db, id: string, input: Partial<typeof crmLabels.$inferInsert>, actorId: string) {
  if (input.name) {
    const [dup] = await db.select({ id: crmLabels.id }).from(crmLabels).where(and(sql`lower(${crmLabels.name}) = lower(${input.name})`, sql`${crmLabels.id} <> ${id}`));
    if (dup) throw AppError.conflict('LABEL_EXISTS', 'Cette étiquette existe déjà.');
  }
  const [l] = await db.update(crmLabels).set(input).where(eq(crmLabels.id, id)).returning();
  if (!l) throw AppError.notFound('Étiquette introuvable.');
  await audit(db, { actorId, action: 'crm_label.updated', targetType: 'crm_label', targetId: id, meta: input });
  return l;
}

export async function deleteLabel(db: Db, id: string, actorId: string) {
  const [l] = await db.delete(crmLabels).where(eq(crmLabels.id, id)).returning({ id: crmLabels.id });
  if (!l) throw AppError.notFound('Étiquette introuvable.');
  await audit(db, { actorId, action: 'crm_label.deleted', targetType: 'crm_label', targetId: id });
}

export async function labelsOf(db: DbOrTx, target: CrmLabelTarget, ids: string[]): Promise<Map<string, CrmLabelChip[]>> {
  const out = new Map<string, CrmLabelChip[]>();
  if (!ids.length) return out;
  const col = COL[target];
  const rows = await db
    .select({ id: col, labelId: crmLabels.id, name: crmLabels.name, color: crmLabels.color })
    .from(crmLabelLinks)
    .innerJoin(crmLabels, eq(crmLabels.id, crmLabelLinks.labelId))
    .where(inArray(col, ids))
    .orderBy(asc(crmLabels.sortOrder), asc(crmLabels.name));
  for (const r of rows) if (r.id) out.set(r.id, [...(out.get(r.id) ?? []), { id: r.labelId, name: r.name, color: r.color }]);
  return out;
}

/** Remplace les étiquettes d'un lead ou d'une organisation (étiquettes actives uniquement). */
export async function assignLabels(db: Db, target: CrmLabelTarget, id: string, labelIds: string[], actorId: string) {
  const table = target === 'lead' ? leads : organizations;
  const [exists] = await db.select({ id: table.id }).from(table).where(eq(table.id, id));
  if (!exists) throw AppError.notFound(target === 'lead' ? 'Demande introuvable.' : 'Organisation introuvable.');
  if (labelIds.length) {
    const ok = await db.select({ id: crmLabels.id }).from(crmLabels).where(and(inArray(crmLabels.id, labelIds), eq(crmLabels.archived, false)));
    if (ok.length !== labelIds.length) throw AppError.badRequest('UNKNOWN_LABEL', 'Étiquette inconnue ou archivée.');
  }
  const col = COL[target];
  await db.transaction(async (tx) => {
    await tx.delete(crmLabelLinks).where(and(eq(col, id), labelIds.length ? sql`${crmLabelLinks.labelId} not in (${sql.join(labelIds.map((l) => sql`${l}::uuid`), sql`, `)})` : undefined));
    for (const labelId of labelIds) await tx.insert(crmLabelLinks).values({ labelId, [target === 'lead' ? 'leadId' : 'organizationId']: id, createdById: actorId }).onConflictDoNothing();
    await audit(tx, { actorId, action: 'crm_label.assigned', targetType: target, targetId: id, meta: { labelIds } });
  });
  return (await labelsOf(db, target, [id])).get(id) ?? [];
}

/** Condition « porte l'étiquette » pour la liste des leads. */
export const leadHasLabel = (labelId: string) => sql`exists (select 1 from crm_label_links cl where cl.lead_id = ${leads.id} and cl.label_id = ${labelId}::uuid)`;
