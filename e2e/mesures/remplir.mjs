// Remplit une base migrée et vide avec les données synthétiques (donnees.sql).
//   DATABASE_URL=postgresql://…/wisal_mesures node mesures/remplir.mjs [échelle]     échelle 1 par défaut : volumes complets
import { readFileSync } from 'node:fs';
import { ouvrirBase, publier, tableau } from './commun.mjs';

const echelle = Number(process.argv[2] ?? 1);
if (!(echelle > 0 && echelle <= 5)) throw new Error('Échelle attendue : un nombre entre 0 et 5');
const base = await ouvrirBase();
const debut = Date.now();
try {
  await base.query('begin');
  await base.query("select set_config('mesures.echelle', $1, true)", [String(echelle)]);
  const sql = readFileSync(new URL('donnees.sql', import.meta.url), 'utf8');
  await base.query(sql).catch((e) => {
    const avant = sql.slice(0, Number(e.position) || 0);
    throw new Error(`donnees.sql, ligne ${avant.split('\n').length} : ${e.message}${e.where ? ` (${e.where})` : ''}`);
  });
  await base.query('commit');
  // Statistiques et carte de visibilité à jour, comme après l'autovacuum et le VACUUM hebdomadaire du worker
  await base.query('vacuum (analyze)');
  const { rows } = await base.query(`select c.relname as nom, c.reltuples::bigint as lignes, pg_size_pretty(pg_table_size(c.oid)) as donnees, pg_size_pretty(pg_indexes_size(c.oid)) as index
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.reltuples > 0 and c.relname <> 'spatial_ref_sys' order by pg_total_relation_size(c.oid) desc limit 22`);
  const { rows: [t] } = await base.query('select pg_size_pretty(pg_database_size(current_database())) as taille, version() as version');
  publier('donnees', `### Données synthétiques (échelle ${echelle})\n\nBase de ${t.taille}, remplie en ${Math.round((Date.now() - debut) / 1000)} s. ${t.version.split(' on ')[0]}.\n\n<details><summary>Tables</summary>\n\n${tableau(['Table', 'Lignes', 'Données', 'Index'], rows.map((r) => [r.nom, r.lignes, r.donnees, r.index]))}\n\n</details>`, { echelle, ...t, tables: rows });
} finally {
  await base.end();
}
