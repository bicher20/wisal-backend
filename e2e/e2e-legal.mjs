// Textes légaux : brouillons « en cours de validation » (noindex) puis, après publication, FR et AR (rtl), sans bandeau (v1).
// Usage : node e2e-legal.mjs <url-site> <phase:draft|published|provisional>
// provisional (J0, 19/12) : textes publiés par `seed-legal` avec le bandeau « Version provisoire — en cours de validation juridique ».
import puppeteer from 'puppeteer-core';
import { SITE, CHROME } from './e2e-env.mjs';
const [base = SITE, phase = 'draft'] = process.argv.slice(2);
const slugs = ['mentions-legales', 'confidentialite', 'conditions', 'cookies', 'cgv'];
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 300000, timeout: 120000 });
const p = await b.newPage();
p.setDefaultTimeout(90000);
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
// Préchargements (?_rsc) de rubriques d'autres agents pas encore fusionnées : ignorés ; tout autre 404 est une erreur
p.on('response', (r) => { if (r.status() === 404 && !r.url().includes('/inconnue') && !r.url().includes('_rsc=')) errors.push('404 ' + r.url()); });
// Les 404 sont suivis via les réponses (ci-dessous) ; le message console générique est ignoré
p.on('console', (m) => m.type() === 'error' && !/401|TUNNEL|403|Failed to load resource/.test(m.text()) && errors.push(m.text()));
let fail = 0;
// Machine partagée et chargée : une nouvelle tentative par navigation
const go = async (url) => {
  try { return await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 150000 }); }
  catch { return p.goto(url, { waitUntil: 'domcontentloaded', timeout: 150000 }); }
};
const check = (ok, msg) => { console.log(ok ? '✔' : '✘', msg); if (!ok) fail++; };
for (const vp of [{ width: 390, height: 844, isMobile: true }, { width: 1440, height: 1000 }]) {
  await p.setViewport(vp);
  for (const s of phase === 'published' ? ['confidentialite'] : slugs) {
    for (const ar of [false, true]) {
      const url = `${base}${ar ? '/ar' : ''}/${s}`;
      const res = await go(url);
      // Le contenu arrive en flux (Suspense) : attendre le titre de la page avant de vérifier
      await p.waitForSelector('main h1', { timeout: 120000 }).catch(() => {});
      const info = await p.evaluate(() => ({
        robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '',
        text: document.body.innerText,
        dir: document.querySelector('[dir="rtl"]') ? 'rtl' : 'ltr',
        lang: document.querySelector('[lang="ar"]') ? 'ar' : 'fr',
        h1: document.querySelectorAll('h1').length,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        version: /Version \d+|الصيغة \d+/.test(document.body.innerText),
      }));
      const tag = `${vp.width}px ${url}`;
      check([200, 304].includes(res.status()), `${tag} répond 200`);
      check(info.h1 === 1 && !info.overflow, `${tag} un seul h1, pas de débordement horizontal`);
      if (ar) check(info.dir === 'rtl' && info.lang === 'ar', `${tag} en arabe, de droite à gauche`);
      if (phase === 'draft') {
        check(/en cours de validation|قيد المصادقة/.test(info.text) && /noindex/.test(info.robots), `${tag} « en cours de validation » et noindex`);
        check(!/Projet préliminaire|مشروع أولي/.test(info.text), `${tag} aucun texte de brouillon exposé`);
      } else if (phase === 'provisional') {
        // Revalidation demandée par seed-legal juste avant (file du worker) : une page encore en cache est rechargée une fois
        if (!/en cours de validation juridique|قيد المصادقة القانونية/.test(info.text)) {
          await new Promise((r) => setTimeout(r, 3000));
          await go(url);
          await p.waitForSelector('main h1', { timeout: 120000 }).catch(() => {});
          Object.assign(info, await p.evaluate(() => ({ robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '', text: document.body.innerText })));
        }
        check(/en cours de validation juridique|قيد المصادقة القانونية/.test(info.text) && !/noindex/.test(info.robots), `${tag} publié, bandeau « version provisoire », indexable`);
        check(!/Projet préliminaire|مشروع أولي|Page en cours de validation/.test(info.text), `${tag} ni brouillon ni page d’attente`);
      } else {
        // Textes définitifs v1 (21/12/2026) : plus aucun bandeau « projet préliminaire » ni « version provisoire »
        { const okp = info.version && !/Projet préliminaire|مشروع أولي|Version provisoire|نسخة مؤقتة/.test(info.text) && !/noindex/.test(info.robots); if (!okp) console.log('DEBUG', JSON.stringify({ v: info.version, r: info.robots, t: info.text.slice(0, 300) })); check(okp, `${tag} texte définitif affiché (date, version, sans bandeau), indexable`); }
        await p.screenshot({ path: `/tmp/shots/legal-${ar ? 'ar' : 'fr'}-${vp.width}.png`, fullPage: false });
      }
    }
  }
}
check(errors.length === 0, `aucune erreur de page ou de console${errors.length ? ' : ' + errors.slice(0, 3).join(' | ') : ''}`);
const nf = await go(`${base}/ar/inconnue`);
// La page « introuvable » arrive en flux après le squelette : attendre son contenu (ou 60 s) avant de vérifier
await p.waitForFunction(() => /introuvable|404|could not be found/i.test(document.body.innerText) && /noindex/.test(document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? ''), { timeout: 60000 }).catch(() => {});
// Avec le rendu en flux (Cache Components), une page inconnue répond 404 ou 200 + page « introuvable » non indexée (même règle que /immo)
const nfInfo = await p.evaluate(() => ({ robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '', text: document.body.innerText }));
check(nf.status() === 404 || (/noindex/.test(nfInfo.robots) && /introuvable|404|could not be found/i.test(nfInfo.text)), '/ar/inconnue : page introuvable, non indexée');
await b.close();
console.log(fail ? `E2E_LEGAL_FAILED ${fail}` : 'E2E_LEGAL_OK');
process.exit(fail ? 1 : 0);
