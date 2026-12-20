/**
 * Pages catégories (#51, 19/12/2026) : une page par catégorie de rubrique, à adresse propre, pour les recherches
 * « métier + emploi », « type de local », « catégorie de matériel », « thème de formation ».
 *
 * - Catégories = termes actifs de la taxonomie (écran « Catégories » de l'admin) : libellé, adresse (slug), description
 *   (texte d'introduction), titre et description SEO y sont modifiables sans code.
 * - Décompte des contenus publiés (hors données d'exemple) ; sous le seuil réglable `seo.categoryMinItems`, la page
 *   existe mais reste en noindex et hors du plan du site (benchmark : Indeed, Leboncoin, Doctolib ne publient pas de
 *   pages catégories vides).
 * - Fournitures et Actualités ont déjà leurs pages catégories (`/supply?categorie=`, `/media/categorie/…`).
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { academyCourses, listings, products, taxonomyTerms } from '../../db/schema.js';
import { getSetting } from '../settings/settings.service.js';

export const CATEGORY_RUBRICS = ['immo', 'career', 'equip', 'academy'] as const;
export type CategoryRubric = (typeof CATEGORY_RUBRICS)[number];

const SCHEME: Record<CategoryRubric, string> = { immo: 'immo.category', career: 'career.profession', equip: 'equip.category', academy: 'academy.theme' };
/** Adresse publique de la page catégorie (site). */
export const CATEGORY_PATH: Record<CategoryRubric, (slug: string) => string> = {
  immo: (s) => `/immo/type/${s}`,
  career: (s) => `/career/metier/${s}`,
  equip: (s) => `/equip/categorie/${s}`,
  academy: (s) => `/academy/theme/${s}`,
};

export type CategoryPage = {
  rubric: CategoryRubric;
  code: string;
  slug: string;
  label: string;
  description: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  /** Catégorie parente (Équipement : sous-catégorie), sinon null. */
  parentSlug: string | null;
  count: number;
  indexable: boolean;
  lastmod: string | null;
  path: string;
};

type Count = { key: string; n: number; lastmod: Date | string | null };
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

/** Nombre de contenus publiés par code de catégorie (Équipement : par identifiant de terme). */
async function counts(db: Db, rubric: CategoryRubric): Promise<Count[]> {
  const live = sql`(${listings.expiresAt} is null or ${listings.expiresAt} > now())`;
  if (rubric === 'immo' || rubric === 'career') {
    return db
      .select({ key: listings.category, n: sql<number>`count(*)::int`, lastmod: sql<string>`max(${listings.updatedAt})` })
      .from(listings)
      .where(and(eq(listings.rubric, rubric), eq(listings.status, 'published'), eq(listings.isExample, false), live))
      .groupBy(listings.category);
  }
  if (rubric === 'academy') {
    return db
      .select({ key: academyCourses.theme, n: sql<number>`count(*)::int`, lastmod: sql<string>`max(${academyCourses.updatedAt})` })
      .from(academyCourses)
      .where(and(eq(academyCourses.status, 'published'), eq(academyCourses.isExample, false)))
      .groupBy(academyCourses.theme);
  }
  // Équipement : mêmes règles que le catalogue (produits publiés ; All Medical Dental masqué si désactivé)
  const amd = await getSetting(db, 'equip.allMedicalDental');
  const rows = await db
    .select({ key: products.categoryId, n: sql<number>`count(*)::int`, lastmod: sql<string>`max(${products.updatedAt})` })
    .from(products)
    .where(and(eq(products.status, 'published'), eq(products.isExample, false), amd.enabled ? undefined : sql`${products.source} <> 'all_medical_dental'`))
    .groupBy(products.categoryId);
  return rows.map((r) => ({ key: String(r.key), n: r.n, lastmod: r.lastmod }));
}

/** Pages catégories d'une rubrique (ou de toutes), avec le décompte et l'indexabilité. */
export async function categoryPages(db: Db, rubric?: CategoryRubric): Promise<{ items: CategoryPage[]; minItems: number }> {
  const minItems = await getSetting(db, 'seo.categoryMinItems');
  const items: CategoryPage[] = [];
  for (const r of rubric ? [rubric] : CATEGORY_RUBRICS) {
    const terms = await db
      .select()
      .from(taxonomyTerms)
      .where(and(eq(taxonomyTerms.scheme, SCHEME[r]), eq(taxonomyTerms.status, 'active'), isNull(taxonomyTerms.mergedIntoId), eq(taxonomyTerms.isExample, false)))
      .orderBy(asc(taxonomyTerms.sortOrder), asc(taxonomyTerms.labelFr));
    const byKey = new Map((await counts(db, r)).map((c) => [c.key, c]));
    const keyOf = (t: (typeof terms)[number]) => (r === 'equip' ? t.id : t.code);
    const slugById = new Map(terms.map((t) => [t.id, t.slug]));
    for (const t of terms) {
      // Une catégorie racine compte aussi les contenus de ses sous-catégories (comme le filtre du catalogue)
      const own = [t, ...terms.filter((c) => c.parentId === t.id)].map((x) => byKey.get(keyOf(x))).filter((c): c is Count => !!c);
      const count = own.reduce((s, c) => s + c.n, 0);
      const lastmod = own.map((c) => iso(c.lastmod)).reduce<string | null>((m, d) => (d && (!m || d > m) ? d : m), null);
      items.push({
        rubric: r,
        code: t.code,
        slug: t.slug,
        label: t.labelFr,
        description: t.description,
        seoTitle: t.seoTitle,
        seoDescription: t.seoDescription,
        parentSlug: t.parentId ? (slugById.get(t.parentId) ?? null) : null,
        count,
        indexable: count >= minItems,
        lastmod,
        path: CATEGORY_PATH[r](t.slug),
      });
    }
  }
  return { items, minItems };
}

/**
 * Catégories fusionnées (tech-05) : ancienne adresse → adresse de la catégorie qui l'a absorbée (chaîne de fusions suivie),
 * pour une redirection 301 côté site, comme pour les tags et les catégories d'Actualités.
 */
export async function categoryRedirects(db: Db, rubric?: CategoryRubric): Promise<{ rubric: CategoryRubric; from: string; to: string; path: string }[]> {
  const out: { rubric: CategoryRubric; from: string; to: string; path: string }[] = [];
  for (const r of rubric ? [rubric] : CATEGORY_RUBRICS) {
    const terms = await db.select({ id: taxonomyTerms.id, slug: taxonomyTerms.slug, status: taxonomyTerms.status, mergedIntoId: taxonomyTerms.mergedIntoId }).from(taxonomyTerms).where(eq(taxonomyTerms.scheme, SCHEME[r]));
    const byId = new Map(terms.map((t) => [t.id, t]));
    for (const t of terms) {
      if (!t.mergedIntoId) continue;
      let target = byId.get(t.mergedIntoId);
      for (let i = 0; target?.mergedIntoId && i < 10; i++) target = byId.get(target.mergedIntoId);
      if (target && target.status === 'active' && !target.mergedIntoId && target.slug !== t.slug) out.push({ rubric: r, from: t.slug, to: target.slug, path: CATEGORY_PATH[r](target.slug) });
    }
  }
  return out;
}

/** Entrées du plan du site : pages catégories indexables seulement. */
export async function categorySitemap(db: Db) {
  return (await categoryPages(db)).items.filter((c) => c.indexable).map((c) => ({ path: c.path, lastmod: c.lastmod }));
}

