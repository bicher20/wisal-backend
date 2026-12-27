import { resolveStaffTags, setContentTags, tagFilterConditions, tagsOfOne } from '../tags/tags.service.js';
import { textOf } from '../content/content.service.js';
import { and, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { cmsPages, mediaArticleMeta, mediaCategories, users } from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { audit } from '../audit/audit.service.js';
import { nouvelleAdresse, pageDeplacee } from '../cms/cms.adresses.js';
import { createCatalogCategory, deleteCatalogCategory, resolveCatalogSlug, updateCatalogCategory } from '../taxonomy/catalog.js';
import type { ArticleType } from './media.schema.js';
import { textMatch, textRank } from '../search/search.sql.js';

type Page = typeof cmsPages.$inferSelect;
type Block = { type: string; [k: string]: unknown };
export type Source = { label: string; url: string };

/** Adresse publique sur le site : /media/<slug> pour un article, /media/guides/<slug> pour un guide. */
export const articlePath = (type: string, slug: string) => (type === 'guide' ? `/media/guides/${slug}` : `/media/${slug}`);

const WORDS_PER_MINUTE = 220;
const stripHtml = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');

/** Texte lisible d'une page (pour le temps de lecture) : titres, paragraphes, FAQ, cartes. */
export function plainText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  const parts: string[] = [];
  for (const b of blocks as Block[]) {
    if (b.type === 'rich_text' && typeof b.html === 'string') parts.push(stripHtml(b.html));
    else if (b.type === 'faq' && Array.isArray(b.items)) for (const i of b.items as { question: string; answer: string }[]) parts.push(i.question, stripHtml(i.answer));
    else if (b.type === 'cards' && Array.isArray(b.items)) for (const i of b.items as { title: string; text?: string }[]) parts.push(i.title, i.text ?? '');
    else for (const k of ['title', 'subtitle', 'text', 'caption'] as const) if (typeof b[k] === 'string') parts.push(b[k] as string);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function readingMinutes(blocks: unknown): number {
  const words = plainText(blocks).split(' ').filter(Boolean).length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

const cover = (key: string | null) => (key ? { large: storage.publicUrl(`${key}-lg.webp`), small: storage.publicUrl(`${key}-sm.webp`) } : null);
// Wisal Media est publié en français (les autres langues du CMS servent aux pages légales pour l'instant)
export const isPublished = and(inArray(cmsPages.type, ['article', 'guide']), eq(cmsPages.status, 'published'), eq(cmsPages.locale, 'fr'));

const cardColumns = {
  id: cmsPages.id,
  type: cmsPages.type,
  slug: cmsPages.slug,
  title: cmsPages.title,
  excerpt: cmsPages.excerpt,
  coverKey: cmsPages.coverKey,
  rubric: cmsPages.rubric,
  blocks: cmsPages.blocks,
  publishedAt: cmsPages.publishedAt,
  categorySlug: mediaCategories.slug,
  categoryName: mediaCategories.name,
  tags: mediaArticleMeta.tags,
  featured: mediaArticleMeta.featured,
  isExample: cmsPages.isExample,
};

type CardRow = { id: string; type: Page['type']; slug: string; title: string; excerpt: string | null; coverKey: string | null; rubric: Page['rubric']; blocks: unknown; publishedAt: Date | null; categorySlug: string | null; categoryName: string | null; tags: string[] | null; featured: boolean | null; isExample: boolean };

function toCard(r: CardRow) {
  return {
    isExample: r.isExample,
    type: r.type as ArticleType,
    slug: r.slug,
    path: articlePath(r.type, r.slug),
    title: r.title,
    excerpt: r.excerpt,
    cover: cover(r.coverKey),
    rubric: r.rubric,
    category: r.categorySlug ? { slug: r.categorySlug, name: r.categoryName! } : null,
    tags: r.tags ?? [],
    featured: r.featured ?? false,
    readingMinutes: readingMinutes(r.blocks),
    publishedAt: r.publishedAt,
  };
}

const baseQuery = (db: Db) =>
  db.select(cardColumns).from(cmsPages).leftJoin(mediaArticleMeta, eq(mediaArticleMeta.pageId, cmsPages.id)).leftJoin(mediaCategories, eq(mediaCategories.id, mediaArticleMeta.categoryId));

/** Liste publique : filtres rubrique éditoriale, mot-clé, recherche plein texte (français), mise en avant. */
export async function listArticles(db: Db, f: { type: ArticleType | 'all'; category?: string | undefined; tag?: string[] | undefined; q?: string | undefined; featured?: 'true' | 'false' | undefined; page: number; perPage: number }) {
  const where: SQL[] = [isPublished!];
  if (f.type !== 'all') where.push(eq(cmsPages.type, f.type));
  if (f.category) where.push(eq(mediaCategories.slug, (await resolveCatalogSlug(db, 'media.category', f.category))?.slug ?? f.category));
  if (f.tag?.length) where.push(...(await tagFilterConditions(db, 'page', f.tag, sql`${cmsPages.id}`)));
  if (f.featured) where.push(f.featured === 'true' ? eq(mediaArticleMeta.featured, true) : sql`coalesce(${mediaArticleMeta.featured}, false) = false`);
  // Recherche L8 : plein texte indexé (titre, chapô, blocs ; français sans accents), titre par trigrammes (fautes de frappe), mot-clé exact
  const searchCols = { vector: cmsPages.searchVector, text: cmsPages.searchText };
  if (f.q) where.push(sql`(${textMatch(searchCols, f.q)} or ${f.q.toLowerCase()} = any(coalesce(${mediaArticleMeta.tags}, '{}')))`);
  const cond = and(...where);
  // Avec une recherche : les plus pertinents d'abord, puis les plus récents
  const order = f.q ? [sql`${textRank(searchCols, f.q)} desc`, desc(cmsPages.publishedAt), desc(cmsPages.id)] : [desc(cmsPages.publishedAt), desc(cmsPages.id)];
  const [rows, [count]] = await Promise.all([
    baseQuery(db).where(cond).orderBy(...order).limit(f.perPage).offset((f.page - 1) * f.perPage),
    db.select({ n: sql<number>`count(*)::int` }).from(cmsPages).leftJoin(mediaArticleMeta, eq(mediaArticleMeta.pageId, cmsPages.id)).leftJoin(mediaCategories, eq(mediaCategories.id, mediaArticleMeta.categoryId)).where(cond),
  ]);
  const total = count?.n ?? 0;
  return { items: rows.map(toCard), total, page: f.page, perPage: f.perPage, pages: Math.max(1, Math.ceil(total / f.perPage)) };
}

/** Article publié complet : contenu, auteur, rubrique, sources, FAQ extraite (FAQPage) et articles liés. */
export async function getArticle(db: Db, type: ArticleType, slug: string) {
  const [p] = await db
    .select({ page: cmsPages, meta: mediaArticleMeta, category: { slug: mediaCategories.slug, name: mediaCategories.name }, authorFirst: users.firstName, authorLast: users.lastName })
    .from(cmsPages)
    .leftJoin(mediaArticleMeta, eq(mediaArticleMeta.pageId, cmsPages.id))
    .leftJoin(mediaCategories, eq(mediaCategories.id, mediaArticleMeta.categoryId))
    .leftJoin(users, eq(users.id, cmsPages.authorId))
    .where(and(eq(cmsPages.type, type), eq(cmsPages.slug, slug), eq(cmsPages.status, 'published'), eq(cmsPages.locale, 'fr')));
  if (!p) {
    const vers = await nouvelleAdresse(db, type, slug);
    throw vers ? pageDeplacee(vers) : AppError.notFound('Article introuvable.');
  }
  // Les blocs image (et l'image d'un bandeau) portent une clé de stockage : on ajoute leurs adresses publiques
  const blocks = ((Array.isArray(p.page.blocks) ? p.page.blocks : []) as Block[]).map((b) => (typeof b.image === 'string' ? { ...b, imageUrl: cover(b.image) } : b));
  const faq = blocks.filter((b) => b.type === 'faq').flatMap((b) => (b.items as { question: string; answer: string }[]) ?? []);
  return {
    type,
    isExample: p.page.isExample,
    slug: p.page.slug,
    path: articlePath(type, p.page.slug),
    title: p.page.title,
    excerpt: p.page.excerpt,
    cover: cover(p.page.coverKey),
    rubric: p.page.rubric,
    blocks,
    seo: p.page.seo,
    category: p.category ? { slug: p.category.slug, name: p.category.name } : null,
    tags: p.meta?.tags ?? [],
    /** Tags actifs avec libellé (puces cliquables vers /tags/<slug>). */
    tagItems: await tagsOfOne(db, 'page', p.page.id),
    id: p.page.id,
    sources: (p.meta?.sources as Source[] | undefined) ?? [],
    featured: p.meta?.featured ?? false,
    author: p.authorFirst ? { name: `${p.authorFirst} ${p.authorLast ?? ''}`.trim() } : { name: textOf('api.media.redaction') },
    readingMinutes: readingMinutes(blocks),
    faq,
    publishedAt: p.page.publishedAt,
    updatedAt: p.page.updatedAt,
    related: await relatedArticles(db, p.page.id, p.meta?.categoryId ?? null, p.meta?.tags ?? []),
  };
}

/** Jusqu'à 3 lectures liées : même rubrique éditoriale d'abord, puis mots-clés communs, puis les plus récentes. */
export async function relatedArticles(db: Db, pageId: string, categoryId: string | null, tags: string[], limit = 3) {
  const score = sql<number>`(case when ${categoryId}::uuid is not null and ${mediaArticleMeta.categoryId} = ${categoryId}::uuid then 2 else 0 end) + coalesce(cardinality(array(select unnest(${mediaArticleMeta.tags}) intersect select jsonb_array_elements_text(${JSON.stringify(tags)}::jsonb))), 0)`;
  const rows = await baseQuery(db)
    .where(and(isPublished!, ne(cmsPages.id, pageId)))
    .orderBy(desc(score), desc(cmsPages.publishedAt))
    .limit(limit);
  return rows.map(toCard);
}

export async function listCategories(db: Db) {
  return db
    .select({
      id: mediaCategories.id,
      slug: mediaCategories.slug,
      name: mediaCategories.name,
      description: mediaCategories.description,
      sortOrder: mediaCategories.sortOrder,
      // Nombre d'articles et de guides publiés dans la rubrique
      count: sql<number>`count(${cmsPages.id})::int`,
    })
    .from(mediaCategories)
    .leftJoin(mediaArticleMeta, eq(mediaArticleMeta.categoryId, mediaCategories.id))
    .leftJoin(cmsPages, and(eq(cmsPages.id, mediaArticleMeta.pageId), isPublished))
    // Vue (taxonomie, #50) : pas de clé primaire, toutes les colonnes lues sont regroupées
    .groupBy(mediaCategories.id, mediaCategories.slug, mediaCategories.name, mediaCategories.description, mediaCategories.sortOrder)
    .orderBy(mediaCategories.sortOrder, mediaCategories.name);
}

/**
 * Rubrique par adresse. Une rubrique fusionnée dans une autre (écran « Catégories ») renvoie `redirectTo` :
 * le site redirige l'ancienne adresse en 301 vers la nouvelle (SEO conservé).
 */
export async function getCategory(db: Db, slug: string) {
  const t = await resolveCatalogSlug(db, 'media.category', slug);
  if (!t || t.status !== 'active') throw AppError.notFound('Rubrique introuvable.');
  if (t.slug !== slug) return { redirectTo: t.slug };
  return { slug: t.slug, name: t.labelFr, description: t.description, seoTitle: t.seoTitle, seoDescription: t.seoDescription };
}

/** Plan du site Media : articles, guides et rubriques non vides (consommé par le sitemap.xml du site). */
export async function sitemap(db: Db) {
  const pages = await db.select({ type: cmsPages.type, slug: cmsPages.slug, updatedAt: cmsPages.updatedAt, seo: cmsPages.seo }).from(cmsPages).where(isPublished);
  const cats = (await listCategories(db)).filter((c) => c.count > 0);
  return [
    { path: '/media', lastmod: pages.reduce<Date | null>((m, p) => (!m || p.updatedAt > m ? p.updatedAt : m), null) },
    ...pages.filter((p) => !(p.seo as { noindex?: boolean }).noindex).map((p) => ({ path: articlePath(p.type, p.slug), lastmod: p.updatedAt })),
    ...cats.map((c) => ({ path: `/media/categorie/${c.slug}`, lastmod: null })),
  ];
}

// ------------------------------------------------------------------ Rédaction

// Rubriques éditoriales : termes de la taxonomie (schéma `media.category`, #50), mêmes identifiants et adresses
const categoryRow = async (db: Db, id: string) => (await db.select().from(mediaCategories).where(eq(mediaCategories.id, id)))[0]!;

export async function createCategory(db: Db, data: { slug: string; name: string; description?: string | null | undefined; sortOrder?: number | undefined }, actorId: string) {
  const t = await createCatalogCategory(db, 'media.category', { name: data.name, slug: data.slug, description: data.description ?? null, position: data.sortOrder ?? 0 }, actorId);
  await audit(db, { actorId, action: 'media.category_created', targetType: 'media_category', targetId: t.id });
  return categoryRow(db, t.id);
}

export async function updateCategory(db: Db, id: string, data: { slug?: string | undefined; name?: string | undefined; description?: string | null | undefined; sortOrder?: number | undefined }, actorId: string) {
  try {
    await updateCatalogCategory(db, 'media.category', id, { name: data.name, slug: data.slug, description: data.description, position: data.sortOrder }, actorId);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') throw AppError.notFound('Rubrique introuvable.');
    if (e instanceof AppError && e.code === 'SLUG_TAKEN') throw AppError.conflict('SLUG_TAKEN', 'Cette adresse de rubrique est déjà utilisée.');
    throw e;
  }
  await audit(db, { actorId, action: 'media.category_updated', targetType: 'media_category', targetId: id });
  return categoryRow(db, id);
}

/**
 * Suppression : les articles de la rubrique restent publiés, sans rubrique.
 * (La taxonomie refuse de supprimer une catégorie utilisée : on détache d'abord les articles, comme avant la fusion.)
 */
export async function deleteCategory(db: Db, id: string, actorId: string) {
  const [c] = await db.select({ id: mediaCategories.id }).from(mediaCategories).where(eq(mediaCategories.id, id));
  if (!c) throw AppError.notFound('Rubrique introuvable.');
  await db.update(mediaArticleMeta).set({ categoryId: null }).where(eq(mediaArticleMeta.categoryId, id));
  await deleteCatalogCategory(db, 'media.category', id, actorId);
  await audit(db, { actorId, action: 'media.category_deleted', targetType: 'media_category', targetId: id });
}

async function articlePage(db: Db, pageId: string) {
  const [p] = await db.select({ id: cmsPages.id, type: cmsPages.type }).from(cmsPages).where(eq(cmsPages.id, pageId));
  if (!p) throw AppError.notFound('Article introuvable.');
  if (p.type !== 'article' && p.type !== 'guide') throw AppError.badRequest('NOT_AN_ARTICLE', 'Seuls les articles et les guides ont des métadonnées Media.');
  return p;
}

export async function getMeta(db: Db, pageId: string) {
  await articlePage(db, pageId);
  const [m] = await db.select().from(mediaArticleMeta).where(eq(mediaArticleMeta.pageId, pageId));
  return { ...(m ?? { pageId, categoryId: null, tags: [], sources: [], featured: false, updatedAt: null }), tagItems: await tagsOfOne(db, 'page', pageId) };
}

export async function setMeta(db: Db, pageId: string, data: { categoryId: string | null; tags: string[]; sources: Source[]; featured: boolean }, actorId: string) {
  await articlePage(db, pageId);
  if (data.categoryId) {
    const [c] = await db.select({ id: mediaCategories.id }).from(mediaCategories).where(eq(mediaCategories.id, data.categoryId));
    if (!c) throw AppError.badRequest('UNKNOWN_CATEGORY', 'Rubrique inconnue.');
  }
  return db.transaction(async (tx) => {
    const chosen = await resolveStaffTags(tx, 'page', data.tags, 'theme', actorId);
    const values = { ...data, tags: chosen.map((t) => t.slug) };
    const [m] = await tx
      .insert(mediaArticleMeta)
      .values({ pageId, ...values })
      .onConflictDoUpdate({ target: mediaArticleMeta.pageId, set: values })
      .returning();
    await setContentTags(tx, 'page', pageId, { manual: chosen });
    await audit(tx, { actorId, action: 'media.meta_updated', targetType: 'cms_page', targetId: pageId });
    return { ...m!, tagItems: await tagsOfOne(tx, 'page', pageId) };
  });
}
