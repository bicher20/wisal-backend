// Montée en charge (50, 100, 200, 400 utilisateurs) ou endurance (MESURES_ENDURANCE_MIN minutes à 50 utilisateurs) : combien l'API
// tient, et si sa mémoire reste stable. Échec : réponse en erreur, ou mémoire qui monte encore dans la seconde moitié de l'endurance.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { arrondi, centileSur, ouvrirBase, publier, SORTIE, tableau, verifierBaseMesures } from './commun.mjs';
import { agent, demander, surveiller, vingt } from './charge.mjs';
import { hasard, lireContexte, routes } from './routes.mjs';

verifierBaseMesures(process.env.DATABASE_URL);
agent.maxSockets = 1024;
const ENDURANCE = Number(process.env.MESURES_ENDURANCE_MIN ?? 0), DUREE = Math.min(Number(process.env.MESURES_DUREE_S ?? 60), 120) * 1000;
const PALIERS = (process.env.MESURES_PALIERS ?? '50,100,200,400').split(',').map(Number);
const urls = { api: process.env.API ?? 'http://localhost:4000', site: 'http://localhost:3000', admin: 'http://localhost:3200' };
const { creerPile, LIMITES_MO } = await import('./pile.mjs');
const { masquer } = await import('../parcours/pile.mjs');
const bruts = mkdtempSync(path.join(os.tmpdir(), 'wisal-mesures-'));
const pile = creerPile({ bruts, journaux: path.join(SORTIE, 'journaux'), urls });
Object.assign(process.env, { API: urls.api, WORKER_LOG: pile.journalWorker, E2E_STATE: path.join(bruts, 'etat'), E2E_SHOTS: path.join(bruts, 'captures') });
const base = await ouvrirBase();
let code = 0;
const echouer = (m) => { code = 1; console.error(`::error::${m}`); };
try {
  await pile.demarrer();
  const { creerEquipe } = await import('../parcours/donnees.mjs');
  const { apiClient } = await import('../e2e-env.mjs');
  // Le mélange envoie bien plus de 3 000 lectures d'équipe par quart d'heure, limite d'un compte : cinq personnes se les partagent
  const equipes = [];
  for (let i = 0; i < 5; i++) equipes.push((await creerEquipe(pile)).api);
  const visiteur = apiClient();
  visiteur.csrf = (await visiteur('/api/auth/csrf')).csrfToken;
  const sessions = { equipe: equipes, visiteur }, liste = routes(await lireContexte(base));
  const renouveler = () => Promise.all(equipes.map((api) => api('/api/auth/refresh', { method: 'POST' })));
  const chauffe = hasard(1);
  for (let i = 0; i < 3; i++) for (const route of liste) await demander(urls.api, route, chauffe, sessions);

  /** `minute` : appelé chaque minute avec les mesures de la minute écoulée. */
  async function phase(nom, n, duree, pause, minute) {
    await renouveler();
    const arreter = surveiller(base, pile), debut = performance.now(), temps = [], erreurs = [], parType = {};
    let total = 0, depuis = 0, reprises = 0;
    const tic = minute && setInterval(() => { minute(temps.slice(depuis), erreurs.length); depuis = temps.length; }, 60_000);
    // Le jeton d'accès dure 15 minutes
    const jeton = setInterval(() => renouveler().catch((e) => erreurs.push(`renouvellement : ${e.message}`)), 10 * 60_000);
    await vingt(liste, duree, pause, 100, n)((route, r) => demander(urls.api, route, r, sessions).then((m) => {
      total += 1;
      if (m.reprise) reprises += 1;
      if (m.statut === (route.statut ?? 200)) return temps.push(m.ms);
      // Rangées par statut : une erreur rare reste visible derrière des milliers d'autres
      const type = (parType[m.statut] ??= { nombre: 0, exemples: [] }), texte = masquer(`${m.statut} ${m.url} ${m.texte}`);
      type.nombre += 1;
      if (type.exemples.length < 3) type.exemples.push(`${Math.round((performance.now() - debut) / 1000)} s : ${texte}`);
      return erreurs.push(texte);
    }), debut);
    clearInterval(tic); clearInterval(jeton);
    const s = (performance.now() - debut) / 1000, releves = arreter();
    pile.verifier();
    const p = { nom, n, total, parSeconde: total / s, erreurs: erreurs.length, reprises, parType, exemples: [...Object.values(parType).flatMap((t) => t.exemples), ...erreurs.filter((e) => e.startsWith('renouvellement'))], p50: centileSur(temps, 50), p95: centileSur(temps, 95), p99: centileSur(temps, 99), max: temps.reduce((a, b) => Math.max(a, b), 0), releves };
    console.log(`${nom} : ${total} requêtes, ${arrondi(p.parSeconde)}/s, p50 ${arrondi(p.p50)}, p95 ${arrondi(p.p95)}, p99 ${arrondi(p.p99)} ms, ${p.erreurs} erreurs, ${reprises} reprises après renouvellement`);
    for (const e of p.exemples) console.log(`  ${e}`);
    if (p.erreurs) echouer(`${nom} : ${p.erreurs} réponses en erreur sur ${total}`);
    return p;
  }
  const memoire = (p, k) => Object.entries(p.releves.conteneurs ?? {}).find(([x]) => x.startsWith(`${k} : `))?.[1] ?? null;
  const ligne = (p) => [p.nom, arrondi(p.parSeconde), arrondi(p.p50), arrondi(p.p95), arrondi(p.p99), arrondi(p.max), p.erreurs, arrondi(p.releves.memoire.api), arrondi(p.releves.conteneurs['api : processeur (%)'] ?? memoire(p, 'api'))];
  const entetes = ['Charge', 'Requêtes/s', 'p50 (ms)', 'p95', 'p99', 'Maximum', 'Erreurs', 'Mémoire API au plus (Mo)', 'Processeur API au plus (%)'];
  const machine = `Machine : ${os.cpus().length} cœurs (${os.cpus()[0]?.model.trim()}), ${Math.round(os.totalmem() / 2 ** 30)} Go, partagés entre base, API, worker et générateur. Limites (Mo) : ${JSON.stringify(LIMITES_MO)}.`;
  if (ENDURANCE) {
    const minutes = [];
    const p = await phase(`${ENDURANCE} minutes à 50 utilisateurs`, 50, ENDURANCE * 60_000, true, (t, e) => {
      const m = pile.memoire('api'), w = pile.memoire('worker');
      minutes.push({ api: m?.actuelle ?? null, worker: w?.actuelle ?? null, p95: centileSur(t, 95), n: t.length, erreurs: e });
      console.log(`minute ${minutes.length} : API ${arrondi(m?.actuelle)} Mo, worker ${arrondi(w?.actuelle)} Mo, p95 ${arrondi(centileSur(t, 95))} ms, ${e} erreurs`);
    });
    // Le ramasse-miettes fait varier chaque relevé : on compare les médianes du 3e et du dernier quart, jamais deux points
    const quart = Math.floor(minutes.length / 4), med = (k, a, b) => centileSur(minutes.slice(a, b).map((x) => x[k]).filter((x) => x !== null), 50);
    const bilan = ['api', 'worker'].map((k) => [k, med(k, quart, 2 * quart), med(k, 2 * quart, 3 * quart), med(k, 3 * quart)]);
    for (const [k, , a, b] of bilan) if (a === null || b === null) echouer(`${k} : mémoire non relevée`); else if (b > a * 1.1 && b - a > 20) echouer(`${k} : mémoire encore en hausse, ${arrondi(a)} puis ${arrondi(b)} Mo`);
    publier('endurance', [`### Endurance`, machine, tableau(entetes, [ligne(p)]), tableau(['Mémoire médiane (Mo)', '2e quart', '3e quart', 'Dernier quart'], bilan.map(([k, ...v]) => [k, ...v.map(arrondi)]))].join('\n\n'), { p, minutes });
  } else {
    const phases = [];
    for (const n of PALIERS) phases.push(await phase(`${n} utilisateurs`, n, DUREE, true));
    publier('montee', [`### Montée en charge`, machine, tableau(entetes, phases.map(ligne))].join('\n\n'), { phases });
  }
} catch (e) { echouer(masquer(e.stack ?? String(e))); } finally {
  agent.destroy(); await base.end(); await pile.arreter(); rmSync(bruts, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(code);
