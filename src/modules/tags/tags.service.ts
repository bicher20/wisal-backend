/**
 * Tags communs : vocabulaire, liaisons aux contenus, filtres, suggestions croisées et pages tag.
 * Conception : docs/00-decisions.md (18/12/2026 — Tags communs) et docs/rubriques/tags.md.
 */
import { and, asc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { listLabels } from '../content/content.service.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { academyCourses, cmsPages, inspirations, listings, supplyProducts, tagLinks, tags } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { EXEMPLE } from '../confiance/confiance.js';
import { estVraiePhoto } from '../uploads/origine.js';
import { likeEscape } from '../search/search.sql.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { normalizeTag, tagSlug } from './tags.normalize.js';
import { FACETS_BY_TARGET, MAX_TAGS, TAG_FACETS, TAG_PAGE_MIN_CONTENT, type PublicTarget, type TagFacet, type TagTarget } from './tags.schema.js';
import { fmt } from '../../shared/utils/message.js';

export type Tag = typeof tags.$inferSelect;
export type TagChip = { slug: string; label: string; facet: TagFacet };

/** Colonne de `tag_links` propre à chaque type de contenu (noms fixes : jamais issus d'une entrée). */
const LINK_COLUMN = {
  listing: tagLinks.listingId,
  candidate: tagLinks.candidateId,
  course: tagLinks.courseId,
  page: tagLinks.pageId,
  product: tagLinks.productId,
  inspiration: tagLinks.inspirationId,
} as const;
const LINK_COLUMN_NAME: Record<TagTarget, string> = {
  listing: 'listing_id',
  candidate: 'candidate_id',
  course: 'course_id',
  page: 'page_id',
  product: 'product_id',
  inspiration: 'inspiration_id',
};

/** Contenus publics : table, condition « publié » et date de tri (SQL fixe). */
const PUBLIC_SOURCES: Record<PublicTarget, { table: string; published: string; date: string }> = {
  listing: { table: 'listings', published: `c.rubric = 'career' and c.status = 'published' and c.expires_at > now()`, date: 'c.published_at' },
  course: { table: 'academy_courses', published: `c.status = 'published'`, date: 'c.published_at' },
  page: { table: 'cms_pages', published: `c.type in ('article', 'guide') and c.status = 'published' and c.locale = 'fr'`, date: 'c.published_at' },
  product: { table: 'supply_products', published: `c.status = 'active'`, date: 'c.updated_at' },
  inspiration: { table: 'inspirations', published: `c.status = 'published'`, date: 'c.published_at' },
};

const chip = (t: Pick<Tag, 'slug' | 'labelFr' | 'facet'>): TagChip => ({ slug: t.slug, label: t.labelFr, facet: t.facet });

// ================================================================ Lecture

/** Tags actifs de plusieurs contenus d'un même type (cartes, fiches). */
export async function tagsOf(db: DbOrTx, target: TagTarget, ids: string[]): Promise<Map<string, TagChip[]>> {
  const out = new Map<string, TagChip[]>();
  if (!ids.length) return out;
  const col = LINK_COLUMN[target];
  const rows = await db
    .select({ id: col, slug: tags.slug, labelFr: tags.labelFr, facet: tags.facet })
    .from(tagLinks)
    .innerJoin(tags, eq(tags.id, tagLinks.tagId))
    .where(and(inArray(col, ids), eq(tags.status, 'active')))
    .orderBy(asc(tags.facet), asc(tags.sortOrder), asc(tags.labelFr));
  for (const r of rows) {
    if (!r.id) continue;
    const list = out.get(r.id) ?? [];
    list.push(chip(r));
    out.set(r.id, list);
  }
  return out;
}

export async function tagsOfOne(db: DbOrTx, target: TagTarget, id: string): Promise<TagChip[]> {
  return (await tagsOf(db, target, [id])).get(id) ?? [];
}

/** Slugs → tags actifs (un slug fusionné mène au tag qui l'a absorbé ; un slug inconnu est ignoré). */
export async function resolveSlugs(db: DbOrTx, slugs: string[]): Promise<Tag[]> {
  if (!slugs.length) return [];
  const found = await db.select().from(tags).where(inArray(tags.slug, slugs));
  const out = new Map<string, Tag>();
  for (let t of found) {
    for (let hop = 0; t.mergedIntoId && hop < 5; hop++) {
      const [next] = await db.select().from(tags).where(eq(tags.id, t.mergedIntoId));
      if (!next) break;
      t = next;
    }
    if (t.status === 'active') out.set(t.id, t);
  }
  return [...out.values()];
}

/**
 * Conditions de filtre `?tag=` sur une liste : OU à l'intérieur d'une facette, ET entre facettes.
 * `idColumn` : colonne id du contenu dans la requête englobante. Un slug inconnu ne renvoie aucun résultat.
 */
export async function tagFilterConditions(db: DbOrTx, target: TagTarget, slugs: string[] | undefined, idColumn: SQL | { name: string }): Promise<SQL[]> {
  if (!slugs?.length) return [];
  const resolved = await resolveSlugs(db, slugs);
  if (!resolved.length) return [sql`false`];
  const byFacet = new Map<TagFacet, string[]>();
  for (const t of resolved) byFacet.set(t.facet, [...(byFacet.get(t.facet) ?? []), t.id]);
  const col = sql.raw(`tl.${LINK_COLUMN_NAME[target]}`);
  return [...byFacet.values()].map(
    (ids) => sql`exists (select 1 from tag_links tl where ${col} = ${idColumn} and tl.tag_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}))`,
  );
}

// ================================================================ Écriture des liaisons

/**
 * Tags choisis par un utilisateur : slugs de tags actifs des facettes autorisées pour ce contenu.
 * Aucune création : un tag inconnu ou archivé est refusé.
 */
export async function resolveUserTags(db: DbOrTx, target: TagTarget, slugs: string[]): Promise<Tag[]> {
  if (!slugs.length) return [];
  if (slugs.length > MAX_TAGS) throw AppError.badRequest('TOO_MANY_TAGS', fmt('{max} tags au maximum.', { max: MAX_TAGS }));
  const found = await resolveSlugs(db, slugs);
  const allowed = FACETS_BY_TARGET[target];
  const bad = found.filter((t) => !allowed.includes(t.facet));
  if (found.length < new Set(slugs).size || bad.length) {
    const known = new Set(found.map((t) => t.slug));
    const unknown = slugs.filter((s) => !known.has(s));
    throw AppError.badRequest('UNKNOWN_TAG', 'Choisissez les tags dans la liste proposée.', { unknown, notAllowed: bad.map((t) => t.slug) });
  }
  return found;
}

/**
 * Tags saisis par l'équipe : slug existant, libellé ou synonyme d'un tag actif (facettes autorisées),
 * sinon création dans `defaultFacet`.
 */
export async function resolveStaffTags(db: DbOrTx, target: TagTarget, inputs: string[], defaultFacet: TagFacet, actorId: string): Promise<Tag[]> {
  const allowed = FACETS_BY_TARGET[target];
  const out = new Map<string, Tag>();
  for (const raw of inputs) {
    const [bySlug] = await resolveSlugs(db, [raw.toLowerCase()]);
    if (bySlug && allowed.includes(bySlug.facet)) {
      out.set(bySlug.id, bySlug);
      continue;
    }
    const norm = normalizeTag(raw);
    if (!norm) continue;
    const candidates = await db
      .select()
      .from(tags)
      .where(and(inArray(tags.facet, [...allowed]), or(eq(tags.norm, norm), sql`${norm} = any(${tags.synonyms})`)));
    const pick = candidates.find((t) => t.status === 'active' && t.facet === defaultFacet) ?? candidates.find((t) => t.status === 'active');
    if (pick) {
      out.set(pick.id, pick);
      continue;
    }
    if (candidates.length) throw AppError.badRequest('TAG_ARCHIVED', fmt('Le tag « {tag} » est archivé : restaurez-le dans Contenus > Tags.', { tag: candidates[0]!.labelFr }));
    const created = await insertTag(db, { labelFr: raw.trim(), facet: defaultFacet }, actorId);
    out.set(created.id, created);
  }
  if (out.size > MAX_TAGS) throw AppError.badRequest('TOO_MANY_TAGS', fmt('{max} tags au maximum.', { max: MAX_TAGS }));
  return [...out.values()];
}

/**
 * Remplace les liaisons d'un contenu.
 * - `manual` (facultatif) : tags choisis ; les liaisons manuelles absentes sont retirées.
 * - `derivedKeys` (facultatif) : clés des champs structurés (`career.specialty:orthodontics`…) ; liaisons dérivées recalculées.
 * Un tag à la fois choisi et dérivé reste lié tant que l'une des deux sources le demande.
 */
export async function setContentTags(db: DbOrTx, target: TagTarget, id: string, opts: { manual?: Tag[] | undefined; derivedKeys?: string[] | undefined }) {
  const col = LINK_COLUMN[target];
  if (opts.manual) {
    const keep = opts.manual.map((t) => t.id);
    await db.delete(tagLinks).where(and(eq(col, id), eq(tagLinks.origin, 'manual'), keep.length ? sql`${tagLinks.tagId} not in (${sql.join(keep.map((k) => sql`${k}::uuid`), sql`, `)})` : undefined));
    for (const t of opts.manual) {
      await db
        .insert(tagLinks)
        .values({ tagId: t.id, target, [colKey(target)]: id, origin: 'manual' })
        .onConflictDoUpdate({ target: [col, tagLinks.tagId], targetWhere: sql`${col} is not null`, set: { origin: 'manual' } });
    }
  }
  if (opts.derivedKeys || opts.manual) {
    const keys = opts.derivedKeys ?? (await currentDerivedKeys(db, target, id));
    const derived = keys.length
      ? await db
          .select({ id: tags.id })
          .from(tags)
          .where(and(eq(tags.status, 'active'), sql`${tags.sourceKeys} && ${sql`array[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]`}`))
      : [];
    const ids = derived.map((d) => d.id);
    await db.delete(tagLinks).where(and(eq(col, id), eq(tagLinks.origin, 'derived'), ids.length ? sql`${tagLinks.tagId} not in (${sql.join(ids.map((k) => sql`${k}::uuid`), sql`, `)})` : undefined));
    for (const tagId of ids) await db.insert(tagLinks).values({ tagId, target, [colKey(target)]: id, origin: 'derived' }).onConflictDoNothing();
  }
}

const colKey = (target: TagTarget) => ({ listing: 'listingId', candidate: 'candidateId', course: 'courseId', page: 'pageId', product: 'productId', inspiration: 'inspirationId' })[target] as 'listingId';

/** Clés dérivées actuelles (pour recalculer après une modification des seuls tags manuels). */
async function currentDerivedKeys(db: DbOrTx, target: TagTarget, id: string): Promise<string[]> {
  const rows = await db
    .select({ keys: tags.sourceKeys })
    .from(tagLinks)
    .innerJoin(tags, eq(tags.id, tagLinks.tagId))
    .where(and(eq(LINK_COLUMN[target], id), eq(tagLinks.origin, 'derived')));
  return [...new Set(rows.flatMap((r) => r.keys))];
}

// ================================================================ Autocomplétion et pages publiques

export async function autocomplete(db: Db, q: { q?: string | undefined; facet?: TagFacet[] | undefined; target?: TagTarget | undefined; limit: number }) {
  const facets = q.facet ?? (q.target ? [...FACETS_BY_TARGET[q.target]] : undefined);
  const where: SQL[] = [eq(tags.status, 'active')];
  if (facets?.length) where.push(inArray(tags.facet, facets));
  const norm = q.q ? normalizeTag(q.q) : '';
  if (norm) {
    const like = `%${likeEscape(norm)}%`;
    where.push(or(sql`${tags.norm} like ${like}`, sql`exists (select 1 from unnest(${tags.synonyms}) s where s like ${like})`)!);
  }
  const rows = await db
    .select({ slug: tags.slug, labelFr: tags.labelFr, labelAr: tags.labelAr, facet: tags.facet, usage: sql<number>`(select count(*)::int from tag_links l where l.tag_id = ${tags.id} and l.target <> 'candidate')` })
    .from(tags)
    .where(and(...where))
    .orderBy(norm ? sql`(${tags.norm} like ${`${norm}%`}) desc` : asc(tags.facet), asc(tags.facet), asc(tags.sortOrder), asc(tags.labelFr))
    .limit(q.limit);
  return { items: rows.map((r) => ({ slug: r.slug, label: r.labelFr, labelAr: r.labelAr, facet: r.facet, facetLabel: listLabels('option.facettes_tags', TAG_FACETS)[r.facet], usage: r.usage })) };
}

type Preview = { target: PublicTarget; id: string; slug: string; title: string; subtitle: string | null; image: string | null; kind: string | null; isExample: boolean };

/** Aperçus publics (titre, sous-titre, image) de contenus publiés, dans l'ordre des ids. */
async function previews(db: DbOrTx, target: PublicTarget, ids: string[]): Promise<Preview[]> {
  if (!ids.length) return [];
  let rows: Preview[];
  if (target === 'listing') {
    rows = (await db.select({ id: listings.id, slug: listings.slug, title: listings.title, city: listings.city, kind: listings.transaction, isExample: EXEMPLE.listing() }).from(listings).where(inArray(listings.id, ids))).map((r) => ({ target, id: r.id, slug: r.slug, title: r.title, subtitle: r.city, image: null, kind: r.kind, isExample: r.isExample }));
  } else if (target === 'course') {
    rows = (await db.select({ id: academyCourses.id, slug: academyCourses.slug, title: academyCourses.title, summary: academyCourses.summary, kind: academyCourses.format, isExample: EXEMPLE.course() }).from(academyCourses).where(inArray(academyCourses.id, ids))).map((r) => ({ target, id: r.id, slug: r.slug, title: r.title, subtitle: r.summary, image: null, kind: r.kind, isExample: r.isExample }));
  } else if (target === 'page') {
    rows = (await db.select({ id: cmsPages.id, slug: cmsPages.slug, title: cmsPages.title, excerpt: cmsPages.excerpt, coverKey: cmsPages.coverKey, kind: cmsPages.type, isExample: cmsPages.isExample }).from(cmsPages).where(inArray(cmsPages.id, ids))).map((r) => ({ target, id: r.id, slug: r.slug, title: r.title, subtitle: r.excerpt, image: r.coverKey ? storage.publicUrl(`${r.coverKey}-sm.webp`) : null, kind: r.kind, isExample: r.isExample }));
  } else if (target === 'product') {
    rows = (await db.select({ id: supplyProducts.id, slug: supplyProducts.slug, title: supplyProducts.name, brand: supplyProducts.brand, isExample: supplyProducts.isExample }).from(supplyProducts).where(inArray(supplyProducts.id, ids))).map((r) => ({ target, id: r.id, slug: r.slug, title: r.title, subtitle: r.brand, image: null, kind: null, isExample: r.isExample }));
  } else {
    rows = (await db.select({ id: inspirations.id, slug: inspirations.slug, title: inspirations.title, key: inspirations.storageKey, kind: inspirations.rubric, origine: inspirations.origine, isExample: inspirations.isExample }).from(inspirations).where(inArray(inspirations.id, ids))).map((r) => ({ target, id: r.id, slug: r.slug, title: r.title, subtitle: null, image: r.key && estVraiePhoto(r.origine) ? storage.publicUrl(`${r.key}-sm.webp`) : null, kind: r.kind, isExample: r.isExample }));
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

/** Contenus publiés d'un type portant au moins un des tags, classés par nombre de tags communs puis par date. */
async function rankByTags(db: DbOrTx, want: PublicTarget, tagIds: string[], excludeId: string | null, limit: number, offset = 0) {
  if (!tagIds.length) return [];
  const src = PUBLIC_SOURCES[want];
  const col = LINK_COLUMN_NAME[want];
  const rows = await db.execute<{ id: string; score: number }>(sql`
    select l.${sql.raw(col)} as id, count(*)::int as score
    from tag_links l join ${sql.raw(src.table)} c on c.id = l.${sql.raw(col)}
    where l.target = ${want} and l.tag_id in (${sql.join(tagIds.map((t) => sql`${t}::uuid`), sql`, `)}) and ${sql.raw(src.published)}
      ${excludeId ? sql`and l.${sql.raw(col)} <> ${excludeId}::uuid` : sql``}
    group by l.${sql.raw(col)}
    order by score desc, max(${sql.raw(src.date)}) desc nulls last, l.${sql.raw(col)}
    limit ${limit} offset ${offset}`);
  return rows.rows;
}

async function isPublished(db: DbOrTx, target: PublicTarget, id: string): Promise<boolean> {
  const src = PUBLIC_SOURCES[target];
  const r = await db.execute(sql`select 1 from ${sql.raw(src.table)} c where c.id = ${id}::uuid and ${sql.raw(src.published)}`);
  return r.rows.length > 0;
}

/** Libellés libres (ancienne saisie) → tags actifs existants des facettes autorisées ; les inconnus sont ignorés. */
export async function matchExisting(db: DbOrTx, target: TagTarget, labels: string[]): Promise<Tag[]> {
  const norms = [...new Set(labels.map(normalizeTag).filter(Boolean))];
  if (!norms.length) return [];
  const list = sql.join(norms.map((n) => sql`${n}`), sql`, `);
  return db
    .select()
    .from(tags)
    .where(and(eq(tags.status, 'active'), inArray(tags.facet, [...FACETS_BY_TARGET[target]]), or(sql`${tags.norm} in (${list})`, sql`${tags.synonyms} && array[${list}]::text[]`)))
    .limit(MAX_TAGS);
}

/** Contenus publiés d'un type, classés par tags communs avec un contenu quelconque (publié ou privé, ex. profil candidat). */
export async function suggestFor(db: DbOrTx, from: TagTarget, id: string, want: PublicTarget, limit: number) {
  const own = await db
    .select({ tagId: tagLinks.tagId })
    .from(tagLinks)
    .innerJoin(tags, eq(tags.id, tagLinks.tagId))
    .where(and(eq(LINK_COLUMN[from], id), eq(tags.status, 'active')));
  const ranked = await rankByTags(db, want, own.map((o) => o.tagId), from === want ? id : null, limit);
  const items = await previews(db, want, ranked.map((r) => r.id));
  const chips = await tagsOf(db, want, items.map((i) => i.id));
  const score = new Map(ranked.map((r) => [r.id, r.score]));
  return items.map((i) => ({ ...i, score: score.get(i.id) ?? 0, tags: chips.get(i.id) ?? [] }));
}

/**
 * Suggestions croisées : contenus publiés d'autres types (ou du même) qui partagent le plus de tags
 * avec le contenu de départ (publié lui aussi : rien n'est révélé d'un brouillon).
 */
export async function related(db: Db, q: { target: PublicTarget; id: string; want: PublicTarget[]; limit: number }) {
  if (!(await isPublished(db, q.target, q.id))) throw AppError.notFound('Contenu introuvable.');
  const groups: Partial<Record<PublicTarget, Awaited<ReturnType<typeof suggestFor>>>> = {};
  for (const want of [...new Set(q.want)]) groups[want] = await suggestFor(db, q.target, q.id, want, q.limit);
  return { groups };
}

/** Page tag : contenus publiés par type ; `indexable` seulement à partir de 3 contenus. Un tag fusionné renvoie vers son remplaçant. */
export async function tagPage(db: Db, slug: string, perType: number) {
  const [t] = await db.select().from(tags).where(eq(tags.slug, slug));
  if (!t) throw AppError.notFound('Tag introuvable.');
  if (t.mergedIntoId) {
    const [target] = await resolveSlugs(db, [t.slug]);
    if (target && target.id !== t.id) return { redirectTo: target.slug };
  }
  if (t.status !== 'active') throw AppError.notFound('Tag introuvable.');
  const groups: Partial<Record<PublicTarget, { total: number; items: (Preview & { tags: TagChip[] })[] }>> = {};
  let total = 0;
  for (const target of ['listing', 'course', 'page', 'product', 'inspiration'] as const) {
    const src = PUBLIC_SOURCES[target];
    const col = LINK_COLUMN_NAME[target];
    const [{ n }] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from tag_links l join ${sql.raw(src.table)} c on c.id = l.${sql.raw(col)} where l.tag_id = ${t.id}::uuid and l.target = ${target} and ${sql.raw(src.published)}`)).rows as [{ n: number }];
    if (!n) continue;
    total += n;
    const ranked = await rankByTags(db, target, [t.id], null, perType);
    const items = await previews(db, target, ranked.map((r) => r.id));
    const chips = await tagsOf(db, target, items.map((i) => i.id));
    groups[target] = { total: n, items: items.map((i) => ({ ...i, tags: chips.get(i.id) ?? [] })) };
  }
  return {
    tag: { slug: t.slug, label: t.labelFr, labelAr: t.labelAr, description: t.description, facet: t.facet, facetLabel: listLabels('option.facettes_tags', TAG_FACETS)[t.facet] },
    total,
    indexable: total >= TAG_PAGE_MIN_CONTENT,
    groups,
  };
}

/** Plan du site : tags actifs avec au moins 3 contenus publiés. */
/** Pages tag du plan du site : les données d'exemple (démo) ne comptent pas (jamais indexées). */
export async function sitemap(db: Db) {
  const parts = (Object.keys(PUBLIC_SOURCES) as PublicTarget[]).map((target) => {
    const src = PUBLIC_SOURCES[target];
    return sql`select l.tag_id, ${sql.raw(src.date)} as d from tag_links l join ${sql.raw(src.table)} c on c.id = l.${sql.raw(LINK_COLUMN_NAME[target])} where l.target = ${target} and ${sql.raw(src.published)} and not c.is_example`;
  });
  const rows = await db.execute<{ slug: string; updated_at: string | null }>(sql`
    select t.slug, max(x.d) as updated_at from (${sql.join(parts, sql` union all `)}) x join tags t on t.id = x.tag_id
    where t.status = 'active' group by t.slug having count(*) >= ${TAG_PAGE_MIN_CONTENT} order by t.slug`);
  return rows.rows.map((r) => ({ slug: r.slug, updatedAt: r.updated_at }));
}

// ================================================================ Administration du vocabulaire

async function uniqueTagSlug(db: DbOrTx, base: string, exceptId?: string): Promise<string> {
  const root = base || 'tag';
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const [hit] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.slug, candidate), exceptId ? ne(tags.id, exceptId) : undefined));
    if (!hit) return candidate;
  }
  throw AppError.conflict('TAG_SLUG_TAKEN', 'Adresse de tag déjà utilisée.');
}

async function assertNoDuplicate(db: DbOrTx, facet: TagFacet, norm: string, exceptId?: string) {
  const [dup] = await db
    .select({ labelFr: tags.labelFr, status: tags.status })
    .from(tags)
    .where(and(eq(tags.facet, facet), or(eq(tags.norm, norm), sql`${norm} = any(${tags.synonyms})`), exceptId ? ne(tags.id, exceptId) : undefined));
  if (dup) throw AppError.conflict('TAG_EXISTS', dup.status === 'archived' ? fmt('Ce tag existe déjà dans cette facette : « {tag} » (archivé).', { tag: dup.labelFr }) : fmt('Ce tag existe déjà dans cette facette : « {tag} ».', { tag: dup.labelFr }));
}

const normSynonyms = (list: string[] | undefined, own: string) => [...new Set((list ?? []).map(normalizeTag).filter((s) => s && s !== own))];

async function insertTag(db: DbOrTx, input: { labelFr: string; facet: TagFacet; labelAr?: string | null | undefined; description?: string | null | undefined; synonyms?: string[] | undefined; sortOrder?: number | undefined; slug?: string | undefined }, actorId: string) {
  const norm = normalizeTag(input.labelFr);
  if (!norm) throw AppError.badRequest('INVALID_TAG', 'Libellé invalide.');
  await assertNoDuplicate(db, input.facet, norm);
  const slug = await uniqueTagSlug(db, input.slug ?? tagSlug(input.labelFr));
  const [t] = await db
    .insert(tags)
    .values({ slug, facet: input.facet, labelFr: input.labelFr, labelAr: input.labelAr ?? null, description: input.description ?? null, norm, synonyms: normSynonyms(input.synonyms, norm), sortOrder: input.sortOrder ?? 0, createdById: actorId })
    .returning();
  await audit(db, { actorId, action: 'tag.created', targetType: 'tag', targetId: t!.id, meta: { slug, facet: input.facet } });
  return t!;
}

export const createTag = insertTag;

const usageSql = sql<Record<string, number>>`(select coalesce(jsonb_object_agg(x.target, x.n), '{}'::jsonb) from (select target, count(*)::int as n from tag_links where tag_id = ${tags.id} group by target) x)`;

export async function adminList(db: Db, q: { facet?: TagFacet | undefined; status: 'active' | 'archived' | 'all'; q?: string | undefined; page: number; pageSize: number }) {
  const where: SQL[] = [];
  if (q.facet) where.push(eq(tags.facet, q.facet));
  if (q.status !== 'all') where.push(eq(tags.status, q.status));
  if (q.q) {
    const like = `%${likeEscape(normalizeTag(q.q))}%`;
    where.push(or(sql`${tags.norm} like ${like}`, sql`${tags.slug} like ${like}`, sql`exists (select 1 from unnest(${tags.synonyms}) s where s like ${like})`)!);
  }
  const cond = where.length ? and(...where) : undefined;
  const rows = await db
    .select({ t: tags, usage: usageSql, mergedInto: sql<string | null>`(select m.slug from tags m where m.id = ${tags.mergedIntoId})` })
    .from(tags)
    .where(cond)
    .orderBy(asc(tags.facet), asc(tags.sortOrder), asc(tags.labelFr))
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  const [{ total }] = (await db.select({ total: sql<number>`count(*)::int` }).from(tags).where(cond)) as [{ total: number }];
  return {
    items: rows.map((r) => ({ ...r.t, facetLabel: listLabels('option.facettes_tags', TAG_FACETS)[r.t.facet], usage: r.usage, usageTotal: Object.values(r.usage).reduce((a, b) => a + b, 0), mergedInto: r.mergedInto })),
    total,
    page: q.page,
    pageSize: q.pageSize,
    facets: TAG_FACETS,
  };
}

async function getTagOr404(db: DbOrTx, id: string): Promise<Tag> {
  const [t] = await db.select().from(tags).where(eq(tags.id, id));
  if (!t) throw AppError.notFound('Tag introuvable.');
  return t;
}

export async function updateTag(db: Db, id: string, input: { labelFr?: string | undefined; labelAr?: string | null | undefined; description?: string | null | undefined; synonyms?: string[] | undefined; sortOrder?: number | undefined; facet?: TagFacet | undefined; slug?: string | undefined }, actorId: string) {
  return db.transaction(async (tx) => {
    const t = await getTagOr404(tx, id);
    const labelFr = input.labelFr ?? t.labelFr;
    const facet = input.facet ?? t.facet;
    const norm = normalizeTag(labelFr);
    if (norm !== t.norm || facet !== t.facet) await assertNoDuplicate(tx, facet, norm, id);
    if (facet !== t.facet) {
      // Changement de facette : les contenus qui n'acceptent pas la nouvelle facette perdent ce tag (annoncé dans l'admin)
      const refused = (Object.keys(FACETS_BY_TARGET) as TagTarget[]).filter((k) => !FACETS_BY_TARGET[k].includes(facet));
      if (refused.length) await tx.delete(tagLinks).where(and(eq(tagLinks.tagId, id), inArray(tagLinks.target, refused)));
    }
    const slug = input.slug && input.slug !== t.slug ? await uniqueTagSlug(tx, input.slug, id) : t.slug;
    // Renommage : l'ancien libellé devient un synonyme (les recherches et liens existants continuent de fonctionner)
    const synonyms = normSynonyms([...(input.synonyms ?? t.synonyms), ...(norm !== t.norm ? [t.norm] : [])], norm);
    const [u] = await tx
      .update(tags)
      .set({ labelFr, facet, norm, slug, synonyms, labelAr: input.labelAr === undefined ? t.labelAr : input.labelAr, description: input.description === undefined ? t.description : input.description, sortOrder: input.sortOrder ?? t.sortOrder })
      .where(eq(tags.id, id))
      .returning();
    if (facet !== t.facet) await syncLegacyColumns(tx);
    else if (slug !== t.slug) await syncLegacyColumns(tx, id);
    await audit(tx, { actorId, action: 'tag.updated', targetType: 'tag', targetId: id, meta: { from: { label: t.labelFr, slug: t.slug, facet: t.facet }, to: { label: labelFr, slug, facet } } });
    return u!;
  });
}

export async function setStatus(db: Db, id: string, status: 'active' | 'archived', actorId: string) {
  const t = await getTagOr404(db, id);
  if (status === 'active' && t.mergedIntoId) throw AppError.badRequest('TAG_MERGED', 'Un tag fusionné ne peut pas être restauré.');
  if (status === 'active') await assertNoDuplicate(db, t.facet, t.norm, id);
  const [u] = await db.update(tags).set({ status }).where(eq(tags.id, id)).returning();
  await syncLegacyColumns(db, id);
  await audit(db, { actorId, action: status === 'archived' ? 'tag.archived' : 'tag.restored', targetType: 'tag', targetId: id });
  return u!;
}

/** Suppression définitive : seulement un tag sans aucune liaison (sinon archiver ou fusionner). */
export async function deleteTag(db: Db, id: string, actorId: string) {
  await getTagOr404(db, id);
  const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(tagLinks).where(eq(tagLinks.tagId, id))) as [{ n: number }];
  if (n > 0) throw AppError.conflict('TAG_IN_USE', fmt('Ce tag est utilisé {n} fois : archivez-le ou fusionnez-le.', { n }));
  await db.update(tags).set({ mergedIntoId: null }).where(eq(tags.mergedIntoId, id));
  await db.delete(tags).where(eq(tags.id, id));
  await audit(db, { actorId, action: 'tag.deleted', targetType: 'tag', targetId: id });
}

export async function reorder(db: Db, ids: string[], actorId: string) {
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) await tx.update(tags).set({ sortOrder: i }).where(eq(tags.id, id));
    await audit(tx, { actorId, action: 'tag.reordered', targetType: 'tag', meta: { count: ids.length } });
  });
}

/** Aperçu de la fusion A → B : liaisons déplacées par type de contenu et doublons évités. */
export async function mergePreview(db: DbOrTx, sourceId: string, targetId: string) {
  if (sourceId === targetId) throw AppError.badRequest('SAME_TAG', 'Choisissez un autre tag.');
  const [a, b] = [await getTagOr404(db, sourceId), await getTagOr404(db, targetId)];
  if (b.status !== 'active') throw AppError.badRequest('TARGET_ARCHIVED', 'Le tag de destination doit être actif.');
  if (a.mergedIntoId) throw AppError.badRequest('TAG_MERGED', 'Ce tag a déjà été fusionné.');
  const rows = await db.execute<{ target: TagTarget; moved: number; duplicates: number }>(sql`
    select l.target, count(*)::int as moved,
      count(*) filter (where exists (select 1 from tag_links o where o.tag_id = ${targetId}::uuid and o.target = l.target
        and num_nonnulls(o.listing_id, o.candidate_id, o.course_id, o.page_id, o.product_id, o.inspiration_id) = 1
        and coalesce(o.listing_id, o.candidate_id, o.course_id, o.page_id, o.product_id, o.inspiration_id) = coalesce(l.listing_id, l.candidate_id, l.course_id, l.page_id, l.product_id, l.inspiration_id)))::int as duplicates
    from tag_links l where l.tag_id = ${sourceId}::uuid group by l.target order by l.target`);
  const lost = rows.rows.filter((r) => !FACETS_BY_TARGET[r.target].includes(b.facet));
  return {
    source: { id: a.id, slug: a.slug, label: a.labelFr, facet: a.facet },
    target: { id: b.id, slug: b.slug, label: b.labelFr, facet: b.facet },
    byTarget: rows.rows,
    moved: rows.rows.reduce((s, r) => s + r.moved - r.duplicates, 0),
    duplicates: rows.rows.reduce((s, r) => s + r.duplicates, 0),
    /** Contenus dont le type n'accepte pas la facette de destination : liaisons retirées. */
    dropped: lost.reduce((s, r) => s + r.moved, 0),
  };
}

/** Fusion A → B en une transaction : liaisons réaffectées sans doublon, libellé et synonymes de A conservés en synonymes de B. */
export async function merge(db: Db, sourceId: string, targetId: string, actorId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select id from tags where id in (${sourceId}::uuid, ${targetId}::uuid) for update`);
    const preview = await mergePreview(tx, sourceId, targetId);
    const [a, b] = [await getTagOr404(tx, sourceId), await getTagOr404(tx, targetId)];
    const allowed = (Object.keys(FACETS_BY_TARGET) as TagTarget[]).filter((k) => FACETS_BY_TARGET[k].includes(b.facet));
    // Liaisons sans doublon : réaffectées ; doublons et types refusant la facette : supprimés
    await tx.execute(sql`
      update tag_links l set tag_id = ${targetId}::uuid
      where l.tag_id = ${sourceId}::uuid and l.target in (${sql.join(allowed.map((t) => sql`${t}::tag_target`), sql`, `)})
        and not exists (select 1 from tag_links o where o.tag_id = ${targetId}::uuid and o.target = l.target
          and coalesce(o.listing_id, o.candidate_id, o.course_id, o.page_id, o.product_id, o.inspiration_id) = coalesce(l.listing_id, l.candidate_id, l.course_id, l.page_id, l.product_id, l.inspiration_id))`);
    await tx.delete(tagLinks).where(eq(tagLinks.tagId, sourceId));
    const synonyms = normSynonyms([...b.synonyms, a.norm, ...a.synonyms], b.norm);
    const sourceKeys = [...new Set([...b.sourceKeys, ...a.sourceKeys])];
    await tx.update(tags).set({ status: 'archived', mergedIntoId: targetId, sourceKeys: [], synonyms: [] }).where(eq(tags.id, sourceId));
    await tx.update(tags).set({ synonyms, sourceKeys }).where(eq(tags.id, targetId));
    await tx.update(tags).set({ mergedIntoId: targetId }).where(eq(tags.mergedIntoId, sourceId));
    await syncLegacyColumns(tx, targetId);
    await audit(tx, { actorId, action: 'tag.merged', targetType: 'tag', targetId: sourceId, meta: { into: targetId, from: a.slug, to: b.slug, moved: preview.moved, duplicates: preview.duplicates } });
    return preview;
  });
}

/** Les colonnes texte des articles et de la galerie gardent la liste des slugs (filtres et articles liés existants). */
export async function syncLegacyColumns(db: DbOrTx, tagId?: string) {
  const scopePages = tagId ? sql`and exists (select 1 from tag_links x where x.page_id = a.page_id and x.tag_id = ${tagId}::uuid)` : sql``;
  const scopeInsp = tagId ? sql`and exists (select 1 from tag_links x where x.inspiration_id = i.id and x.tag_id = ${tagId}::uuid)` : sql``;
  await db.execute(sql`update media_article_meta a set tags = coalesce((select array_agg(distinct t.slug order by t.slug) from tag_links l join tags t on t.id = l.tag_id where l.page_id = a.page_id and t.status = 'active'), '{}') where true ${scopePages}`);
  await db.execute(sql`update inspirations i set tags = coalesce((select array_agg(distinct t.slug order by t.slug) from tag_links l join tags t on t.id = l.tag_id where l.inspiration_id = i.id and t.status = 'active'), '{}') where true ${scopeInsp}`);
}
