import { and, desc, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { listings } from '../../db/schema.js';
import { norm } from '../../db/search-types.js';
import { isLive } from '../listings/listings.service.js';
import type { SuggestQuery } from './search.schema.js';
import { SUGGEST_RUBRICS } from './search.schema.js';
import { containsText, likeEscape, similarWords } from './search.sql.js';

const MAX_CITIES = 5;

/**
 * Suggestions de recherche (L8) : titres d'annonces et villes proches de la saisie, par trigrammes.
 * Uniquement des annonces publiées et non expirées ; seuls des champs déjà publics sur les cartes de résultats
 * (titre, adresse de l'annonce, rubrique, ville) sont renvoyés, et les villes sous forme de nombre d'annonces.
 */
export async function suggest(db: Db, f: SuggestQuery) {
  const rubrics = f.rubric ? [f.rubric] : [...SUGGEST_RUBRICS];
  const base = and(inArray(listings.rubric, rubrics), isLive());
  const score = sql<number>`word_similarity(${norm(f.q)}, ${listings.searchText})`;
  const items = await db
    .select({ rubric: listings.rubric, slug: listings.slug, title: listings.title, city: listings.city })
    .from(listings)
    .where(and(base, or(containsText(listings.searchText, f.q), similarWords(listings.searchText, f.q))))
    .orderBy(desc(score), desc(listings.publishedAt), desc(listings.id))
    .limit(f.limit);

  // Villes : début du nom ou nom proche (faute de frappe), regroupées sans tenir compte de la casse
  const city = norm(sql`${listings.city}`);
  const cities = await db
    .select({ name: sql<string>`min(${listings.city})`, count: sql<number>`count(*)::int` })
    .from(listings)
    .where(and(base, sql`(${city} like ${norm(likeEscape(f.q))} || '%' or ${norm(f.q)} <% ${city})`))
    .groupBy(sql`lower(${listings.city})`)
    .orderBy(desc(sql`count(*)`), sql`min(${listings.city})`)
    .limit(MAX_CITIES);

  return { items, cities };
}
