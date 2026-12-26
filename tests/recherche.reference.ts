/**
 * Recherche telle qu'elle était avant l'optimisation du lot PERF (24/12/2026) : une requête simple, qui calcule tout. Elle sert de
 * référence : la recherche actuelle doit rendre les mêmes annonces, dans le même ordre, avec les mêmes nombres.
 */
import { and, count, desc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../src/db/client.js';
import { listings } from '../src/db/schema.js';
import { norm } from '../src/db/search-types.js';
import { isLive } from '../src/modules/listings/listings.service.js';
import { containsText, likeEscape, similarWords, textMatch, textRank } from '../src/modules/search/search.sql.js';

const cols = { vector: listings.searchVector, text: listings.searchText };

export async function pageDeReference(db: Db, rubric: 'immo' | 'transfer' | 'career', q: string, page: number, perPage: number, city?: string) {
  const where = and(eq(listings.rubric, rubric), isLive(), city ? sql`lower(${listings.city}) = ${city.toLowerCase()}` : undefined, textMatch(cols, q));
  const rows = await db.select({ id: listings.id }).from(listings).where(where).orderBy(sql`${textRank(cols, q)} desc`, desc(listings.publishedAt), desc(listings.id)).limit(perPage).offset((page - 1) * perPage);
  const [t] = await db.select({ n: count() }).from(listings).where(where);
  return { ids: rows.map((r) => r.id), total: t!.n };
}

export async function suggestionsDeReference(db: Db, q: string, rubrics: ('immo' | 'transfer')[], limit: number) {
  const base = and(inArray(listings.rubric, rubrics), isLive());
  const items = await db
    .select({ rubric: listings.rubric, slug: listings.slug, title: listings.title, city: listings.city })
    .from(listings)
    .where(and(base, or(containsText(listings.searchText, q), similarWords(listings.searchText, q))))
    .orderBy(desc(sql`word_similarity(${norm(q)}, ${listings.searchText})`), desc(listings.publishedAt), desc(listings.id))
    .limit(limit);
  const byCity = db
    .select({ name: sql<string>`min(${listings.city})`.as('name'), count: sql<number>`count(*)::int`.as('n') })
    .from(listings)
    .where(base)
    .groupBy(sql`lower(${listings.city})`)
    .as('by_city');
  const city = norm(sql`${byCity.name}`);
  const cities = await db.select({ name: byCity.name, count: byCity.count }).from(byCity).where(sql`(${city} like ${norm(likeEscape(q))} || '%' or ${norm(q)} <% ${city})`).orderBy(desc(byCity.count), byCity.name).limit(5);
  return { items, cities };
}

/** Saisies courantes et pièges : mots entiers, mots commencés, fautes, accents, ponctuation, négation, expression, mot répété, autre alphabet. */
export const SAISIES = [
  'ca', 'pl', 'nu', 'de', 'casa', 'maari', 'maarif', 'Maârif', 'cabinet', 'cabinet équipé', 'cabinet equipe', 'plateau médical', 'plateau', 'medical', 'medica', 'local a louer gueliz', 'cabinnet', 'platau medical',
  'casablnca', 'teur', 'l’eau', "d'eau", 'cabinet cabinet', 'cabinet -louer', '"cabinet équipé"', 'cabinet or plateau', '100%', 'a_b', '120 m²', 'm²', 'œuvre', 'عيادة', '--', 'zzqxw', 'fauteuils', 'ascenseur', 'gu gu', 'équipé-cabinet', 'Fès', 'fes', 'el',
];
