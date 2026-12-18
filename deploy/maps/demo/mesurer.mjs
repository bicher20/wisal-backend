// Mesure le rendu de la carte dans les 4 villes depuis un poste (pas sur le serveur).
//   npm i puppeteer-core@24 && node mesurer.mjs https://tiles.wisal.ma [chemin/vers/chrome] [--rapide]
// --rapide : ordinateur, zoom 12 seulement (4 mesures au lieu de 16).
// Produit mesures-cartes.json et des captures dans captures/. Sans GPU, les temps sont pessimistes : noter le matériel.
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const rapide = process.argv.includes('--rapide');
const base = (args[0] || 'https://tiles.wisal.ma').replace(/\/$/, '');
const chrome = args[1] || '/usr/bin/google-chrome';
const VILLES = ['casablanca', 'rabat', 'marrakech', 'tanger'];
mkdirSync('captures', { recursive: true });
const b = await puppeteer.launch({ executablePath: chrome, headless: true, // Rendu logiciel (SwiftShader) : fonctionne sans carte graphique, temps pessimistes
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const out = { base, date: new Date().toISOString(), villes: {} };
let erreurs = 0;
for (const v of VILLES) {
  out.villes[v] = {};
  for (const [ecran, w, h] of [['ordinateur', 1440, 1000], ['mobile', 390, 844]]) {
    for (const z of [12, 15]) {
      if (rapide && (ecran === 'mobile' || z === 15)) continue;
      const p = await b.newPage();
      await p.setViewport({ width: w, height: h, isMobile: ecran === 'mobile', hasTouch: ecran === 'mobile' });
      const errs = [];
      p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
      p.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
      await p.goto(`${base}/demo/?ville=${v}&z=${z}`, { waitUntil: 'load', timeout: 120000 });
      let res;
      try {
        await p.waitForFunction(() => window.__firstIdleMs !== undefined, { timeout: 90000 });
        res = await p.evaluate(() => ({ renduMs: window.__firstIdleMs, ...window.__pmtilesStats() }));
      } catch {
        errs.push('rendu complet non atteint en 90 s');
        res = await p.evaluate(() => (window.__pmtilesStats ? window.__pmtilesStats() : {})).catch(() => ({}));
      }
      await p.screenshot({ path: `captures/${v}-z${z}-${ecran}.png` });
      out.villes[v][`${ecran}-z${z}`] = { ...res, erreursConsole: errs };
      erreurs += errs.length;
      await p.close();
    }
  }
}
await b.close();
writeFileSync('mesures-cartes.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out.villes, null, 1));
console.log(erreurs === 0 ? 'RENDU_OK' : `ERREURS ${erreurs}`);
process.exit(erreurs === 0 ? 0 : 1);
