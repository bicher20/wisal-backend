// Deux versions de l'API sur la même machine et la même base, en alternant (A, B, B, A) : une machine plus lente ou qui ralentit touche les deux.
//   VERSION_A=… VERSION_B=… node mesures/comparer.mjs        deux dossiers de l'API, dépendances installées et construites
// MESURES_ROUTES : motif sur le nom des routes (« texte|Suggestions »). MESURES_DUREE_S : durée de chaque passage à 20 utilisateurs (45).
// MESURES_PAR_ROUTE : demandes par adresse et par passage, seul (10). Même schéma de base exigé.
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { arrondi, centileSur, ouvrirBase, publier, SORTIE, tableau, verifierBaseMesures } from './commun.mjs';
import { agent, demander, resumer, surveiller, vingt } from './charge.mjs';
import { OBJECTIFS, verdict } from './objectifs.mjs';
import { hasard, lireContexte, routes } from './routes.mjs';

const DUREE = Number(process.env.MESURES_DUREE_S ?? 45) * 1000, PAR_ADRESSE = Number(process.env.MESURES_PAR_ROUTE ?? 10);
const motif = new RegExp(process.env.MESURES_ROUTES || 'texte|Suggestions', 'i');
verifierBaseMesures(process.env.DATABASE_URL);
const dossiers = Object.fromEntries(['A', 'B'].map((v) => [v, path.resolve(process.env[`VERSION_${v}`] ?? '')]));
if (dossiers.A === dossiers.B) throw new Error('VERSION_A et VERSION_B : deux dossiers différents de l’API');
const migrations = (d) => readFileSync(path.join(d, 'drizzle', 'meta', '_journal.json'), 'utf8').replace(/\r/g, '');
if (migrations(dossiers.A) !== migrations(dossiers.B)) throw new Error('Les deux versions n’ont pas les mêmes migrations : la même base ne convient pas aux deux');
const urls = { api: process.env.API ?? 'http://localhost:4000', site: process.env.SITE ?? 'http://localhost:3000', admin: process.env.ADMIN_URL ?? 'http://localhost:3200' };
const { creerPile } = await import('./pile.mjs');
const { masquer } = await import('../parcours/pile.mjs');
const racine = mkdtempSync(path.join(os.tmpdir(), 'wisal-mesures-'));

const base = await ouvrirBase();
const mesures = [], bases = [], reponses = { A: new Map(), B: new Map() };
let pile, code = 0;
try {
  const liste = routes(await lireContexte(base)).filter((x) => motif.test(x.nom));
  if (!liste.length) throw new Error(`Aucune route pour « ${motif.source} »`);
  if (liste.some((x) => x.corps)) throw new Error('Une route qui écrit change la base entre deux passages : à mesurer avec api.mjs');
  // Toutes les adresses que les tirages peuvent donner, ou un échantillon pour les fiches
  const adresses = liste.flatMap((route) => { const r = hasard(5), vues = new Set(); for (let i = 0; i < 80 && vues.size < 8; i++) vues.add(route.url(r)); return [...vues].map((url) => ({ ...route, url: () => url })); });

  for (const [numero, version] of ['A', 'B', 'B', 'A'].entries()) {
    const bruts = path.join(racine, String(numero));
    pile = creerPile({ bruts, journaux: path.join(SORTIE, 'journaux', `${numero + 1}-${version}`), urls, dossier: dossiers[version] });
    await pile.demarrer();
    // Les outils lisent ce chemin une seule fois : il reste le même, et mène au journal du passage en cours
    const journal = path.join(racine, 'worker.log');
    rmSync(journal, { force: true });
    symlinkSync(pile.journalWorker, journal);
    Object.assign(process.env, { API: urls.api, WORKER_LOG: journal, E2E_STATE: path.join(racine, 'etat'), E2E_SHOTS: path.join(racine, 'captures') });
    let sessions = {};
    if (liste.some((x) => x.equipe)) sessions = { equipe: (await (await import('../parcours/donnees.mjs')).creerEquipe(pile)).api };
    const chauffe = hasard(1);
    for (let i = 0; i < 3; i++) for (const a of adresses) await demander(urls.api, a, chauffe, sessions);

    // Mêmes réponses ? Encart « À la une » figé par sa graine ; il change sinon chaque minute
    if (!reponses[version].size)
      for (const a of adresses.filter((x) => !x.equipe && /\/api\/(immo\/listings\?|search\/)/.test(x.url()))) {
        const url = a.url(), r = await fetch(`${urls.api}${url}${url.includes('/immo/listings?') ? '&seed=mesures' : ''}`, { headers: { 'X-Forwarded-For': '10.200.0.1', 'X-Wisal-Internal': pile.env.API_INTERNAL_TOKEN } });
        reponses[version].set(url, await r.text());
      }

    const noter = (phase) => (route, r) => demander(urls.api, route, r, sessions).then((m) => mesures.push({ version, numero, phase, nom: route.nom, ...m }));
    const seul = noter('seul');
    for (let i = 0; i < PAR_ADRESSE; i++) for (const a of adresses) await seul(a, chauffe);
    const arreter = surveiller(base, pile);
    await vingt(liste, DUREE, true)(noter('vingt'), performance.now());
    bases.push({ version, numero, ...arreter() });
    pile.verifier();
    await pile.arreter();
    pile = null;
    console.log(`passage ${numero + 1}, version ${version} : ${mesures.filter((m) => m.numero === numero).length} requêtes`);
  }

  const parPhase = (phase, version) => mesures.filter((m) => m.phase === phase && m.version === version);
  const rapport = (a, b) => (a && b ? `× ${(b / a).toFixed(2)}` : '–');
  const lignes = ['seul', 'vingt'].flatMap((phase) => {
    const [a, b] = ['A', 'B'].map((v) => resumer(liste, parPhase(phase, v)));
    return liste.map((route, i) => ({ phase, nom: route.nom, groupe: route.groupe, a: a[i], b: b[i] }));
  });
  const parAdresse = adresses.map((x) => {
    const t = (v) => parPhase('seul', v).filter((m) => m.url === x.url()).map((m) => m.ms);
    return { nom: x.nom, url: decodeURIComponent(x.url()).replace(/\+/g, ' '), a: centileSur(t('A'), 50), b: centileSur(t('B'), 50), maxA: Math.max(...t('A')), maxB: Math.max(...t('B')) };
  }).sort((x, y) => (y.b ?? 0) - (x.b ?? 0));
  const ecarts = [...reponses.A].filter(([url, corps]) => reponses.B.get(url) !== corps).map(([url]) => decodeURIComponent(url));
  const erreurs = mesures.filter((m) => m.statut !== 200);
  // La même version, deux fois : ce que la machine fait varier à elle seule
  const bruit = ['A', 'B'].map((v) => { const p = [...new Set(mesures.filter((m) => m.version === v).map((m) => m.numero))].map((n) => centileSur(mesures.filter((m) => m.numero === n && m.phase === 'vingt').map((m) => m.ms), 95)); return `${v} : ${p.map(arrondi).join(' puis ')} ms`; });
  const processeur = (v) => Math.max(...bases.filter((b) => b.version === v).map((b) => b.conteneurs['postgres : processeur (%)'] ?? NaN));
  const texte = [
    '### Comparaison de deux versions de l’API',
    `Même machine (${os.cpus().length} cœurs, ${os.cpus()[0]?.model.trim()}), même base, passages A, B, B, A. Routes : \`${motif.source}\` seulement, plus chargées ici que dans un usage normal.`,
    `A : ${process.env.VERSION_A_NOM ?? dossiers.A} ; B : ${process.env.VERSION_B_NOM ?? dossiers.B}.`,
    `**Mêmes réponses** : ${ecarts.length ? `NON, ${ecarts.length} adresse(s) sur ${reponses.A.size} diffèrent` : `oui, ${reponses.A.size} adresses comparées, à l'octet près`}.`,
    tableau(['Phase', 'Route', 'A p50', 'B p50', '', 'A p95', 'B p95', '', 'Objectif, B'], lignes.map((l) => [l.phase === 'seul' ? 'Seul' : '20 utilisateurs', l.nom, arrondi(l.a.p50), arrondi(l.b.p50), rapport(l.a.p50, l.b.p50), arrondi(l.a.p95), arrondi(l.b.p95), rapport(l.a.p95, l.b.p95), l.phase === 'vingt' ? verdict(l.b.p95, OBJECTIFS[l.groupe].max) : ''])),
    `Variation de la machine, p95 à 20 utilisateurs, même version à deux moments : ${bruit.join(' ; ')}. Processeur de PostgreSQL au plus : A ${arrondi(processeur('A'))} %, B ${arrondi(processeur('B'))} %.`,
    '#### Par adresse, seul (médiane et maximum, ms)',
    tableau(['Route', 'Adresse', 'A', 'B', '', 'A max', 'B max'], parAdresse.map((x) => [x.nom, x.url, arrondi(x.a), arrondi(x.b), rapport(x.a, x.b), arrondi(x.maxA), arrondi(x.maxB)])),
    ...(ecarts.length ? [`#### Réponses différentes\n\n${ecarts.map((u) => `- ${u}`).join('\n')}`] : []),
  ].join('\n\n');
  publier('comparaison', texte, { lignes, parAdresse, ecarts, bases, mesures: mesures.map(({ version, numero, phase, nom, url, ms, statut }) => ({ version, numero, phase, nom, url, ms, statut })) });
  if (erreurs.length) { code = 1; for (const e of new Set(erreurs.slice(0, 5).map((m) => masquer(`${m.statut} ${m.url} ${m.texte}`)))) console.error(e); }
} catch (e) {
  code = 1;
  console.error(masquer(e.stack ?? e));
} finally {
  agent.destroy();
  await pile?.arreter();
  await base.end();
  rmSync(racine, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(code);
