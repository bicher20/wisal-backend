// Site ou admin, construits comme en production, dans Chrome avec un téléphone moyen en 4G.
//   SITE_DIR=… node mesures/ecrans.mjs site        ADMIN_DIR=… node mesures/ecrans.mjs admin
// Le dossier contient le dépôt et ses dépendances installées ; la construction est faite ici. Prévu pour une machine GitHub (README.md).
// MESURES_ESSAIS : ouvertures par écran et par réseau (5).
import { execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { arrondi, depuisApi, ouvrirBase, publier, SORTIE, tableau, verifierBaseMesures } from './commun.mjs';
import { APRES_CHARGEMENT, avertissementsCache, resumerEcran } from './ecrans.outils.mjs';
import { OBJECTIFS_ECRANS, verdict } from './objectifs.mjs';
import { lireContexte } from './routes.mjs';

const APPLI = process.argv[2];
if (!['site', 'admin'].includes(APPLI)) throw new Error('Application attendue : site ou admin');
if (process.env.GITHUB_ACTIONS !== 'true' && process.env.MESURES_ECRANS !== 'oui') throw new Error('Prévu pour une machine GitHub : trop lourd et trompeur sur un poste (MESURES_ECRANS=oui pour forcer)');
const ESSAIS = Number(process.env.MESURES_ESSAIS ?? 5);
verifierBaseMesures(process.env.DATABASE_URL);
const dossier = path.resolve(process.env[APPLI === 'site' ? 'SITE_DIR' : 'ADMIN_DIR'] ?? '');
if (!existsSync(path.join(dossier, 'next.config.ts'))) throw new Error(`Dossier de l’application introuvable : ${dossier}`);
const urls = { api: process.env.API ?? 'http://localhost:4000', site: process.env.SITE ?? 'http://localhost:3000', admin: process.env.ADMIN_URL ?? 'http://localhost:3200' };
const { creerPile } = await import('./pile.mjs');
const { argumentsReseau, attendre, masquer, verifierPorts } = await import('../parcours/pile.mjs');
const bruts = mkdtempSync(path.join(os.tmpdir(), 'wisal-mesures-'));
const pile = creerPile({ bruts, journaux: path.join(SORTIE, 'journaux'), urls, apiEnLigne: false });
Object.assign(process.env, { API: urls.api, WORKER_LOG: pile.journalWorker, E2E_STATE: path.join(bruts, 'etat'), E2E_SHOTS: path.join(bruts, 'captures') });

/** Construction de production ; rend sa durée et ses avertissements « Unexpected cache miss » par page. */
const construire = (nom) => new Promise((ok, non) => {
  rmSync(path.join(dossier, '.next'), { recursive: true, force: true });
  const debut = performance.now();
  const env = { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_API_URL: urls.api, NEXT_PUBLIC_SITE_URL: urls.site, NEXT_PUBLIC_MEDIA_URL: `${urls.api}/media`, API_INTERNAL_TOKEN: pile.env.API_INTERNAL_TOKEN };
  execFile(process.execPath, ['node_modules/next/dist/bin/next', 'build'], { cwd: dossier, env, maxBuffer: 2 ** 26 }, (e, sortie, erreurs) => {
    const texte = masquer(sortie + erreurs);
    mkdirSync(path.join(SORTIE, 'journaux'), { recursive: true });
    writeFileSync(path.join(SORTIE, 'journaux', `construction-${nom}.log`), texte);
    if (e) return non(new Error(`Construction « ${nom} » en échec\n${texte.slice(-3000)}`));
    ok({ nom, secondes: (performance.now() - debut) / 1000, manques: avertissementsCache(texte) });
  });
});

/** Le site garde quelques secondes la réponse vide d'une API injoignable (`cacheLife('seconds')`). Essai : la garder une minute. */
function changerRepli(de, a) {
  let n = 0;
  for (const f of readdirSync(path.join(dossier, 'src'), { recursive: true }).filter((x) => /\.tsx?$/.test(x))) {
    const chemin = path.join(dossier, 'src', f), texte = readFileSync(chemin, 'utf8');
    if (!texte.includes(de)) continue;
    n += texte.split(de).length - 1;
    writeFileSync(chemin, texte.replaceAll(de, a));
  }
  return n;
}

/** Quarante photos inventées, au poids d'une vraie photo, aux noms attendus par les annonces synthétiques. */
async function photos() {
  const sharp = depuisApi('sharp');
  const racine = path.join(pile.env.STORAGE_LOCAL_ROOT, 'public', 'mesures');
  mkdirSync(racine, { recursive: true });
  for (let i = 1; i <= 40; i++) {
    const grain = await sharp({ create: { width: 400, height: 267, channels: 3, background: '#888888', noise: { type: 'gaussian', mean: 90 + i * 2, sigma: 40 } } }).png().toBuffer();
    const image = await sharp(grain).resize(1600, 1067, { kernel: 'cubic' }).toBuffer();
    for (const [suffixe, largeur] of [['lg', 1600], ['w960', 960], ['w480', 480], ['sm', 480]]) {
      const r = sharp(image).resize(largeur);
      await r.clone().webp({ quality: 75 }).toFile(path.join(racine, `photo-${i}-${suffixe}.webp`));
      if (suffixe !== 'sm') await r.clone().avif({ quality: 50, effort: 2 }).toFile(path.join(racine, `photo-${i}-${suffixe}.avif`));
    }
  }
}

const RESEAUX = {
  // Valeurs du mode « DevTools » de Lighthouse pour un mobile : comparables à PageSpeed Insights
  '4G lente': { latence: 562.5, bas: 1474.56, haut: 675, source: 'Lighthouse, docs/throttling.md' },
  '4G courante': { latence: 170, bas: 9000, haut: 9000, source: 'profil « 4G » de WebPageTest' },
};
/** Un essai : navigateur neuf (rien en mémoire), page chargée, puis quelques gestes. */
async function essayer(chrome, ecran, reseau, cookies) {
  const contexte = await chrome.createBrowserContext();
  try {
    if (cookies.length) await contexte.setCookie(...cookies);
    const page = await contexte.newPage();
    page.setDefaultTimeout(60_000);
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const cdp = await page.createCDPSession();
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: reseau.latence, downloadThroughput: (reseau.bas * 1024) / 8, uploadThroughput: (reseau.haut * 1024) / 8 });
    // Processeur quatre fois plus lent : téléphone moyen, d'après Lighthouse
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const types = new Map(), octets = {};
    let charge = false;
    cdp.on('Network.responseReceived', (e) => types.set(e.requestId, e.type));
    // Seul ce qui arrive avant la fin du chargement est compté ; les pages voisines demandées d'avance viennent après
    cdp.on('Network.loadingFinished', (e) => { const t = types.get(e.requestId) ?? 'Other', k = charge ? `apres:${t}` : t; octets[k] = (octets[k] ?? 0) + e.encodedDataLength; });
    await page.evaluateOnNewDocument(() => {
      const m = (window.__mesures = { lcp: null, cls: 0, longues: [], gestes: {} });
      const suivre = (type, f, plus = {}) => new PerformanceObserver((l) => l.getEntries().forEach(f)).observe({ type, buffered: true, ...plus });
      suivre('largest-contentful-paint', (e) => { m.lcp = { ms: e.startTime, element: e.element ? `${e.element.tagName.toLowerCase()} « ${(e.element.textContent || e.element.getAttribute('alt') || '').trim().slice(0, 50)} »` : '?', image: e.url ? 'oui' : 'non' }; });
      // Fenêtres de décalages, comme la définition du CLS : une seconde entre deux, cinq au plus
      let f = null;
      suivre('layout-shift', (e) => {
        if (e.hadRecentInput) return;
        if (f && e.startTime - f.fin < 1000 && e.startTime - f.debut < 5000) { f.somme += e.value; f.fin = e.startTime; } else f = { debut: e.startTime, fin: e.startTime, somme: e.value };
        m.cls = Math.max(m.cls, f.somme);
      });
      suivre('longtask', (e) => m.longues.push([e.startTime, e.duration]));
      suivre('event', (e) => { if (e.interactionId) m.gestes[e.interactionId] = Math.max(m.gestes[e.interactionId] ?? 0, e.duration); }, { durationThreshold: 16 });
    });
    const reponse = await page.goto(urls[APPLI] + ecran.chemin, { waitUntil: 'load', timeout: 90_000 });
    if (!reponse.ok()) throw new Error(`${ecran.chemin} : ${reponse.status()}`);
    if (ecran.attendre) await page.waitForSelector(ecran.attendre, { visible: true });
    charge = true;
    await page.waitForNetworkIdle({ idleTime: 1000, timeout: 20_000 }).catch(() => undefined);
    if (new URL(page.url()).pathname !== new URL(urls[APPLI] + ecran.chemin).pathname) throw new Error(`${ecran.chemin} renvoie vers ${page.url()}`);
    const mesures = await page.evaluate(APRES_CHARGEMENT);
    // Gestes : jusqu'à trois boutons visibles de l'en-tête ou qui ouvrent un panneau, puis trois lettres dans le premier champ. Une fenêtre ouverte est refermée
    let faits = 0;
    for (const b of (await page.$$('header button, main button[aria-expanded], main button[aria-haspopup]')).slice(0, 12)) {
      if (faits >= 3) break;
      if (!(await b.isVisible()) || !(await b.evaluate((e) => !e.disabled && document.elementFromPoint(...(({ x, y, width, height }) => [x + width / 2, y + height / 2])(e.getBoundingClientRect()))?.closest('button') === e))) continue;
      const reussi = await b.tap().then(() => true, () => false);
      if (!reussi) continue;
      faits += 1;
      await new Promise((ok) => setTimeout(ok, 600));
      await page.keyboard.press('Escape');
      await new Promise((ok) => setTimeout(ok, 300));
    }
    const champ = (await Promise.all((await page.$$('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea')).map(async (c) => ((await c.isVisible()) ? c : null)))).find(Boolean);
    if (champ) { await champ.tap().catch(() => undefined); await champ.type('cab', { delay: 150 }).catch(() => undefined); faits += 1; }
    await new Promise((ok) => setTimeout(ok, 1000));
    const durees = await page.evaluate(() => Object.values(window.__mesures.gestes));
    const ko = (t) => (octets[t] ?? 0) / 1024;
    return { ...mesures, gestes: faits, inp: faits ? Math.max(0, ...durees) : null, js: ko('Script'), html: ko('Document'), images: ko('Image'), css: ko('Stylesheet'), polices: ko('Font'), donnees: ko('Fetch') + ko('XHR'), apres: Object.entries(octets).filter(([k]) => k.startsWith('apres:')).reduce((s, [, v]) => s + v, 0) / 1024 };
  } finally {
    await contexte.close().catch(() => undefined);
  }
}

const base = await ouvrirBase();
let chrome, serveur, code = 0;
try {
  const constructions = [];
  // Le site est aussi construit sans API, comme dans sa CI et avant la première mise en ligne ; puis avec le repli gardé une minute
  if (APPLI === 'site') {
    constructions.push(await construire('sans-api'));
    const n = changerRepli("cacheLife('seconds')", "cacheLife('minutes')");
    try {
      constructions.push({ ...(await construire('sans-api-repli-une-minute')), changes: n });
    } finally {
      await new Promise((ok, non) => execFile('git', ['checkout', '--', 'src'], { cwd: dossier }, (e) => (e ? non(e) : ok())));
    }
  }
  await photos();
  await pile.demarrer();
  constructions.push(await construire('avec-api'));

  const autonome = path.join(dossier, '.next', 'standalone');
  cpSync(path.join(dossier, '.next', 'static'), path.join(autonome, '.next', 'static'), { recursive: true });
  cpSync(path.join(dossier, 'public'), path.join(autonome, 'public'), { recursive: true });
  await verifierPorts({ [APPLI]: urls[APPLI] });
  serveur = spawn(process.execPath, ['server.js'], { cwd: autonome, env: { ...process.env, NODE_ENV: 'production', PORT: new URL(urls[APPLI]).port, HOSTNAME: '0.0.0.0', API_INTERNAL_URL: urls.api, API_INTERNAL_TOKEN: pile.env.API_INTERNAL_TOKEN, REVALIDATE_TOKEN: pile.env.REVALIDATE_TOKEN, NEXT_PUBLIC_API_URL: urls.api, NEXT_PUBLIC_SITE_URL: urls.site, NEXT_PUBLIC_MEDIA_URL: `${urls.api}/media` } });
  let journal = '';
  for (const s of [serveur.stdout, serveur.stderr]) s.on('data', (d) => { journal = (journal + d).slice(-200_000); });
  await attendre(`${APPLI} prêt`, async () => {
    if (serveur.exitCode !== null) throw Object.assign(new Error(`${APPLI} s'est arrêté : ${masquer(journal).slice(-1500)}`), { fatal: true });
    return (await fetch(`${urls[APPLI]}/connexion`, { redirect: 'error', signal: AbortSignal.timeout(20_000) })).ok;
  });

  const ctx = await lireContexte(base);
  let cookies = [], ecrans;
  if (APPLI === 'site') {
    ecrans = [
      { nom: 'Accueil', chemin: '/' },
      { nom: 'Recherche Immobilier', chemin: '/immo?city=Casablanca&transaction=rent' },
      { nom: 'Fiche Immobilier', chemin: `/immo/annonce/${ctx.immo[0]}` },
      { nom: 'Formulaire de cession', chemin: '/transfer/ceder' },
      { nom: 'Connexion', chemin: '/connexion', attendre: 'input[name="email"]' },
    ];
  } else {
    const { creerEquipe } = await import('../parcours/donnees.mjs');
    const equipe = await creerEquipe(pile);
    await equipe.api('/api/auth/refresh', { method: 'POST' });
    cookies = equipe.api.cookies();
    ecrans = [
      { nom: 'Connexion', chemin: '/connexion', attendre: 'input', anonyme: true },
      { nom: 'Accueil de l’admin', chemin: '/', attendre: '.ant-statistic' },
      { nom: 'CRM, pipeline', chemin: '/crm', attendre: '.kanban .ant-card' },
      { nom: 'CRM, liste', chemin: '/crm/liste', attendre: '.ant-table-row' },
    ];
  }

  const { default: puppeteer } = await import('puppeteer-core');
  const { CHROME } = await import('../e2e-env.mjs');
  chrome = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=fr-FR', ...argumentsReseau([urls[APPLI], urls.api])] });
  const resultats = [], echecs = [];
  for (const ecran of ecrans) {
    const jetons = ecran.anonyme ? [] : cookies;
    // Premier passage non compté : caches du serveur et photos redimensionnées, comme après la première visite
    await essayer(chrome, ecran, RESEAUX['4G courante'], jetons).catch((e) => console.log(`mise en route, ${ecran.nom} : ${e.message}`));
    for (const [reseau, r] of Object.entries(RESEAUX)) {
      const essais = [];
      for (let i = 0; i < ESSAIS; i++) await essayer(chrome, ecran, r, jetons).then((m) => essais.push(m), (e) => echecs.push(`${ecran.nom}, ${reseau} : ${masquer(e.message)}`));
      resultats.push({ ecran: ecran.nom, reseau, essais, ...resumerEcran(essais) });
      console.log(`${ecran.nom}, ${reseau} : ${essais.length} essais`);
    }
  }
  const memoire = Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${serveur.pid}/status`, 'utf8'))?.[1]) / 1024;

  const o = OBJECTIFS_ECRANS;
  const jugement = (v, max) => `${v === null ? '–' : max < 1 ? v.toFixed(3) : arrondi(v)} ${{ atteint: '✔', 'NON atteint': '✘' }[verdict(v, max)] ?? '(non mesuré)'}`;
  const bilan = Object.entries(o).map(([cle, x]) => {
    const l = resultats.filter((r) => r.reseau === '4G courante'), rates = l.filter((r) => r[cle] !== null && r[cle] > x.max), absents = l.filter((r) => r[cle] === null);
    return [x.texte, rates.length ? `NON atteint : ${rates.map((r) => r.ecran).join(', ')}` : absents.length ? `non mesuré : ${absents.map((r) => r.ecran).join(', ')}` : 'atteint', x.source];
  });
  const manques = constructions.map((c) => [c.nom, arrondi(c.secondes), Object.values(c.manques).reduce((a, b) => a + b, 0), Object.entries(c.manques).map(([p, n]) => `${p} (${n})`).join(', ') || 'aucune']);
  const texte = [
    `### ${APPLI === 'site' ? 'Site' : 'Admin'} : téléphone moyen en 4G`,
    `Chrome, écran de 390 × 844, processeur ralenti quatre fois (réglage de Lighthouse), navigateur neuf à chaque essai, ${ESSAIS} essais. Valeurs : 75e centile des essais. Une mesure de laboratoire ne remplace pas celle des visiteurs réels. Serveur : ${Math.round(memoire)} Mo au plus.`,
    ...Object.entries(RESEAUX).map(([n, r]) => `- ${n} : ${r.latence} ms par requête, ${(r.bas / 1000).toFixed(1)} Mbit/s (${r.source}).`),
    '#### Objectifs, en 4G courante',
    tableau(['Objectif', 'Résultat', 'Source'], bilan),
    '#### Par écran',
    tableau(['Écran', 'Réseau', 'LCP (ms)', 'CLS', 'Bloquant (ms)', 'INP simulé (ms)', 'JavaScript (Ko)', 'HTML (Ko)', 'Images (Ko)', 'CSS et polices (Ko)', 'Données (Ko)', 'Ensuite (Ko)', 'Élément du LCP'],
      resultats.map((r) => [r.ecran, r.reseau, jugement(r.lcp, o.lcp.max), jugement(r.cls, o.cls.max), jugement(r.tbt, o.tbt.max), jugement(r.inp, o.inp.max), jugement(r.js, o.js.max), ...[r.html, r.images, r.css === null ? null : r.css + r.polices, r.donnees, r.apres].map(arrondi), r.element])),
    '« Ensuite » : reçu après le chargement, surtout les pages voisines demandées d’avance.',
    '#### Constructions et « Unexpected cache miss »',
    tableau(['Construction', 'Durée (s)', 'Avertissements', 'Pages'], manques),
    ...(APPLI === 'site' ? ['« sans-api » : API injoignable, comme dans la CI du site. « repli-une-minute » : même chose, en gardant une minute au lieu de quelques secondes la réponse vide. « avec-api » : API en ligne, comme pour une mise à jour.'] : []),
    ...(echecs.length ? [`#### Essais en échec\n\n${[...new Set(echecs)].map((e) => `- ${e}`).join('\n')}`] : []),
  ].join('\n\n');
  publier(APPLI, texte, { reseaux: RESEAUX, constructions, resultats, echecs, memoire });
  if (resultats.some((r) => !r.essais.length)) { code = 1; console.error('Un écran n’a pas pu être mesuré'); }
} catch (e) {
  code = 1;
  console.error(masquer(e.stack ?? e));
} finally {
  await chrome?.close().catch(() => undefined);
  serveur?.kill('SIGKILL');
  await base.end();
  await pile.arreter();
  rmSync(bruts, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(code);
