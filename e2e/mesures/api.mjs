// Temps de réponse de l'API : un utilisateur seul, 20 utilisateurs simultanés, puis 20 sans aucune pause (limite du serveur).
//   node mesures/api.mjs            sur une base remplie par remplir.mjs ; voir README.md
// MESURES_DUREE_S : durée de chaque phase à 20 utilisateurs (150 par défaut). MESURES_PAR_ROUTE : mesures par route, seul (60).
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { arrondi, centile, centileSur, ouvrirBase, publier, SORTIE, tableau, verifierBaseMesures } from './commun.mjs';
import { OBJECTIFS, verdict } from './objectifs.mjs';
import { hasard, lireContexte, routes } from './routes.mjs';

const DUREE = Number(process.env.MESURES_DUREE_S ?? 150) * 1000, PAR_ROUTE = Number(process.env.MESURES_PAR_ROUTE ?? 60), UTILISATEURS = 20;
verifierBaseMesures(process.env.DATABASE_URL);
const urls = { api: process.env.API ?? 'http://localhost:4000', site: process.env.SITE ?? 'http://localhost:3000', admin: process.env.ADMIN_URL ?? 'http://localhost:3200' };
const { creerPile, LIMITES_MO } = await import('./pile.mjs');
const { masquer } = await import('../parcours/pile.mjs');
const bruts = mkdtempSync(path.join(os.tmpdir(), 'wisal-mesures-'));
const pile = creerPile({ bruts, journaux: path.join(SORTIE, 'journaux'), urls });
// Lues par e2e-env.mjs dès son import
Object.assign(process.env, { API: urls.api, WORKER_LOG: pile.journalWorker, E2E_STATE: path.join(bruts, 'etat'), E2E_SHOTS: path.join(bruts, 'captures') });

const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
let envoyees = 0;
const passage = Date.now() % 1_000_000;
/** Une requête, comme derrière le proxy de production : chaque visiteur a son adresse, les limites de tentatives comptent pour de vrai. */
function demander(route, r, sessions) {
  const n = (envoyees += 1);
  const session = route.equipe ? sessions.equipe : sessions.visiteur;
  const corps = route.corps ? JSON.stringify(route.corps(r, passage * 1000 + n)) : null;
  const headers = { Accept: 'application/json', 'X-Forwarded-For': `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}` };
  if (route.equipe || corps) headers.Cookie = [...session.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  if (corps) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(corps), 'X-CSRF-Token': session.csrf });
  const url = route.url(r);
  return new Promise((fini) => {
    const debut = performance.now();
    const rendre = (statut, octets, texte) => fini({ ms: performance.now() - debut, statut, octets, url, texte });
    const req = http.request(urls.api + url, { method: route.methode ?? 'GET', headers, agent, timeout: 60_000 }, (res) => {
      let octets = 0;
      const morceaux = [];
      res.on('data', (d) => { octets += d.length; if (res.statusCode >= 400) morceaux.push(d); });
      res.on('end', () => rendre(res.statusCode, octets, Buffer.concat(morceaux).toString().slice(0, 200)));
      res.on('error', (e) => rendre(0, octets, e.message));
    });
    req.on('timeout', () => req.destroy(new Error('aucune réponse en 60 s')));
    req.on('error', (e) => rendre(0, 0, e.message));
    req.end(corps);
  });
}

/** Mémoire et connexions, relevées pendant une phase. */
function surveiller(base) {
  const releves = { connexions: {}, memoire: {}, conteneurs: {} };
  const maximum = (o, k, v) => (o[k] = Math.max(o[k] ?? 0, v));
  let occupe = false;
  const minuterie = setInterval(async () => {
    if (occupe) return;
    occupe = true;
    try {
      const { rows } = await base.query("select application_name as nom, count(*)::int as n, count(*) filter (where state <> 'idle')::int as actives from pg_stat_activity where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid() group by 1");
      for (const x of rows) { maximum(releves.connexions, `${x.nom} (ouvertes)`, x.n); maximum(releves.connexions, `${x.nom} (en cours)`, x.actives); }
      for (const nom of ['api', 'worker']) { const m = pile.memoire(nom); if (m) maximum(releves.memoire, nom, m.actuelle); }
      if (process.env.MESURES_CONTENEUR === '1')
        await new Promise((ok) => execFile('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}} {{.CPUPerc}}'], (_e, sortie) => {
          for (const l of String(sortie ?? '').trim().split('\n')) {
            const m = /^mesures-(\S+) ([\d.]+)(\w+) .* ([\d.]+)%$/.exec(l);
            if (m) { maximum(releves.conteneurs, `${m[1]} : mémoire (Mo)`, Number(m[2]) * ({ KiB: 1 / 1024, MiB: 1, GiB: 1024 }[m[3]] ?? 0)); maximum(releves.conteneurs, `${m[1]} : processeur (%)`, Number(m[4])); }
          }
          ok();
        }));
    } catch (e) {
      releves.erreur = e.message;
    } finally {
      occupe = false;
    }
  }, 500);
  return () => { clearInterval(minuterie); return releves; };
}

const resumer = (liste, mesures) => liste.map((route) => {
  const m = mesures.filter((x) => x.nom === route.nom), bonnes = m.filter((x) => x.statut === (route.statut ?? 200)), t = bonnes.map((x) => x.ms);
  return { nom: route.nom, groupe: route.groupe, n: t.length, erreurs: m.length - bonnes.length, p50: centileSur(t, 50), p95: centileSur(t, 95), p99: centileSur(t, 99), max: t.length ? Math.max(...t) : null, ko: bonnes.length ? centile(bonnes.map((x) => x.octets), 50) / 1024 : null };
});

const base = await ouvrirBase();
let code = 0;
try {
  await pile.demarrer();
  const { creerEquipe } = await import('../parcours/donnees.mjs');
  const { apiClient } = await import('../e2e-env.mjs');
  const equipe = await creerEquipe(pile);
  const visiteur = apiClient();
  visiteur.csrf = (await visiteur('/api/auth/csrf')).csrfToken;
  const sessions = { equipe: equipe.api, visiteur };
  const liste = routes(await lireContexte(base));
  await base.query('create extension if not exists pg_stat_statements').catch(() => undefined);
  const phases = {};

  async function phase(nom, jouer) {
    // Le jeton d'accès dure 15 minutes : renouvelé avant chaque phase, bien plus courte
    await equipe.api('/api/auth/refresh', { method: 'POST' });
    const arreter = surveiller(base), mesures = [], debut = performance.now();
    await jouer((route, r) => demander(route, r, sessions).then((m) => mesures.push({ nom: route.nom, ...m })), debut);
    const duree = (performance.now() - debut) / 1000, releves = arreter();
    pile.verifier();
    const lignes = resumer(liste, mesures), echecs = mesures.filter((m) => m.statut !== (liste.find((x) => x.nom === m.nom).statut ?? 200));
    phases[nom] = { duree, requetes: mesures.length, parSeconde: mesures.length / duree, lignes, releves, exemplesErreurs: echecs.slice(0, 5).map((e) => masquer(`${e.statut} ${e.url} ${e.texte}`)) };
    console.log(`${nom} : ${mesures.length} requêtes en ${Math.round(duree)} s, ${echecs.length} erreurs`);
  }

  // Mise en route non comptée : premiers plans, caches, compilation à la volée de Node
  const chauffe = hasard(1);
  for (let i = 0; i < 3; i++) for (const route of liste) await demander(route, chauffe, sessions);
  await base.query('select pg_stat_reset()');
  await base.query('select pg_stat_statements_reset()').catch(() => undefined);

  await phase('Seul', async (tirer) => {
    const r = hasard(2);
    // Une route très lente ne prend pas plus de 15 secondes
    for (const route of liste) for (let i = 0, fin = performance.now() + 15_000; i < PAR_ROUTE && performance.now() < fin; i++) await tirer(route, r);
  });
  const total = liste.reduce((s, x) => s + x.poids, 0);
  const auHasard = (r) => { let t = r() * total; return liste.find((x) => (t -= x.poids) < 0) ?? liste[0]; };
  const vingt = (pause) => async (tirer, debut) => {
    await Promise.all(Array.from({ length: UTILISATEURS }, async (_, u) => {
      const r = hasard(100 + u);
      while (performance.now() - debut < DUREE) {
        await tirer(auHasard(r), r);
        if (pause) await new Promise((ok) => setTimeout(ok, 200 + r() * 600));
      }
    }));
  };
  await phase('20 utilisateurs', vingt(true));
  await phase('20 sans pause', vingt(false));

  // ---- Ce que la base a vraiment fait pendant les trois phases
  const requetes = await base.query(`select calls::int as appels, round(total_exec_time)::int as total_ms, round(mean_exec_time::numeric, 1)::float as moyenne_ms, round(max_exec_time::numeric, 1)::float as max_ms, round(stddev_exec_time::numeric, 1)::float as ecart,
    shared_blks_hit::bigint as blocs_memoire, shared_blks_read::bigint as blocs_lus, temp_blks_written::bigint as blocs_temp, round(jit_generation_time + jit_inlining_time + jit_optimization_time + jit_emission_time)::int as jit_ms, query as texte
    from pg_stat_statements where dbid = (select oid from pg_database where datname = current_database()) order by total_exec_time desc limit 40`).then((r) => r.rows, () => null);
  await base.query('select pg_stat_force_next_flush()').catch(() => undefined);
  const index = (await base.query(`select relname as table, indexrelname as index, idx_scan::int as utilisations, idx_tup_read::bigint as lues, pg_relation_size(indexrelid)::bigint as octets
    from pg_stat_user_indexes where relname in ('listings', 'products', 'supply_products', 'supply_variants', 'leads', 'lead_events', 'users', 'email_deliveries') order by 1, 3 desc, 2`)).rows;
  const { rows: [cache] } = await base.query("select round(100.0 * blks_hit / nullif(blks_hit + blks_read, 0), 2)::float as part, temp_bytes::bigint as temp, deadlocks::int, current_setting('shared_buffers') as tampon from pg_stat_database where datname = current_database()");
  const memoire = Object.fromEntries(['api', 'worker'].map((n) => [n, pile.memoire(n)]));

  // ---- Résultats
  const parRoute = liste.map((route) => {
    const [a, b, c] = ['Seul', '20 utilisateurs', '20 sans pause'].map((p) => phases[p].lignes.find((x) => x.nom === route.nom));
    return [route.nom, arrondi(a.p50), arrondi(a.p95), `${arrondi(b.p50)} / ${arrondi(b.p95)} / ${arrondi(b.p99)}`, b.n, verdict(b.p95, OBJECTIFS[route.groupe].max), `${arrondi(c.p50)} / ${arrondi(c.p95)} / ${arrondi(c.p99)}`, a.erreurs + b.erreurs + c.erreurs, arrondi(a.ko)];
  });
  const vis = phases['20 utilisateurs'].lignes;
  const bilan = Object.entries(OBJECTIFS).map(([groupe, o]) => {
    const l = vis.filter((x) => x.groupe === groupe), mesurees = l.filter((x) => x.p95 !== null), ratees = mesurees.filter((x) => x.p95 > o.max);
    return [o.texte, ratees.length ? `NON atteint (${ratees.length} sur ${l.length})` : mesurees.length === l.length ? 'atteint' : mesurees.length ? `incomplet : ${l.length - mesurees.length} route(s) sur ${l.length} non mesurées, les autres tiennent` : 'non mesuré', o.source];
  });
  const erreurs = Object.values(phases).flatMap((p) => p.lignes).reduce((s, x) => s + x.erreurs, 0);
  const picApi = memoire.api?.maximum;
  bilan.push([`Mémoire de l’API ≤ ${LIMITES_MO.api * 0.75} Mo (75 % de sa limite)`, picApi ? `${verdict(picApi, LIMITES_MO.api * 0.75)} : ${Math.round(picApi)} Mo` : 'non mesuré', 'Proposition Wisal : marge avant l’arrêt du conteneur (wisal-deploy, dokploy/docker-compose.yml)']);
  bilan.push(['Aucune erreur', erreurs ? `NON atteint : ${erreurs}` : 'atteint', 'Proposition Wisal']);

  const texte = [
    '### API : temps de réponse',
    `Machine : ${os.cpus().length} cœurs (${os.cpus()[0]?.model.trim()}), ${Math.round(os.totalmem() / 2 ** 30)} Go. API en production${process.env.MESURES_CONTENEUR === '1' ? `, conteneur de ${LIMITES_MO.api} Mo` : ', hors conteneur'}, un seul processus. Le générateur de charge et la base partagent la machine. Temps vus par le client local : ni réseau, ni HTTPS.`,
    tableau(['Phase', 'Durée (s)', 'Requêtes', 'Requêtes/s'], Object.entries(phases).map(([n, p]) => [n, Math.round(p.duree), p.requetes, arrondi(p.parSeconde)])),
    '#### Objectifs proposés',
    tableau(['Objectif', 'Résultat', 'Source'], bilan),
    '#### Par route (ms)',
    '« – » : trop peu de mesures pour ce centile (20 pour le p95, 100 pour le p99). « 20 utilisateurs » : pause de 0,2 à 0,8 s entre deux requêtes ; « sans pause » : limite du serveur, pas un usage normal.',
    tableau(['Route', 'Seul p50', 'Seul p95', '20 util. p50 / p95 / p99', 'n', 'Objectif', 'Sans pause p50 / p95 / p99', 'Erreurs', 'Réponse (Ko)'], parRoute),
    '#### Mémoire et connexions (maximum relevé)',
    tableau(['Relevé', ...Object.keys(phases)], [...new Set(Object.values(phases).flatMap((p) => ['memoire', 'connexions', 'conteneurs'].flatMap((g) => Object.keys(p.releves[g]).map((k) => `${g}|${k}`))))].map((k) => { const [g, nom] = k.split('|'); return [`${{ memoire: 'Mémoire résidente (Mo) : ', connexions: 'Connexions : ', conteneurs: 'Conteneur ' }[g]}${nom}`, ...Object.values(phases).map((p) => arrondi(p.releves[g][nom]))]; })),
    `Tampon de PostgreSQL : ${cache.tampon} ; blocs trouvés en mémoire : ${cache.part ?? '–'} % ; fichiers temporaires : ${Math.round(Number(cache.temp) / 2 ** 20)} Mo.`,
    '<details><summary>Requêtes SQL les plus coûteuses au total</summary>\n',
    requetes ? tableau(['Appels', 'Total (ms)', 'Moyenne', 'Max', 'Dont JIT (total)', 'Requête'], requetes.slice(0, 20).map((x) => [x.appels, x.total_ms, x.moyenne_ms, x.max_ms, x.jit_ms, x.texte.replace(/"/g, '').replace(/\s+/g, ' ').replace(/^select .*? from /i, 'select … from ').slice(0, 220)])) : 'Non mesuré : pg_stat_statements absent.',
    '\n</details>\n\n<details><summary>Index utilisés pendant la charge</summary>\n',
    tableau(['Table', 'Index', 'Utilisations', 'Taille (Mo)'], index.map((x) => [x.table, x.index, x.utilisations, arrondi(Number(x.octets) / 2 ** 20)])),
    '\n</details>',
  ].join('\n\n');
  publier('api', texte, { phases, requetes, index, cache, memoire });
  // Une mesure lente n'est pas une panne ; des réponses en erreur rendent les temps inutilisables
  if (erreurs) { code = 1; for (const e of new Set(Object.values(phases).flatMap((p) => p.exemplesErreurs))) console.error(e); }
} catch (e) {
  code = 1;
  console.error(masquer(e.stack ?? e));
} finally {
  agent.destroy();
  await base.end();
  await pile.arreter();
  rmSync(bruts, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(code);
