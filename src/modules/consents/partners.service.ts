import { asc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import { leadConsents, organizations, partners } from '../../db/schema.js';
import { structureName } from '../../shared/validation/noms.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { LEAD_RUBRICS } from '../leads/leads.schema.js';
import { everAccepted, shownName } from './consents.service.js';

/** Partenaires proposés dans les formulaires (A06-1). Jamais supprimés : les accords les citent ; `active: false` les retire. */
const fields = {
  name: structureName,
  organizationId: z.uuid().nullable(),
  rubrics: z.array(z.enum(LEAD_RUBRICS)).max(13),
  active: z.boolean(),
};
export const createPartnerSchema = z.strictObject({ ...fields, organizationId: fields.organizationId.default(null), active: fields.active.default(true) });
export const updatePartnerSchema = z.strictObject(fields).partial().refine((v) => Object.keys(v).length > 0, { message: 'Aucune modification.' });

export async function listPartners(db: Db) {
  const rows = await db.select({ p: partners, organizationName: organizations.name }).from(partners).leftJoin(organizations, eq(organizations.id, partners.organizationId)).orderBy(asc(partners.name));
  const n = await db.select({ id: leadConsents.partnerId, active: sql<number>`count(*) filter (where ${leadConsents.withdrawnAt} is null)::int` }).from(leadConsents).groupBy(leadConsents.partnerId);
  // `accepted` : au moins un accord, même retiré ; nom et structure ne se modifient plus
  const out = [];
  for (const { p, organizationName } of rows) {
    const c = n.find((x) => x.id === p.id);
    // `shownName` : nom que le client lit, structure comprise (W1)
    out.push({ ...p, organizationName, shownName: await shownName(db, p), activeConsents: c?.active ?? 0, accepted: Boolean(c) });
  }
  return out;
}

/** Structure à lier à un partenaire : nom et ville seulement, le droit commercial n'ouvre pas la fiche des structures. */
export const partnerOrganizationsQuery = z.object({ q: z.string().trim().min(2).max(100) });
export async function searchPartnerOrganizations(db: Db, q: string) {
  const like = `%${likeEscape(q)}%`;
  return db.select({ id: organizations.id, name: organizations.name, city: organizations.city }).from(organizations).where(or(ilike(organizations.name, like), ilike(organizations.city, like))).orderBy(asc(organizations.name), asc(organizations.id)).limit(20);
}

/**
 * Création (`id` nul) ou modification. Dès qu'un client a accepté ce partenaire, son nom et sa structure ne changent plus : l'accord vaut pour
 * l'entité montrée (U1). Autre nom, autre structure : un nouveau partenaire. Verrou exclusif : un accord donné au même instant est vu ici, ou
 * voit le changement et fait relire le client.
 */
export async function savePartner(db: Db, id: string | null, input: z.infer<typeof updatePartnerSchema>, actorId: string) {
  if (input.organizationId) {
    const [org] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, input.organizationId));
    if (!org) throw AppError.badRequest('UNKNOWN_ORGANIZATION', 'Structure introuvable.');
  }
  return db.transaction(async (tx) => {
    const [before] = id ? await tx.select().from(partners).where(eq(partners.id, id)).for('update') : [];
    if (id && !before) throw AppError.notFound('Partenaire introuvable.');
    const moved = before && ((input.name !== undefined && input.name !== before.name) || (input.organizationId !== undefined && input.organizationId !== before.organizationId));
    if (moved && (await everAccepted(tx, before.id))) throw AppError.conflict('PARTNER_ACCEPTED', 'Un client a déjà accepté ce partenaire : son nom et sa structure ne changent plus. Créez un autre partenaire et désactivez celui-ci.');
    const values = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<typeof partners.$inferInsert>;
    const saved = await tx.transaction(async (sp) => (id ? sp.update(partners).set(values).where(eq(partners.id, id)).returning() : sp.insert(partners).values(values as typeof partners.$inferInsert).returning())).catch((e: unknown) => {
      const pg = (e as { cause?: { code?: string; constraint?: string } }).cause ?? (e as { code?: string; constraint?: string });
      if (pg.code === '23505' && pg.constraint === 'partners_organization_active_uq') throw AppError.conflict('ORGANIZATION_HAS_PARTNER', 'Cette structure a déjà un partenaire actif : désactivez-le d’abord.');
      if (pg.code === '23505') throw AppError.conflict('PARTNER_EXISTS', 'Ce partenaire existe déjà.');
      throw e;
    });
    await audit(tx, { actorId, action: id ? 'partner.updated' : 'partner.created', targetType: 'partner', targetId: saved[0]!.id, meta: { before: before ?? null, after: input } });
    return saved[0]!;
  });
}
