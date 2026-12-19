import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../../config/env.js';
import type { Db } from '../../db/client.js';
import { savedSearches, users } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { escape, layout } from '../../shared/email/templates.js';
import { AppError } from '../../shared/utils/AppError.js';
import { searchListings } from '../listings/listings.service.js';
import { refineGeo, toGeoFilters } from '../geo/geo.schema.js';
import { searchImmoFields } from '../immo/immo.schema.js';
import { searchTransferQuery } from '../transfer/transfer.schema.js';
import { searchJobsQuery } from '../career/career.schema.js';
import { fmt } from '../../shared/utils/message.js';

type AlertRubric = 'immo' | 'transfer' | 'career';
/** Lien public d'une annonce selon la rubrique. */
const publicPath = (rubric: AlertRubric, slug: string) => (rubric === 'career' ? `/career/${slug}` : `/${rubric}/annonce/${slug}`);

export const MAX_ALERTS = 20;

/** Les filtres d'une alerte sont ceux de la recherche de la rubrique (mêmes schémas, sans pagination). */
export function parseFilters(rubric: AlertRubric, filters: unknown) {
  const omit = { page: true, perPage: true, sort: true } as const;
  if (rubric === 'career') return searchJobsQuery.omit(omit).parse(filters ?? {});
  return rubric === 'immo' ? searchImmoFields.omit({ ...omit, seed: true }).superRefine(refineGeo).parse(filters ?? {}) : searchTransferQuery.omit(omit).parse(filters ?? {});
}

export async function createAlert(db: Db, userId: string, input: { rubric: AlertRubric; name: string; filters: unknown; frequency: 'daily' | 'weekly' }) {
  const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(savedSearches).where(eq(savedSearches.userId, userId))) as [{ n: number }];
  if (n >= MAX_ALERTS) throw AppError.badRequest('TOO_MANY_ALERTS', fmt('{max} alertes maximum.', { max: MAX_ALERTS }));
  const filters = parseFilters(input.rubric, input.filters);
  const [a] = await db.insert(savedSearches).values({ userId, rubric: input.rubric, name: input.name, filters, frequency: input.frequency }).returning();
  return a!;
}

/** Envoi des alertes dues (quotidiennes chaque jour, hebdomadaires tous les 7 jours). Retourne le nombre d'emails. */
export async function runAlerts(db: Db, now = new Date()): Promise<number> {
  const dayAgo = new Date(now.getTime() - 23 * 3600_000);
  const weekAgo = new Date(now.getTime() - (7 * 24 - 1) * 3600_000);
  const due = await db
    .select({ a: savedSearches, email: users.email, firstName: users.firstName })
    .from(savedSearches)
    .innerJoin(users, eq(users.id, savedSearches.userId))
    .where(and(eq(savedSearches.active, true), eq(users.status, 'active'), sql`(${savedSearches.frequency} = 'daily' and ${savedSearches.lastNotifiedAt} < ${dayAgo}) or (${savedSearches.frequency} = 'weekly' and ${savedSearches.lastNotifiedAt} < ${weekAgo})`))
    .limit(5000);
  let sent = 0;
  for (const row of due) {
    const rubric = row.a.rubric as AlertRubric;
    const filters = parseFilters(rubric, row.a.filters) as Record<string, unknown>;
    const detailsFlags = rubric === 'immo' ? (['elevator', 'parking'] as const).filter((k) => filters[k]) : [];
    const { experienceLevel, schedule, tag, nearLat, nearLng, radiusM, neighborhood, neighborhoodId, bbox, polygon, ...rest } = filters as Parameters<typeof toGeoFilters>[0] & { experienceLevel?: string; schedule?: string; tag?: string[] };
    const detailsEquals = rubric === 'career' ? { experienceLevel, schedule } : undefined;
    const geo = rubric === 'immo' ? toGeoFilters({ nearLat, nearLng, radiusM, neighborhood, neighborhoodId, bbox, polygon }) : undefined;
    const result = await searchListings(db, rubric, { ...rest, tags: tag, geo, detailsFlags: [...detailsFlags], detailsEquals, publishedAfter: row.a.lastNotifiedAt, sort: 'recent', page: 1, perPage: 10 }, { withFeatured: false });
    if (result.total > 0) {
      const subject = `${result.total} nouvelle${result.total > 1 ? 's' : ''} annonce${result.total > 1 ? 's' : ''} pour « ${row.a.name} »`;
      const items = result.items.map((i) => `<li><a href="${env.WEB_URL}${publicPath(rubric, i.slug)}" style="color:#1a1a1a">${escape(i.title)}</a> — ${escape(i.city)}${i.price ? ` — ${i.price.toLocaleString('fr-FR')} MAD` : ''}</li>`).join('');
      const manage = `${env.WEB_URL}/espace/alertes`;
      await sendMail({
        to: row.email,
        subject,
        html: layout(subject, `<p>Bonjour ${escape(row.firstName)},</p><ul>${items}</ul><p><a href="${manage}" style="color:#666">Gérer mes alertes</a></p>`),
        text: `${subject}\n${result.items.map((i) => `- ${i.title} (${i.city}) ${env.WEB_URL}${publicPath(rubric, i.slug)}`).join('\n')}\nGérer mes alertes : ${manage}`,
        tag: 'search_alert',
      });
      sent++;
    }
    await db.update(savedSearches).set({ lastNotifiedAt: now }).where(eq(savedSearches.id, row.a.id));
  }
  return sent;
}

export const alertInput = z.strictObject({
  rubric: z.enum(['immo', 'transfer', 'career']),
  name: z.string().trim().min(2).max(80),
  filters: z.record(z.string(), z.unknown()).default({}),
  frequency: z.enum(['daily', 'weekly']).default('daily'),
});

