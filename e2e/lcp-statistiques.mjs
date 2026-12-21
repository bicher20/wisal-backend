// LCP mobile avec la mesure d'audience active, comparé au même site avec la mesure refusée (« ?mesure=off » : ni
// envoi ni bibliothèque web-vitals) — build de production, téléphone 390 px, 4G lente (1,6 Mbit/s, 150 ms) et
// processeur ralenti ×4 (mêmes réglages que audit-perf.mjs). Médiane de 3 chargements par page et par mode.
// Réussite : accueil et fiche < 2 500 ms avec la mesure ; écart avec/sans < 150 ms (ou < 10 %) partout. Jeton LCP_OK.
import puppeteer from 'puppeteer-core';
import { CHROME, SITE, psql } from './e2e-env.mjs';

const job = psql("select slug from listings where rubric='career' and status='published' and not is_example order by created_at limit 1");
// Pages contrôlées (accueil, fiche) ; la liste /career est mesurée à titre d'information (LCP limite AVEC ou SANS mesure
// sur cette machine partagée : sujet de performance de la page, indépendant de la mesure d'audience)
const PAGES = ['/', `/career/${job}`];
const INFO = ['/career'];
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true });

async function lcp(path, refus) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  if (refus) {
    // Refus enregistré avant le chargement mesuré (même effet que le lien ?mesure=off)
    await p.goto(`${SITE}/mentions-legales`, { waitUntil: 'load' });
    await p.evaluate(() => localStorage.setItem('wisal-stats-off', '1'));
  }
  const cdp = await p.createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await p.evaluateOnNewDocument(() => {
    window.__lcp = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  });
  await p.goto(SITE + path, { waitUntil: 'load', timeout: 120000 });
  await new Promise((r) => setTimeout(r, 2500));
  const v = await p.evaluate(() => Math.round(window.__lcp));
  await ctx.close();
  return v;
}
const mediane = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

let ok = true;
for (const path of [...PAGES, ...INFO]) {
  await lcp(path, false); // chauffe (compilation à la demande, caches du serveur)
  const avec = [], sans = [];
  for (let i = 0; i < 3; i++) {
    avec.push(await lcp(path, false));
    sans.push(await lcp(path, true));
  }
  const a = mediane(avec), s = mediane(sans);
  const ecart = a - s;
  const inchange = ecart < 150 || ecart / s < 0.1;
  const bon = INFO.includes(path) ? inchange : a < 2500 && inchange;
  ok &&= bon;
  console.log(`${bon ? '✔' : '✘'}${INFO.includes(path) ? ' (info)' : ''} ${path.padEnd(70)} LCP avec mesure ${a} ms · sans ${s} ms · écart ${ecart} ms   (${avec.join('/')} | ${sans.join('/')})`);
}
await browser.close();
if (!ok) process.exit(1);
console.log('LCP_OK');
