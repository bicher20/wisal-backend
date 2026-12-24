import pg from 'pg';

export const HOTES_LOCAUX = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * La préparation des tests efface la base entière : elle n'accepte qu'une base de test, sur cette machine (A14-7).
 * Nom attendu : le mot « test » entre séparateurs (wisal_test en CI, wisal_test_b3 sur le banc). L'hôte et le nom sont ceux
 * que le pilote utilisera vraiment (paramètres d'adresse compris).
 */
export function verifierBaseDeTest(url: string): string {
  const { host, database } = new pg.Client({ connectionString: url });
  if (!HOTES_LOCAUX.has(host)) throw new Error(`Tests refusés : l’hôte « ${host} » n’est pas local. La préparation des tests efface la base entière (TEST_DATABASE_URL).`);
  if (!/(^|[_-])test([_-]|$)/i.test(database ?? '')) throw new Error(`Tests refusés : « ${database} » n’est pas une base de test (nom attendu : wisal_test ou wisal_test_…). La préparation des tests efface la base entière (TEST_DATABASE_URL).`);
  return url;
}
