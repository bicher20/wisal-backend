/**
 * SEO/GEO : plan du site par rubrique, pages villes, réglages SEO par rubrique, contenus sans description.
 *
 * Les rubriques livrées sur d'autres branches (Media, Lab, Design/Build, Supply…) sont lues en SQL brut
 * après vérification de l'existence de la table (`to_regclass`) : ce module fonctionne avant et après leur fusion.
 * Données d'exemple (`is_example`, démo client) : jamais dans le plan du site ni dans le décompte des pages villes / tags.
 */
import { sitemap as tagSitemap } from '../tags/tags.service.js';
import { categorySitemap } from './seo.categories.js';
import { and, asc, count, desc, eq, not, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { academyCourses, campusEvents, cmsPages, labProfiles, listings, organizations, products, proProfiles, supplyProducts } from '../../db/schema.js';
import { coursVisible } from '../academy/academy.service.js';
import { evenementAVenir } from '../career/career.service.js';
import { EXEMPLE } from '../confiance/confiance.js';
import { proVisible } from '../designbuild/designbuild.service.js';
import { publicProducts } from '../equip/equip.service.js';
import { labVisible } from '../lab/lab.service.js';
import { isLive } from '../listings/listings.service.js';
import { isPublished } from '../media/media.service.js';
import { fournitureVisible } from '../supply/supply.service.js';
import { getSetting } from '../settings/settings.service.js';
import { RUBRIC_PAGE_PREFIX } from '../cms/cms.schema.js';

export type SitemapEntry = { path: string; lastmod: string | null };

export const SITEMAP_SECTIONS = ['pages', 'immo', 'transfer', 'career', 'equip', 'academy', 'campus', 'media', 'lab', 'design', 'build', 'supply', 'villes', 'categories', 'tags'] as const;
export type SitemapSection = (typeof SITEMAP_SECTIONS)[number];

/** Rubriques qui ont des pages villes côté site (annonces géolocalisées par ville). */
export const CITY_RUBRICS = ['immo', 'transfer', 'career'] as const;
export type CityRubric = (typeof CITY_RUBRICS)[number];

/** Sous ce seuil d'annonces actives, la page ville existe mais n'est pas indexée (contenu trop mince). */
export const CITY_MIN_LISTINGS = 3;

const LISTING_PATH: Record<string, (slug: string) => string> = {
  immo: (s) => `/immo/annonce/${s}`,
  transfer: (s) => `/transfer/annonce/${s}`,
  career: (s) => `/career/${s}`,
};

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Adresse de ville : minuscules, sans accents (« Fès » → « fes », « Béni Mellal » → « beni-mellal »). */
export const citySlug = (city: string) =>
  city.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function tableExists(db: Db, table: string) {
  const r = await db.execute<{ t: string | null }>(sql`select to_regclass(${'public.' + table})::text as t`);
  return Boolean(r.rows[0]?.t);
}

async function rawEntries(db: Db, table: string, query: ReturnType<typeof sql>, toPath: (row: Record<string, unknown>) => string | null): Promise<SitemapEntry[]> {
  if (!(await tableExists(db, table))) return [];
  const r = await db.execute<Record<string, unknown>>(query);
  return r.rows.flatMap((row) => {
    const path = toPath(row);
    return path ? [{ path, lastmod: iso(row.updated_at as string) }] : [];
  });
}

/** Annonces publiées et non expirées (les offres d'emploi expirées sortent du plan du site). */
async function liveListings(db: Db, rubric: 'immo' | 'transfer' | 'career'): Promise<SitemapEntry[]> {
  const rows = await db
    .select({ slug: listings.slug, updatedAt: listings.updatedAt })
    .from(listings)
    .where(and(eq(listings.rubric, rubric), isLive(), not(EXEMPLE.listing())))
    .orderBy(desc(listings.updatedAt))
    .limit(45_000);
  return rows.map((r) => ({ path: LISTING_PATH[rubric]!(r.slug), lastmod: iso(r.updatedAt) }));
}

/** Pages du CMS hors Media (pages libres, FAQ, pages légales) ; les pages marquées noindex sont exclues. */
async function cmsEntries(db: Db): Promise<SitemapEntry[]> {
  const rows = await db
    .select({ type: cmsPages.type, slug: cmsPages.slug, locale: cmsPages.locale, updatedAt: cmsPages.updatedAt, seo: cmsPages.seo })
    .from(cmsPages)
    .where(and(eq(cmsPages.status, 'published'), eq(cmsPages.isExample, false), sql`${cmsPages.type} in ('page', 'faq', 'legal')`));
  const lang = (l: string) => (l === 'fr' ? '' : `/${l}`);
  return rows
    // Pages de blocs des rubriques (rubrique-*) : contenu affiché dans /finance, /career… jamais servi à leur adresse (tech-04)
    .filter((p) => !(p.seo as { noindex?: boolean }).noindex && !(p.type === 'page' && p.slug.startsWith(RUBRIC_PAGE_PREFIX)))
    .map((p) => {
      const base = p.type === 'faq' ? `/faq/${p.slug}` : p.type === 'page' && p.slug === 'accueil' ? '' : `/${p.slug}`;
      return { path: `${lang(p.locale)}${base}` || '/', lastmod: iso(p.updatedAt) };
    });
}

/** Combinaisons rubrique × ville avec le nombre d'annonces actives. */
export async function cities(db: Db, rubric?: CityRubric) {
  const rows = await db
    .select({ rubric: listings.rubric, city: listings.city, n: sql<number>`count(*)::int`, lastmod: sql<string>`max(${listings.updatedAt})` })
    .from(listings)
    .where(and(isLive(), not(EXEMPLE.listing()), rubric ? eq(listings.rubric, rubric) : sql`${listings.rubric} in ('immo', 'transfer', 'career')`))
    .groupBy(listings.rubric, listings.city)
    .orderBy(asc(listings.rubric), desc(sql`count(*)`));
  return rows.map((r) => ({ rubric: r.rubric as CityRubric, city: r.city, slug: citySlug(r.city), count: r.n, indexable: r.n >= CITY_MIN_LISTINGS, lastmod: iso(r.lastmod) }));
}

export async function sitemapSection(db: Db, section: SitemapSection): Promise<SitemapEntry[]> {
  switch (section) {
    case 'pages':
      return cmsEntries(db);
    case 'immo':
    case 'transfer':
    case 'career':
      return liveListings(db, section);
    case 'equip': {
      const rows = await db.select({ slug: products.slug, updatedAt: products.updatedAt }).from(products).where(and(eq(products.status, 'published'), not(EXEMPLE.product()))).limit(45_000);
      return rows.map((p) => ({ path: `/equip/${p.slug}`, lastmod: iso(p.updatedAt) }));
    }
    case 'academy':
      return rawEntries(db, 'academy_courses', sql`select slug, updated_at from academy_courses where status = 'published' and not ${EXEMPLE.course()} order by updated_at desc limit 45000`, (r) => `/academy/${r.slug}`);
    case 'campus':
      // Événements à venir ou récents (moins de 30 jours) : un événement passé n'a plus d'intérêt de recherche
      return rawEntries(db, 'campus_events', sql`select slug, updated_at from campus_events where status = 'published' and not is_example and starts_at > now() - interval '30 days' limit 45000`, (r) => `/campus/evenements/${r.slug}`);
    case 'media':
      return rawEntries(
        db,
        'media_article_meta',
        sql`select p.type, p.slug, p.updated_at from cms_pages p where p.status = 'published' and p.locale = 'fr' and p.type in ('article', 'guide') and not p.is_example and coalesce((p.seo->>'noindex')::boolean, false) = false order by p.updated_at desc limit 45000`,
        (r) => (r.type === 'guide' ? `/media/guides/${r.slug}` : `/media/${r.slug}`),
      );
    case 'lab':
      return rawEntries(db, 'lab_profiles', sql`select slug, updated_at from lab_profiles where published = true and not ${EXEMPLE.lab()} limit 45000`, (r) => `/lab/${r.slug}`);
    case 'design':
    case 'build':
      return rawEntries(
        db,
        'pro_profiles',
        section === 'design'
          ? sql`select slug, updated_at from pro_profiles where status = 'published' and not ${EXEMPLE.pro()} and 'design' = any(rubrics::text[]) limit 45000`
          : sql`select slug, updated_at from pro_profiles where status = 'published' and not ${EXEMPLE.pro()} and 'build' = any(rubrics::text[]) and not ('design' = any(rubrics::text[])) limit 45000`,
        (r) => `/${section}/pro/${r.slug}`,
      );
    case 'supply': {
      // Pages catégories (/supply?categorie=<slug>, indexables côté site) : seulement celles qui contiennent au moins
      // un produit actif, directement ou dans une sous-catégorie ; date = modification la plus récente de ces produits.
      const categories = await rawEntries(
        db,
        'supply_categories',
        sql`select c.slug, max(p.updated_at) as updated_at
            from supply_categories c
            join supply_categories leaf on leaf.id = c.id or leaf.parent_id = c.id
            join supply_products p on p.category_id = leaf.id and p.status = 'active' and not p.is_example
            group by c.id, c.slug, c.position
            order by c.position, c.slug`,
        (r) => `/supply?categorie=${encodeURIComponent(String(r.slug))}`,
      );
      const items = await rawEntries(db, 'supply_products', sql`select slug, updated_at from supply_products where status = 'active' and not is_example limit 45000`, (r) => `/supply/${r.slug}`);
      return [...categories, ...items];
    }
    case 'villes':
      return (await cities(db)).filter((c) => c.indexable).map((c) => ({ path: `/${c.rubric}/ville/${c.slug}`, lastmod: c.lastmod }));
    case 'categories':
      // Pages catégories (#51) au-dessus du seuil réglable `seo.categoryMinItems`
      return categorySitemap(db);
    case 'tags':
      // Pages tag indexables seulement (au moins 3 contenus publiés)
      return (await tagSitemap(db)).map((t) => ({ path: `/tags/${t.slug}`, lastmod: t.updatedAt ? new Date(t.updatedAt).toISOString() : null }));
  }
}

/** Index : une entrée par section non vide, avec la date de la modification la plus récente. */
export async function sitemapIndex(db: Db) {
  // Une section en erreur (table d'une branche pas encore migrée…) ne doit pas faire tomber tout le plan du site
  const all = await Promise.all(SITEMAP_SECTIONS.map(async (name) => ({ name, items: await sitemapSection(db, name).catch(() => [] as SitemapEntry[]) })));
  return all
    .filter((s) => s.items.length > 0)
    .map((s) => ({ name: s.name, count: s.items.length, lastmod: s.items.reduce<string | null>((m, i) => (i.lastmod && (!m || i.lastmod > m) ? i.lastmod : m), null) }));
}

export const rubricSeo = (db: Db) => getSetting(db, 'seo.rubrics');

/** Rapport « Contenus sans description » : pages publiées sans description SEO ni chapeau, et rubriques sans texte SEO. */
export async function missingDescriptions(db: Db) {
  const pages = await db
    .select({ id: cmsPages.id, type: cmsPages.type, slug: cmsPages.slug, locale: cmsPages.locale, title: cmsPages.title, excerpt: cmsPages.excerpt, seo: cmsPages.seo, status: cmsPages.status, updatedAt: cmsPages.updatedAt })
    .from(cmsPages)
    .where(sql`${cmsPages.status} in ('published', 'scheduled')`)
    .orderBy(desc(cmsPages.updatedAt));
  const items = pages
    .map((p) => {
      const seo = p.seo as { title?: string; description?: string; noindex?: boolean };
      const issues: string[] = [];
      if (seo.noindex) return null;
      if (!seo.description && !p.excerpt) issues.push('Aucune description');
      else if (!seo.description) issues.push('Description reprise du chapeau');
      if (seo.title && seo.title.length > 60) issues.push('Titre SEO trop long (> 60 caractères)');
      if (seo.description && (seo.description.length < 70 || seo.description.length > 160)) issues.push('Description hors 70 à 160 caractères');
      return issues.length ? { id: p.id, type: p.type, slug: p.slug, locale: p.locale, title: p.title, issues, updatedAt: p.updatedAt } : null;
    })
    .filter((x) => x !== null);
  const overrides = (await rubricSeo(db)) as Record<string, { description?: string } | undefined>;
  const rubricsWithout = ['immo', 'transfer', 'finance', 'equip', 'career', 'campus', 'academy', 'design', 'build', 'supply', 'lab', 'media'].filter((r) => !overrides[r]?.description);
  return { pages: items, rubricsWithoutDescription: rubricsWithout };
}

/**
 * Compteurs de la grille des rubriques de l'accueil : contenus visibles aujourd'hui, avec la condition même de chaque liste publique
 * sans filtre (27/12/2026 : une seule règle, le nombre de l'accueil est celui de la rubrique, encart « À la une » compris).
 * Les données d'exemple comptent comme sur les listes (jamais chargées en production).
 * Financement est un service (pas de liste) : pas de compteur.
 */
export async function rubricCounts(db: Db): Promise<Record<string, number>> {
  const n = { n: count() };
  const annonces = (rubric: CityRubric) => db.select(n).from(listings).where(and(eq(listings.rubric, rubric), isLive()));
  const pros = (rubric: 'design' | 'build') => db.select(n).from(proProfiles).innerJoin(organizations, eq(organizations.id, proProfiles.organizationId)).where(proVisible(rubric));
  const requetes = {
    immo: annonces('immo'),
    transfer: annonces('transfer'),
    career: annonces('career'),
    equip: db.select(n).from(products).where(await publicProducts(db)),
    academy: db.select(n).from(academyCourses).where(coursVisible()),
    design: pros('design'),
    build: pros('build'),
    supply: db.select(n).from(supplyProducts).where(fournitureVisible()),
    campus: db.select(n).from(campusEvents).where(and(eq(campusEvents.status, 'published'), evenementAVenir())),
    lab: db.select(n).from(labProfiles).innerJoin(organizations, eq(organizations.id, labProfiles.organizationId)).where(labVisible()),
    media: db.select(n).from(cmsPages).where(isPublished),
  };
  return Object.fromEntries(await Promise.all(Object.entries(requetes).map(async ([k, q]) => [k, (await q)[0]?.n ?? 0] as const)));
}
