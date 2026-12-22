import { sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { norm } from '../../db/search-types.js';

/**
 * Briques SQL de la recherche PostgreSQL (lot L8, décision du 22/12/2026), sans moteur externe :
 * - plein texte : colonne `search_vector` (tsvector généré, configuration `french` appliquée à un texte sans accents) ;
 * - trigrammes (`pg_trgm`) : colonne `search_text` (minuscules, sans accents) pour les sous-chaînes et les fautes de frappe.
 * Chaque condition est utilisable par un index GIN ; la requête de l'utilisateur est toujours passée en paramètre.
 */

/** Échappe `%`, `_` et `\` : la saisie est cherchée telle quelle dans un motif LIKE. */
export const likeEscape = (q: string) => q.replace(/[%_\\]/g, (m) => `\\${m}`);

/** Requête plein texte (syntaxe « web » : guillemets, `-mot`, `or`), français, sans accents. */
export const tsQuery = (q: string): SQL => sql`websearch_to_tsquery('french', wisal_unaccent(${q}))`;

/** Sous-chaîne sans accents ni casse (index trigramme sur `column`). */
export const containsText = (column: AnyPgColumn, q: string): SQL => sql`${column} like '%' || ${norm(likeEscape(q))} || '%'`;

/**
 * Mot proche malgré une faute de frappe : `word_similarity` ≥ `pg_trgm.word_similarity_threshold` (0,6 par défaut),
 * opérateur `<%` servi par l'index trigramme de `column`.
 */
export const similarWords = (column: AnyPgColumn, q: string): SQL => sql`${norm(q)} <% ${column}`;

/** Correspondance complète : plein texte OU sous-chaîne OU mot proche. */
export function textMatch(cols: { vector: AnyPgColumn; text: AnyPgColumn }, q: string): SQL {
  return sql`(${cols.vector} @@ ${tsQuery(q)} or ${containsText(cols.text, q)} or ${similarWords(cols.text, q)})`;
}

/**
 * Score de pertinence : rang plein texte (pondéré A > B > C > D, normalisé par la longueur du document)
 * + proximité trigramme du meilleur mot. Un titre qui contient la recherche passe devant une description qui la cite.
 */
export function textRank(cols: { vector: AnyPgColumn; text: AnyPgColumn }, q: string): SQL<number> {
  return sql<number>`(ts_rank_cd(${cols.vector}, ${tsQuery(q)}, 1) + word_similarity(${norm(q)}, ${cols.text}))`;
}
