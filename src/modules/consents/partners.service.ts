import { asc, count, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import { leadConsents, organizations, partners } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { LEAD_RUBRICS } from '../leads/leads.schema.js';

/** Partenaires proposés dans les formulaires (A06-1). Jamais supprimés : les accords les citent ; `active: false` les retire. */
const fields = {
  name: z.string().trim().min(2).max(160),
  organizationId: z.uuid().nullable(),
  rubrics: z.array(z.enum(LEAD_RUBRICS)).max(13),
  active: z.boolean(),
};
export const createPartnerSchema = z.strictObject({ ...fields, organizationId: fields.organizationId.default(null), active: fields.active.default(true) });
export const updatePartnerSchema = z.strictObject(fields).partial().refine((v) => Object.keys(v).length > 0, { message: 'Aucune modification.' });

export async function listPartners(db: Db) {
  const rows = await db.select({ p: partners, organizationName: organizations.name }).from(partners).leftJoin(organizations, eq(organizations.id, partners.organizationId)).orderBy(asc(partners.name));
  const n = await db.select({ id: leadConsents.partnerId, n: count() }).from(leadConsents).where(isNull(leadConsents.withdrawnAt)).groupBy(leadConsents.partnerId);
  return rows.map(({ p, organizationName }) => ({ ...p, organizationName, activeConsents: n.find((x) => x.id === p.id)?.n ?? 0 }));
}

/** Création (`id` nul) ou modification. Renommer corrige une faute : les accords gardent le nom montré. Une autre entité est un autre partenaire. */
export async function savePartner(db: Db, id: string | null, input: z.infer<typeof updatePartnerSchema>, actorId: string) {
  if (input.organizationId) {
    const [org] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, input.organizationId));
    if (!org) throw AppError.badRequest('UNKNOWN_ORGANIZATION', 'Structure introuvable.');
  }
  return db.transaction(async (tx) => {
    const [before] = id ? await tx.select().from(partners).where(eq(partners.id, id)).for('update') : [];
    if (id && !before) throw AppError.notFound('Partenaire introuvable.');
    const values = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<typeof partners.$inferInsert>;
    const saved = await tx.transaction(async (sp) => (id ? sp.update(partners).set(values).where(eq(partners.id, id)).returning() : sp.insert(partners).values(values as typeof partners.$inferInsert).returning())).catch((e: unknown) => {
      if (((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === '23505') throw AppError.conflict('PARTNER_EXISTS', 'Ce partenaire existe déjà.');
      throw e;
    });
    await audit(tx, { actorId, action: id ? 'partner.updated' : 'partner.created', targetType: 'partner', targetId: saved[0]!.id, meta: { before: before ?? null, after: input } });
    return saved[0]!;
  });
}
