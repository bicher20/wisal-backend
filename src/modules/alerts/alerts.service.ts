import { and, eq, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../../config/env.js';
import type { Db } from '../../db/client.js';
import { savedSearches, users } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { escape } from '../../shared/email/templates.js';
import { renderMail } from '../emails/emails.templates.js';
import { textOf } from '../content/content.service.js';
import { AppError } from '../../shared/utils/AppError.js';
import { searchListings } from '../listings/listings.service.js';
import { refineGeo, toGeoFilters } from '../geo/geo.schema.js';
import { searchImmoFields } from '../immo/immo.schema.js';
import { searchTransferQuery } from '../transfer/transfer.schema.js';
import { searchJobsQuery } from '../career/career.schema.js';
import { fmt } from '../../shared/utils/message.js';
import { logger } from '../../shared/utils/logger.js';

type AlertRubric = 'immo' | 'transfer' | 'career';
/** Lien public d'une annonce selon la rubrique. */
const publicPath = (rubric: AlertRubric, slug: string) => (rubric === 'career' ? `/career/${slug}` : `/${rubric}/annonce/${slug}`);

export const MAX_ALERTS = 20;

/** Les filtres d'une alerte sont ceux de la recherche de la rubrique (mêmes schémas, sans pagination). */
export function parseFilters(rubric: AlertRubric, stored: unknown) {
  const omit = { page: true, perPage: true, sort: true, featured: true } as const;
  const filters = geoAsText((stored ?? {}) as Record<string, unknown>);
  if (rubric === 'career') return searchJobsQuery.omit(omit).parse(filters);
  return rubric === 'immo' ? searchImmoFields.omit({ ...omit, seed: true }).superRefine(refineGeo).parse(filters) : searchTransferQuery.omit(omit).parse(filters);
}

/**
 * Zone de carte et contour dessiné sous leur forme d'origine (texte de l'adresse de recherche). Le schéma de recherche les
 * transforme en objets, qu'il ne sait pas relire : c'est cette forme texte qui est enregistrée. Les alertes créées avant
 * le 23/12/2026 contiennent les objets : ils sont reconvertis à la lecture.
 */
function geoAsText<T extends Record<string, unknown>>(filters: T): T {
  const { bbox, polygon } = filters as { bbox?: unknown; polygon?: unknown };
  const box = bbox as Record<'minLng' | 'minLat' | 'maxLng' | 'maxLat', number>;
  return {
    ...filters,
    ...(bbox && typeof bbox === 'object' ? { bbox: [box.minLng, box.minLat, box.maxLng, box.maxLat].join(',') } : {}),
    ...(polygon && typeof polygon === 'object' ? { polygon: JSON.stringify(polygon) } : {}),
  };
}

export async function createAlert(db: Db, userId: string, input: { rubric: AlertRubric; name: string; filters: unknown; frequency: 'daily' | 'weekly' }) {
  const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(savedSearches).where(eq(savedSearches.userId, userId))) as [{ n: number }];
  if (n >= MAX_ALERTS) throw AppError.badRequest('TOO_MANY_ALERTS', fmt('{max} alertes maximum.', { max: MAX_ALERTS }));
  const filters = geoAsText(parseFilters(input.rubric, input.filters));
  const [a] = await db.insert(savedSearches).values({ userId, rubric: input.rubric, name: input.name, filters, frequency: input.frequency }).returning();
  return a!;
}

/**
 * Envoi des alertes dues (quotidiennes chaque jour, hebdomadaires tous les 7 jours). Retourne le nombre d'emails.
 * Une alerte en échec (catégorie archivée depuis, e-mail refusé…) est journalisée et reprise au passage suivant, sans
 * priver les autres utilisateurs de la leur.
 */
export async function runAlerts(db: Db, now = new Date()): Promise<number> {
  const dayAgo = new Date(now.getTime() - 23 * 3600_000);
  const weekAgo = new Date(now.getTime() - (7 * 24 - 1) * 3600_000);
  const due = await db
    .select({ a: savedSearches, email: users.email, firstName: users.firstName })
    .from(savedSearches)
    .innerJoin(users, eq(users.id, savedSearches.userId))
    .where(and(eq(savedSearches.active, true), eq(users.status, 'active'), or(and(eq(savedSearches.frequency, 'daily'), lt(savedSearches.lastNotifiedAt, dayAgo)), and(eq(savedSearches.frequency, 'weekly'), lt(savedSearches.lastNotifiedAt, weekAgo)))))
    .limit(5000);
  let sent = 0;
  for (const row of due) {
    try {
      if (await sendAlert(db, row, now)) sent++;
    } catch (err) {
      logger.error({ err, alertId: row.a.id, rubric: row.a.rubric }, 'Alerte de recherche non envoyée');
    }
  }
  return sent;
}

/** Cherche les nouvelles annonces d'une alerte et envoie l'e-mail s'il y en a. */
async function sendAlert(db: Db, row: { a: typeof savedSearches.$inferSelect; email: string; firstName: string }, now: Date): Promise<boolean> {
  const rubric = row.a.rubric as AlertRubric;
  const filters = parseFilters(rubric, row.a.filters) as Record<string, unknown>;
  const detailsFlags = rubric === 'immo' ? (['elevator', 'parking'] as const).filter((k) => filters[k]) : [];
  const { experienceLevel, schedule, tag, nearLat, nearLng, radiusM, neighborhood, neighborhoodId, bbox, polygon, ...rest } = filters as Parameters<typeof toGeoFilters>[0] & { experienceLevel?: string; schedule?: string; tag?: string[] };
  const detailsEquals = rubric === 'career' ? { experienceLevel, schedule } : undefined;
  const geo = rubric === 'immo' ? toGeoFilters({ nearLat, nearLng, radiusM, neighborhood, neighborhoodId, bbox, polygon }) : undefined;
  const result = await searchListings(db, rubric, { ...rest, tags: tag, geo, detailsFlags: [...detailsFlags], detailsEquals, publishedAfter: row.a.lastNotifiedAt, sort: 'recent', page: 1, perPage: 10 }, { withFeatured: false });
  if (result.total > 0) {
    const items = result.items.map((i) => `<li><a href="${env.WEB_URL}${publicPath(rubric, i.slug)}">${escape(i.title)}</a> — ${escape(i.city)}${i.price ? ` — ${i.price.toLocaleString('fr-FR')} MAD` : ''}${i.isExample ? ` — ${escape(textOf('site.commun.exemple'))}` : ''}</li>`).join('');
    const manage = `${env.WEB_URL}/espace/alertes`;
    await sendMail({
      to: row.email,
      ...(await renderMail(db, 'search_alert', { firstName: row.firstName, total: result.total, plural: result.total > 1 ? '1' : '', alertName: row.a.name, itemsHtml: items, link: manage })),
      tag: 'search_alert',
      userId: row.a.userId,
      // Tâche reprise ou lancée deux fois : la même période n'est envoyée qu'une fois
      cle: `alerte:${row.a.id}:${row.a.lastNotifiedAt.getTime()}`,
    });
  }
  await db.update(savedSearches).set({ lastNotifiedAt: now }).where(eq(savedSearches.id, row.a.id));
  return result.total > 0;
}

export const alertInput = z.strictObject({
  rubric: z.enum(['immo', 'transfer', 'career']),
  name: z.string().trim().min(2).max(80),
  filters: z.record(z.string(), z.unknown()).default({}),
  frequency: z.enum(['daily', 'weekly']).default('daily'),
});

