import { createHash } from 'node:crypto';
import { and, count, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { listingPromotions, listings, promotionExposures, promotionOrders } from '../../db/schema.js';
import { apresValidation } from '../../shared/envoi-contexte.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { EXEMPLE, miseEnAvantPublique } from '../confiance/confiance.js';
import { revalidateListingIds } from '../listings/listings.revalidate.js';

/**
 * Mises en avant « À la une ».
 * - Encart séparé au-dessus des résultats (jamais mêlé au tri organique).
 * - Les annonces mises en avant respectent tous les filtres de la recherche.
 * - Rotation équitable pondérée par la priorité, stable pendant une minute (même graine) pour une pagination cohérente.
 */

export type PromotionKind = 'sponsored' | 'editorial';

/** Promotion en cours : active, commencée, non terminée, sur une annonce publiée et non expirée. */
export const isPromotionLive = () =>
  and(
    eq(listingPromotions.status, 'active'),
    lte(listingPromotions.startsAt, sql`now()`),
    sql`${listingPromotions.endsAt} > now()`,
    eq(listings.status, 'published'),
    sql`${listings.expiresAt} > now()`,
  )!;

/** Graine par défaut : change chaque minute (rotation régulière, résultats cohérents entre les pages). */
export function defaultSeed(now = Date.now()): string {
  return String(Math.floor(now / 60_000));
}

/** Nombre pseudo-aléatoire déterministe dans ]0, 1[ à partir d'une graine et d'un identifiant. */
function unitHash(seed: string, id: string): number {
  const h = createHash('sha256').update(`${seed}:${id}`).digest();
  return (h.readUInt32BE(0) + 1) / 4_294_967_297;
}

/**
 * Tirage pondéré sans remise (Efraimidis–Spirakis) : clé = u^(1/poids), on garde les plus grandes.
 * Chaque promotion a une probabilité d'apparaître proportionnelle à sa priorité.
 */
export function weightedPick<T extends { id: string; priority: number }>(items: T[], n: number, seed: string): T[] {
  return items
    .map((it) => ({ it, key: Math.pow(unitHash(seed, it.id), 1 / Math.max(1, it.priority)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, n)
    .map((x) => x.it);
}

/**
 * Promotions éligibles qui correspondent aux filtres de la recherche (mêmes conditions SQL que les résultats),
 * une seule par annonce (la plus prioritaire), puis tirage pondéré.
 */
export async function pickFeatured(db: Db, searchWhere: SQL[], max: number, seed: string) {
  if (max <= 0) return [];
  const rows = await db
    .selectDistinctOn([listingPromotions.listingId], { id: listingPromotions.id, listingId: listingPromotions.listingId, kind: listingPromotions.kind, priority: listingPromotions.priority, exemple: EXEMPLE.listing(), impayee: sql<boolean>`exists (select 1 from ${promotionOrders} where ${promotionOrders.promotionId} = ${listingPromotions.id} and ${promotionOrders.status} <> 'paid')` })
    .from(listingPromotions)
    .innerJoin(listings, eq(listings.id, listingPromotions.listingId))
    .where(and(isPromotionLive(), ...searchWhere))
    .orderBy(listingPromotions.listingId, desc(listingPromotions.priority), desc(listingPromotions.createdAt))
    .limit(200);
  return weightedPick(rows, max, seed).map(({ exemple, impayee, ...p }) => ({ ...p, kind: miseEnAvantPublique(exemple, p.kind, impayee) }));
}

// ------------------------------------------------------------------ Administration

export type PromotionInput = { listingId: string; kind: PromotionKind; priority: number; startsAt?: Date | undefined; endsAt: Date; note?: string | undefined };

async function assertEligible(db: Db, listingId: string) {
  const [l] = await db.select({ id: listings.id, status: listings.status, expiresAt: listings.expiresAt }).from(listings).where(eq(listings.id, listingId));
  if (!l) throw AppError.notFound('Annonce introuvable.');
  if (l.status !== 'published' || !l.expiresAt || l.expiresAt <= new Date()) {
    throw AppError.conflict('NOT_ELIGIBLE', 'Seule une annonce publiée et non expirée peut être mise à la une.');
  }
}

export async function createPromotion(db: Db, input: PromotionInput, actorId: string, ip?: string) {
  await assertEligible(db, input.listingId);
  const startsAt = input.startsAt ?? new Date();
  if (input.endsAt <= startsAt) throw AppError.badRequest('INVALID_DATES', 'La date de fin doit suivre la date de début.');
  const [p] = await db
    .insert(listingPromotions)
    .values({ listingId: input.listingId, kind: input.kind, priority: input.priority, startsAt, endsAt: input.endsAt, note: input.note ?? null, createdById: actorId })
    .returning();
  await audit(db, { actorId, action: 'promotion.created', targetType: 'listing_promotion', targetId: p!.id, meta: { listingId: input.listingId, kind: input.kind, priority: input.priority, startsAt, endsAt: input.endsAt }, ip });
  await apresValidation(db, (d) => revalidateListingIds(d, [input.listingId]));
  return p!;
}

export async function getPromotionOr404(db: Db, id: string) {
  const [p] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, id));
  if (!p) throw AppError.notFound('Mise en avant introuvable.');
  return p;
}

export async function updatePromotion(
  db: Db,
  id: string,
  patch: { kind?: PromotionKind | undefined; priority?: number | undefined; startsAt?: Date | undefined; endsAt?: Date | undefined; note?: string | null | undefined; status?: 'active' | 'paused' | 'ended' | undefined; updatedAt?: Date | undefined },
  actorId: string,
  ip?: string,
) {
  const p = await getPromotionOr404(db, id);
  if (p.status === 'ended' && patch.status && patch.status !== 'ended') throw AppError.conflict('PROMOTION_ENDED', 'Cette mise en avant est terminée : créez-en une nouvelle.');
  if (patch.status === 'active') await assertEligible(db, p.listingId);
  const startsAt = patch.startsAt ?? p.startsAt;
  const endsAt = patch.endsAt ?? p.endsAt;
  if (endsAt <= startsAt) throw AppError.badRequest('INVALID_DATES', 'La date de fin doit suivre la date de début.');
  const values = {
    ...(patch.kind ? { kind: patch.kind } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.startsAt ? { startsAt } : {}),
    ...(patch.endsAt ? { endsAt } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
    ...(patch.status ? { status: patch.status, endedReason: patch.status === 'ended' ? 'manuel' : null } : {}),
  };
  const u = await db.transaction(async (tx) => {
    const [now] = await tx.select({ updatedAt: listingPromotions.updatedAt }).from(listingPromotions).where(eq(listingPromotions.id, id)).for('update');
    if (!now) throw AppError.notFound('Mise en avant introuvable.');
    if (patch.updatedAt && patch.updatedAt.getTime() !== now.updatedAt.getTime()) throw AppError.conflict('PROMOTION_CHANGED', 'Une autre personne a modifié cette mise en avant : relisez-la avant d’enregistrer.');
    return (await tx.update(listingPromotions).set({ ...values, updatedAt: new Date() }).where(eq(listingPromotions.id, id)).returning())[0];
  });
  await audit(db, { actorId, action: 'promotion.updated', targetType: 'listing_promotion', targetId: id, meta: { before: { kind: p.kind, priority: p.priority, startsAt: p.startsAt, endsAt: p.endsAt, status: p.status }, patch }, ip });
  // Pause, arrêt ou modification : l'encart « À la une » du site se met à jour tout de suite
  await revalidateListingIds(db, [p.listingId]);
  return u!;
}

export async function deletePromotion(db: Db, id: string, actorId: string, ip?: string) {
  const p = await getPromotionOr404(db, id);
  await db.delete(listingPromotions).where(eq(listingPromotions.id, id));
  await audit(db, { actorId, action: 'promotion.deleted', targetType: 'listing_promotion', targetId: id, meta: { listingId: p.listingId, kind: p.kind }, ip });
  await revalidateListingIds(db, [p.listingId]);
}

export async function listPromotions(
  db: Db,
  f: { status?: 'active' | 'paused' | 'ended' | undefined; kind?: PromotionKind | undefined; listingId?: string | undefined; rubric?: string | undefined; live?: boolean | undefined; limit: number; offset: number },
) {
  const where: SQL[] = [];
  if (f.status) where.push(eq(listingPromotions.status, f.status));
  if (f.kind) where.push(eq(listingPromotions.kind, f.kind));
  if (f.listingId) where.push(eq(listingPromotions.listingId, f.listingId));
  if (f.rubric) where.push(sql`${listings.rubric} = ${f.rubric}`);
  if (f.live) where.push(isPromotionLive());
  const cond = where.length ? and(...where) : undefined;
  const totals = db
    .select({ promotionId: promotionExposures.promotionId, impressions: sql<number>`sum(${promotionExposures.impressions})::int`.as('impressions'), clicks: sql<number>`sum(${promotionExposures.clicks})::int`.as('clicks') })
    .from(promotionExposures)
    .groupBy(promotionExposures.promotionId)
    .as('totals');
  const rows = await db
    .select({
      p: listingPromotions,
      listing: { id: listings.id, title: listings.title, slug: listings.slug, rubric: listings.rubric, city: listings.city, status: listings.status, expiresAt: listings.expiresAt, isExample: EXEMPLE.listing() },
      impressions: totals.impressions,
      clicks: totals.clicks,
    })
    .from(listingPromotions)
    .innerJoin(listings, eq(listings.id, listingPromotions.listingId))
    .leftJoin(totals, eq(totals.promotionId, listingPromotions.id))
    .where(cond)
    .orderBy(desc(listingPromotions.createdAt))
    .limit(f.limit)
    .offset(f.offset);
  const [{ total }] = (await db.select({ total: count() }).from(listingPromotions).innerJoin(listings, eq(listings.id, listingPromotions.listingId)).where(cond)) as [{ total: number }];
  const now = new Date();
  return {
    items: rows.map((r) => ({
      ...r.p,
      listing: r.listing,
      eligible: r.listing.status === 'published' && !!r.listing.expiresAt && r.listing.expiresAt > now,
      live: r.p.status === 'active' && r.p.startsAt <= now && r.p.endsAt > now && r.listing.status === 'published' && !!r.listing.expiresAt && r.listing.expiresAt > now,
      impressions: r.impressions ?? 0,
      clicks: r.clicks ?? 0,
    })),
    total,
  };
}

export async function promotionStats(db: Db, id: string, from?: Date, to?: Date) {
  await getPromotionOr404(db, id);
  const where: SQL[] = [eq(promotionExposures.promotionId, id)];
  if (from) where.push(gte(promotionExposures.day, from.toISOString().slice(0, 10)));
  if (to) where.push(lte(promotionExposures.day, to.toISOString().slice(0, 10)));
  const days = await db.select({ day: promotionExposures.day, impressions: promotionExposures.impressions, clicks: promotionExposures.clicks }).from(promotionExposures).where(and(...where)).orderBy(promotionExposures.day);
  return { days, impressions: days.reduce((s, d) => s + d.impressions, 0), clicks: days.reduce((s, d) => s + d.clicks, 0) };
}

/** Ancien bouton « À la une » de la modération : crée (ou arrête) une mise en avant éditoriale. */
export async function featureFromModeration(db: Db, listingId: string, days: number | null, actorId: string, kind: PromotionKind = 'editorial') {
  if (days === null) {
    const ended = await db
      .update(listingPromotions)
      .set({ status: 'ended', endedReason: 'manuel' })
      .where(and(eq(listingPromotions.listingId, listingId), inArray(listingPromotions.status, ['active', 'paused'])))
      .returning({ id: listingPromotions.id });
    await audit(db, { actorId, action: 'listing.featured', targetType: 'listing', targetId: listingId, meta: { days, ended: ended.length } });
    if (ended.length) await revalidateListingIds(db, [listingId]);
    return { ended: ended.length };
  }
  return createPromotion(db, { listingId, kind, priority: 5, endsAt: new Date(Date.now() + days * 24 * 3600_000) }, actorId);
}

// ------------------------------------------------------------------ Expositions et fin automatique

/** Jour au Maroc (AAAA-MM-JJ). */
export function casablancaDay(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Compte affichages et clics (agrégés par jour, aucune donnée sur le visiteur). Ignore les promotions inconnues ou terminées. */
export async function recordExposures(db: Db, events: { promotionId: string; type: 'impression' | 'click' }[]) {
  const ids = [...new Set(events.map((e) => e.promotionId))];
  if (ids.length === 0) return 0;
  const known = new Set((await db.select({ id: listingPromotions.id }).from(listingPromotions).where(and(inArray(listingPromotions.id, ids), inArray(listingPromotions.status, ['active', 'paused'])))).map((r) => r.id));
  const day = casablancaDay();
  const agg = new Map<string, { impressions: number; clicks: number }>();
  for (const e of events) {
    if (!known.has(e.promotionId)) continue;
    const a = agg.get(e.promotionId) ?? { impressions: 0, clicks: 0 };
    if (e.type === 'impression') a.impressions += 1;
    else a.clicks += 1;
    agg.set(e.promotionId, a);
  }
  for (const [promotionId, a] of agg) {
    await db
      .insert(promotionExposures)
      .values({ promotionId, day, impressions: a.impressions, clicks: a.clicks })
      .onConflictDoUpdate({
        target: [promotionExposures.promotionId, promotionExposures.day],
        set: { impressions: sql`${promotionExposures.impressions} + ${a.impressions}`, clicks: sql`${promotionExposures.clicks} + ${a.clicks}` },
      });
  }
  return agg.size;
}

/**
 * Tâche planifiée : termine les promotions échues ou dont l'annonce n'est plus en ligne. Une annonce en vérification
 * (texte ou photo corrigés) n'est pas une disparition : la mise en avant, souvent payée, n'est plus affichée pendant la
 * vérification et reprend dès l'approbation.
 */
export async function endStalePromotions(db: Db) {
  const expired = await db
    .update(listingPromotions)
    .set({ status: 'ended', endedReason: 'expiree' })
    .where(and(inArray(listingPromotions.status, ['active', 'paused']), lte(listingPromotions.endsAt, sql`now()`)))
    .returning({ id: listingPromotions.id, listingId: listingPromotions.listingId });
  const unavailable = await db
    .update(listingPromotions)
    .set({ status: 'ended', endedReason: 'annonce_indisponible' })
    .where(
      and(
        inArray(listingPromotions.status, ['active', 'paused']),
        sql`exists (select 1 from ${listings} where ${listings.id} = ${listingPromotions.listingId} and ${listings.status} <> 'pending_review' and (${listings.status} <> 'published' or ${listings.expiresAt} is null or ${listings.expiresAt} <= now()))`,
      ),
    )
    .returning({ id: listingPromotions.id, listingId: listingPromotions.listingId });
  await revalidateListingIds(db, [...expired, ...unavailable].map((r) => r.listingId));
  return { expired: expired.length, unavailable: unavailable.length };
}

