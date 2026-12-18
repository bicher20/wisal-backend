// E2E « À la une » : encart séparé et étiqueté, filtres respectés, tri par prix honnête, mesure des affichages/clics.
// Environnement : voir e2e-env.mjs ; données : seed-e2e.mjs (mises en avant de démo).
import puppeteer from 'puppeteer-core';
import { SITE, CHROME, psql } from './e2e-env.mjs';
const ok = (s) => console.log('✔', s);
const fail = (s) => {
  console.log('✘', s);
  process.exitCode = 1;
};
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu'], headless: true, timeout: 180000, protocolTimeout: 300000 });
const errors = [];
for (const [w, h, label] of [[1440, 1000, 'desktop'], [390, 844, 'mobile']]) {
  const p = await b.newPage();
  await p.setViewport({ width: w, height: h, isMobile: w < 600, hasTouch: w < 600 });
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/401|TUNNEL|403|tile\.openstreetmap|ERR_/.test(m.text()) && errors.push(m.text()));
  await p.goto(`${SITE}/immo?city=Casablanca&sort=price_asc`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await p.waitForSelector('section[aria-label="Résultats"]', { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1500));
  const data = await p.evaluate(() => {
    const block = document.querySelector('[aria-labelledby="a-la-une"]');
    const labels = block ? [...block.querySelectorAll('li p span:first-child')].map((s) => s.textContent) : [];
    const featuredTitles = block ? [...block.querySelectorAll('article h2, article h3')].map((h) => h.textContent) : [];
    const results = document.querySelector('section[aria-label="Résultats"]');
    // Cartes organiques : enfants directs de la liste, enveloppées depuis la synchronisation carte ↔ liste (div[data-listing-id])
    const organic = [...results.querySelectorAll(':scope > article, :scope > div > article')].map((a) => ({
      title: a.querySelector('h2, h3')?.textContent,
      price: Number((a.textContent.match(/([\d\s\u202f\u00a0]+) MAD/) ?? [])[1]?.replace(/\D/g, '')),
      city: a.textContent.includes('Casablanca'),
    }));
    return { hasBlock: !!block, labels, featuredTitles, organic, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
  });
  if (data.hasBlock && data.labels.length >= 1 && data.labels.every((l) => l === 'Sponsorisé' || l === 'Sélection Wisal')) ok(`${label} : encart « À la une » étiqueté (${data.labels.join(', ')})`);
  else fail(`${label} : encart manquant ou mal étiqueté ${JSON.stringify(data.labels)}`);
  // Seule l'annonce de Casablanca est à la une à Casablanca (celle de Rabat est filtrée)
  if (data.featuredTitles.length === 1 && /Cabinet dentaire équipé/.test(data.featuredTitles[0])) ok(`${label} : l'encart respecte le filtre ville`);
  else fail(`${label} : encart inattendu ${JSON.stringify(data.featuredTitles)}`);
  const prices = data.organic.map((o) => o.price);
  const sorted = [...prices].sort((a, b) => a - b);
  if (prices.length > 0 && JSON.stringify(prices) === JSON.stringify(sorted)) ok(`${label} : résultats strictement triés par prix (${prices.join(' < ')})`);
  else fail(`${label} : tri organique faux ${JSON.stringify(prices)}`);
  if (!data.organic.some((o) => data.featuredTitles.includes(o.title))) ok(`${label} : l'annonce à la une n'est pas répétée dans les résultats`);
  else fail(`${label} : doublon encart/résultats`);
  if (!data.overflow) ok(`${label} : pas de débordement horizontal`);
  else fail(`${label} : débordement horizontal`);
  await p.screenshot({ path: `/tmp/shots/featured-${label}.png`, fullPage: false });
  await p.close();
}
// Filtre budget : l'encart applique les filtres de la recherche (2,45 M exclu). Invariant exact, indépendant des données :
// aucune annonce de l'encart au-dessus du budget ; encart masqué si aucune mise en avant active ne correspond en base.
{
  const p = await b.newPage();
  await p.goto(`${SITE}/immo?city=Casablanca&maxPrice=30000`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await p.waitForSelector('section[aria-label="Résultats"]', { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1500));
  const shown = await p.evaluate(() => {
    const block = document.querySelector('[aria-labelledby="a-la-une"]');
    return block ? [...block.querySelectorAll('article')].map((a) => ({ title: a.querySelector('h2, h3')?.textContent ?? '', price: Number((a.textContent.match(/([\d\s\u202f\u00a0]+) MAD/) ?? [])[1]?.replace(/\D/g, '')) })) : null;
  });
  const matching = Number(psql("select count(distinct l.id) from listing_promotions pr join listings l on l.id=pr.listing_id where pr.status='active' and pr.starts_at <= now() and pr.ends_at > now() and l.status='published' and l.rubric='immo' and l.city='Casablanca' and l.price <= 30000"));
  const over = (shown ?? []).filter((x) => !(x.price <= 30000));
  if (over.length) fail(`budget : l’encart montre une annonce hors budget ${JSON.stringify(over)}`);
  else if (matching === 0 && shown) fail(`budget : encart affiché sans mise en avant compatible ${JSON.stringify(shown)}`);
  else if (matching > 0 && !shown) fail('budget : encart masqué alors qu’une mise en avant correspond');
  else ok(shown ? `budget max 30 000 : encart limité aux annonces dans le budget (${shown.map((x) => x.price).join(', ')})` : 'budget max 30 000 : encart masqué (aucune mise en avant ne correspond)');
  await p.close();
}
// Mesure : affichage puis clic comptés (agrégés)
{
  const before = Number(psql("select coalesce(sum(impressions),0)||':'||coalesce(sum(clicks),0) from promotion_exposures").split(':')[0]);
  const p = await b.newPage();
  await p.setViewport({ width: 1440, height: 1000 });
  await p.goto(`${SITE}/immo?city=Casablanca&sort=recent`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await p.waitForSelector('section[aria-label="Résultats"]', { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1500));
  await new Promise((r) => setTimeout(r, 2000));
  await p.evaluate(() => document.querySelector('[aria-labelledby="a-la-une"] article a')?.click());
  await new Promise((r) => setTimeout(r, 2500));
  const [imp, clk] = psql("select coalesce(sum(impressions),0)||':'||coalesce(sum(clicks),0) from promotion_exposures").split(':').map(Number);
  if (imp > before && clk >= 1) ok(`mesure : ${imp} affichage(s), ${clk} clic(s) enregistrés`);
  else fail(`mesure absente (affichages ${imp}, clics ${clk})`);
  await p.close();
}
if (errors.length) fail(`erreurs navigateur : ${errors.slice(0, 3).join(' | ')}`);
else ok('aucune erreur navigateur');
await b.close();
if (!process.exitCode) console.log('E2E_FEATURED_OK');
