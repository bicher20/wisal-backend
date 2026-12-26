// Où va le temps d'une recherche texte : chaque morceau mesuré à part, saisie par saisie, puis des variantes comparées à la recherche exacte.
//   node mesures/recherche.mjs            sur une base remplie par remplir.mjs ; voir README.md
// SQL écrit ici, et non relevé dans l'API : c'est la seule façon de séparer les morceaux. La référence est la requête simple, qui calcule tout.
// À la fin, la table des annonces est réécrite (ALTER TABLE, VACUUM FULL) : base jetable seulement.
import { arrondi, centile, ouvrirBase, publier, tableau } from './commun.mjs';

const SAISIES = ['cabinet équipé', 'plateau médical', 'cabinet', 'local à louer Guéliz', 'Maârif', 'fauteuils', 'cabinnet', 'platau medical', 'casablnca', 'rabat agdal', 'ascenseur gardien', 'villa'];
const PAGE = 24, FENETRE = 1000, ESSAIS = 5;
const base = await ouvrirBase();
await base.query('set jit = off');

/** Durée médiane (ms) d'une requête, lue par PostgreSQL lui-même : ni réseau, ni lecture du résultat. */
async function duree(sql, valeurs) {
  const t = [];
  for (let i = 0; i < ESSAIS; i++) {
    const { rows } = await base.query(`explain (analyze, timing off, buffers, format json) ${sql}`, valeurs);
    t.push(rows[0]['QUERY PLAN'][0]['Execution Time']);
  }
  return centile(t, 50);
}
const TS = "websearch_to_tsquery('french', wisal_unaccent($1))", N = 'wisal_unaccent(lower($1))';
const ligne = "l.rubric = 'immo' and l.status = 'published' and l.expires_at > now()";
const plein = `l.search_vector @@ ${TS}`, contient = `l.search_text like '%' || ${N} || '%'`, proche = `${N} <% l.search_text`;
const trouve = `(${plein} or ${contient} or ${proche})`;
const score = `ts_rank_cd(l.search_vector, ${TS}, 1) + word_similarity(${N}, l.search_text)`;
const ordre = 'desc, l.published_at desc, l.id desc';
const ids = async (sql, q) => (await base.query(sql, [q])).rows.map((r) => r.id);

const REFERENCE = `select l.id from listings l where ${ligne} and ${trouve} order by ${score} ${ordre} limit ${PAGE}`;
const TOTAL = `select count(*)::int as n from listings l where ${ligne} and ${trouve}`;
const VARIANTES = {
  [`rang des ${FENETRE} plus récentes, total exact`]: {
    page: `with t as materialized (select l.id, l.published_at from listings l where ${ligne} and ${trouve}), r as (select id from t order by published_at desc, id desc limit ${FENETRE})
      select l.id, (select count(*) from t) as n from r join listings l using (id) order by ${score} ${ordre} limit ${PAGE}`,
  },
  'ts_rank au lieu de ts_rank_cd': { page: `select l.id from listings l where ${ligne} and ${trouve} order by ts_rank(l.search_vector, ${TS}, 1) + word_similarity(${N}, l.search_text) ${ordre} limit ${PAGE}` },
  'plein texte seul (sans sous-chaîne ni mot proche)': { page: `select l.id from listings l where ${ligne} and ${plein} order by ${score} ${ordre} limit ${PAGE}`, total: `select count(*)::int as n from listings l where ${ligne} and ${plein}` },
};

async function morceaux(q) {
  await base.query('drop table if exists ids_trouves');
  await base.query(`create temp table ids_trouves as select l.id from listings l where ${ligne} and ${trouve}`, [q]).catch(async () => {
    // CREATE TABLE AS n'accepte pas de paramètre : la saisie, écrite ici, est échappée par PostgreSQL
    const { rows: [e] } = await base.query('select quote_literal($1) as l', [q]);
    await base.query(`create temp table ids_trouves as select l.id from listings l where ${ligne} and ${trouve}`.replaceAll('$1', () => e.l));
  });
  await base.query('analyze ids_trouves');
  const lire = (quoi, v = [q]) => duree(`select ${quoi} from ids_trouves join listings l using (id)`, v);
  const lecture = await lire('count(l.slug)', []), vecteur = await lire('sum(length(l.search_vector))', []);
  const net = async (quoi, moins) => Math.max(0, (await lire(quoi)) - moins);
  return {
    lecture,
    vecteur: Math.max(0, vecteur - lecture),
    rang: await net(`sum(ts_rank_cd(l.search_vector, ${TS}, 1))`, vecteur),
    rangSimple: await net(`sum(ts_rank(l.search_vector, ${TS}, 1))`, vecteur),
    proximite: await net(`sum(word_similarity(${N}, l.search_text))`, lecture),
    pleinTexte: await net(`count(*) filter (where ${plein})`, vecteur),
    sousChaine: await net(`count(*) filter (where ${contient})`, lecture),
    motProche: await net(`count(*) filter (where ${proche})`, lecture),
  };
}

const resultats = [];
for (const q of SAISIES) {
  const reference = await ids(REFERENCE, q), { rows: [{ n: total }] } = await base.query(TOTAL, [q]);
  const r = {
    q, total,
    page: await duree(REFERENCE, [q]),
    compter: await duree(TOTAL, [q]),
    uneAlaUne: await duree(`select distinct on (p.listing_id) p.id from listing_promotions p join listings l on l.id = p.listing_id where p.status = 'active' and p.starts_at <= now() and p.ends_at > now() and ${ligne} and ${trouve} order by p.listing_id, p.priority desc limit 200`, [q]),
    alaUneEnDeux: await duree(`with p as materialized (select listing_id from listing_promotions where status = 'active' and starts_at <= now() and ends_at > now()) select l.id from p join listings l on l.id = p.listing_id where ${ligne} and ${trouve}`, [q]),
    totalPlafonne: await duree(`select count(*) from (select 1 from listings l where ${ligne} and ${trouve} limit 1001) x`, [q]),
    ...(await morceaux(q)),
    variantes: {},
  };
  for (const [nom, v] of Object.entries(VARIANTES)) {
    const obtenus = await ids(v.page, q);
    r.variantes[nom] = {
      ms: await duree(v.page, [q]),
      communs: obtenus.filter((x) => reference.includes(x)).length,
      memeOrdre: JSON.stringify(obtenus) === JSON.stringify(reference),
      total: v.total ? (await base.query(v.total, [q])).rows[0].n : total,
    };
  }
  r.taillePage = reference.length;
  resultats.push(r);
  console.log(`« ${q} » : ${total} annonces, page ${arrondi(r.page)} ms`);
}

// ---------------------------------------------------------------- Vecteur gardé dans la ligne au lieu de la table annexe (TOAST)
const horsLigne = async () => (await base.query("select pg_relation_size(reltoastrelid)::float8 / 1048576 as mo, (select avg(pg_column_size(l.*))::int from listings l) as ligne, (select avg(pg_column_size(search_vector))::int from listings) as vecteur, (select avg(pg_column_size(description))::int from listings) as description from pg_class where relname = 'listings'")).rows[0];
const avant = await horsLigne();
await base.query('alter table listings alter column search_vector set storage main');
await base.query('vacuum (full, analyze) listings');
const apres = await horsLigne();
for (const r of resultats) {
  const m = await morceaux(r.q);
  r.dansLaLigne = { page: await duree(REFERENCE, [r.q]), compter: await duree(TOTAL, [r.q]), vecteur: m.vecteur, rang: m.rang, lecture: m.lecture };
}

const { rows: [{ version }] } = await base.query('select version()');
const somme = (f) => arrondi(resultats.reduce((s, r) => s + f(r), 0));
const colonnes = [['Lire les lignes', 'lecture'], ['Lire le vecteur', 'vecteur'], ['ts_rank_cd', 'rang'], ['word_similarity', 'proximite'], ['Revérifier : plein texte', 'pleinTexte'], ['sous-chaîne', 'sousChaine'], ['mot proche', 'motProche']];
const texte = [
  '### Recherche texte : où va le temps',
  `Base seule, une requête à la fois, données en mémoire, sans JIT, médiane de ${ESSAIS} passages. Immobilier, première page. ${version.split(',')[0]}.`,
  '#### Requête simple, morceau par morceau (ms)',
  tableau(['Saisie', 'Annonces', 'Page', 'Total (seconde lecture)', 'À la une', ...colonnes.map(([n]) => n)], [
    ...resultats.map((r) => [r.q, r.total, ...[r.page, r.compter, r.uneAlaUne, ...colonnes.map(([, c]) => r[c])].map(arrondi)]),
    ['**Somme**', '', somme((r) => r.page), somme((r) => r.compter), somme((r) => r.uneAlaUne), ...colonnes.map(([, c]) => somme((r) => r[c]))],
  ]),
  'Morceaux mesurés à part sur les annonces trouvées, chacun une fois : la page les réunit, certains deux fois. Le total seul relit et revérifie tout.',
  '#### Variantes qui rendent les mêmes résultats (ms)',
  tableau(['Saisie', 'Page, aujourd’hui', 'Vecteur dans la ligne : page', 'dont ts_rank_cd', 'dont lire le vecteur', 'À la une, promues d’abord'], resultats.map((r) => [r.q, ...[r.page, r.dansLaLigne.page, r.dansLaLigne.rang, r.dansLaLigne.vecteur, r.alaUneEnDeux].map(arrondi)])),
  `Table annexe (TOAST) : ${arrondi(avant.mo)} Mo avant, ${arrondi(apres.mo)} Mo après ; ligne moyenne ${avant.ligne} octets, dont vecteur ${avant.vecteur} et description ${avant.description}. Ce réglage demande une migration et une réécriture de la table.`,
  '#### Variantes qui changent quelque chose : à décider',
  tableau(['Saisie', 'Annonces', 'Page, aujourd’hui (ms)', ...Object.keys(VARIANTES), 'Total plafonné à 1 000 (ms)', 'Total exact (ms)'],
    resultats.map((r) => [r.q, r.total, arrondi(r.page), ...Object.values(r.variantes).map((v) => `${arrondi(v.ms)} ms ; ${v.memeOrdre ? 'même page' : `${v.communs} sur ${r.taillePage} en commun`}${v.total === r.total ? '' : ` ; total ${v.total}`}`), arrondi(r.totalPlafonne), arrondi(r.compter)])),
].join('\n\n');
publier('recherche', texte, { version, resultats, avant, apres });
await base.end();
