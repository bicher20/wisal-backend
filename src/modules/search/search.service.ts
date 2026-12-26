import { and, desc, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { listings } from '../../db/schema.js';
import { norm } from '../../db/search-types.js';
import { isLive } from '../listings/listings.service.js';
import type { SuggestQuery } from './search.schema.js';
import { SUGGEST_RUBRICS } from './search.schema.js';
import { containsText, likeEscape, nearCandidates, SEUIL_PROCHE, similarWords, wholeWords } from './search.sql.js';

const MAX_CITIES = 5;
/** Écart sous lequel deux proximités sont égales : elles valent des fractions de petits entiers. */
const EGAL = 1e-6;
/** Annonces récentes regardées d'abord : assez pour un mot courant, sans coût notable pour un mot rare. */
const RECENTES = 300;

/**
 * Suggestions de recherche (L8) : titres d'annonces et villes proches de la saisie, par trigrammes.
 * Uniquement des annonces publiées et non expirées ; seuls des champs déjà publics sur les cartes de résultats
 * (titre, adresse de l'annonce, rubrique, ville) sont renvoyés, et les villes sous forme de nombre d'annonces.
 */
export async function suggest(db: Db, f: SuggestQuery) {
  const rubrics = f.rubric ? [f.rubric] : [...SUGGEST_RUBRICS];
  const items = await suggestTitles(db, f, rubrics);
  return { items, cities: await suggestCities(db, f.q, rubrics) };
}

/**
 * Les `limit` annonces les plus proches, puis les plus récentes. Calculer la proximité de chaque annonce trouvée coûte cher (« ca » en
 * trouve 20 000 sur 50 000) : les annonces récentes suffisent souvent à remplir la liste, quand il est sûr que rien n'est plus proche.
 *
 * Avec `u` trigrammes dans la saisie, la proximité vaut au plus 1 (mot entier), et au plus (u - 1) / u s'il manque un trigramme : c'est
 * la valeur d'un mot commencé (« casa » pour « casablanca »). À valeur égale, la plus récente passe devant.
 * 1. Assez d'annonces récentes à 1 : aucune autre ne peut passer devant.
 * 2. Sinon, pour un seul mot : celles qui dépassent (u - 1) / u ont tous ses trigrammes, l'index les trouve vite ; puis les récentes à
 *    cette valeur.
 * 3. Sinon, recherche complète.
 */
async function suggestTitles(db: Db, f: SuggestQuery, rubrics: SuggestQuery['rubric'][]) {
  const base = and(inArray(listings.rubric, rubrics as (typeof SUGGEST_RUBRICS)[number][]), isLive());
  const columns = { id: listings.id, rubric: listings.rubric, slug: listings.slug, title: listings.title, city: listings.city };
  const recent = [desc(listings.publishedAt), desc(listings.id)];
  const proximite = sql<number>`word_similarity(${norm(f.q)}, ${listings.searchText})`;
  const rendre = (rows: { rubric: string; slug: string; title: string; city: string }[]) => rows.map(({ rubric, slug, title, city }) => ({ rubric, slug, title, city }));

  const { rows: [info] } = await db.execute<{ u: number }>(sql`select cardinality(show_trgm(${norm(f.q)}))::int as u`);
  const { u } = info!;
  if (u > 0) {
    const vues = db.$with('vues').as(db.select({ ...columns, texte: listings.searchText, date: listings.publishedAt }).from(listings).where(base).orderBy(...recent).limit(RECENTES));
    const recentes = await db
      .with(vues)
      .select({ id: vues.id, rubric: vues.rubric, slug: vues.slug, title: vues.title, city: vues.city, p: sql<number>`word_similarity(${norm(f.q)}, ${vues.texte})`.as('p') })
      .from(vues)
      .orderBy(desc(vues.date), desc(vues.id));
    const entieres = recentes.filter((r) => r.p >= 1 - EGAL).slice(0, f.limit);
    if (entieres.length === f.limit) return rendre(entieres);

    const debut = (u - 1) / u;
    const commencees = recentes.filter((r) => Math.abs(r.p - debut) < EGAL);
    // Sous le seuil habituel, une annonce proche n'est pas forcément un résultat
    if (!/\s/.test(f.q) && debut - EGAL >= SEUIL_PROCHE && commencees.length >= f.limit) {
      const meilleures = await db.transaction(async (tx) => {
        // Seuil de l'opérateur `<%`, pour cette transaction seulement
        await tx.execute(sql`select set_config('pg_trgm.word_similarity_threshold', ${String(debut + EGAL)}, true)`);
        return tx.select(columns).from(listings).where(and(base, similarWords(listings.searchText, f.q))).orderBy(desc(proximite), ...recent).limit(f.limit);
      });
      return rendre([...meilleures, ...commencees].slice(0, f.limit));
    }
  }
  const contient = containsText(listings.searchText, f.q);
  const candidates = nearCandidates(listings.searchText, f.q);
  // Proximité calculée une fois par annonce, puis filtrée et triée
  const { rows } = await db.execute<{ rubric: string; slug: string; title: string; city: string }>(sql`
    with mesurees as materialized (
      select ${listings.id} as id, ${listings.rubric} as rubric, ${listings.slug} as slug, ${listings.title} as title, ${listings.city} as city, ${listings.publishedAt} as date,
        ${candidates ? contient : sql`true`} as contient, case when ${wholeWords(listings.searchText, f.q)} then 1::real else ${proximite} end as p
      from ${listings} where ${and(base, or(contient, candidates ?? similarWords(listings.searchText, f.q)))}
    )
    select rubric, slug, title, city from mesurees where contient or p::float8 >= ${SEUIL_PROCHE}::float8
    order by p desc, date desc, id desc limit ${f.limit}`);
  return rendre(rows);
}

/**
 * Villes : début du nom ou nom proche (faute de frappe), regroupées sans tenir compte de la casse. Les noms de villes sont lus un par un
 * dans l'index, sans parcourir les annonces ; seules les annonces des villes retenues sont comptées.
 */
async function suggestCities(db: DbOrTx, q: string, rubrics: SuggestQuery['rubric'][]) {
  const suivante = (apres: SQL) => sql`(select min(l.city) from listings l where l.rubric = v.rubric and l.status = 'published' ${apres})`;
  const ville = norm(sql`v.city`);
  const { rows } = await db.execute<{ name: string; count: number }>(sql`
    with recursive v(rubric, city) as (
      select v.rubric, ${suivante(sql``)} from unnest(${sql.param(`{${rubrics.join(',')}}`)}::rubric[]) as v(rubric)
      union all
      select v.rubric, ${suivante(sql`and l.city > v.city`)} from v where v.city is not null
    ),
    proches as materialized (
      select v.rubric, v.city from v where v.city is not null and (${ville} like ${norm(likeEscape(q))} || '%' or ${norm(q)} <% ${ville})
    )
    select min(${listings.city}) as name, count(*)::int as count
    from proches join ${listings} on ${listings.rubric} = proches.rubric and ${listings.city} = proches.city
    where ${isLive()}
    group by lower(${listings.city})
    order by 2 desc, 1
    limit ${MAX_CITIES}`);
  return rows;
}
