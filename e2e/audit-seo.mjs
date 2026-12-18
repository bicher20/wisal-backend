import { BASE, browser, slug } from './lib-audit.mjs';
const s = await slug();
const b = await browser();
const p = await b.newPage();
const pages = { '/': 'index', '/immo': 'index', '/immo?city=Casablanca': 'index', [`/immo/annonce/${s}`]: 'index', '/connexion': 'noindex', '/inscription': 'noindex', '/mot-de-passe-oublie': 'noindex', '/espace': 'noindex', '/immo/annonce/introuvable-xyz': 'noindex' };
const titles = new Map();
let fail = 0;
for (const [path, want] of Object.entries(pages)) {
  const html = await fetch(BASE + path, { headers: { 'User-Agent': 'Googlebot/2.1' } }).then((r) => r.text());
  await p.setJavaScriptEnabled(false);
  await p.setContent(html);
  const m = await p.evaluate(() => ({
    title: document.title,
    desc: document.querySelector('meta[name=description]')?.content ?? '',
    canonical: document.querySelector('link[rel=canonical]')?.getAttribute('href') ?? '',
    robots: [...document.querySelectorAll('meta[name=robots]')].map((x) => x.content).join(' | '),
    og: document.querySelector('meta[property="og:title"]')?.content ?? '',
    h1: document.querySelectorAll('h1').length,
    lang: document.documentElement.lang,
    ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map((x) => x.textContent),
  }));
  const errs = [];
  if (!m.title) errs.push('title vide');
  if (titles.has(m.title) && want === 'index') errs.push(`title dupliqué avec ${titles.get(m.title)}`);
  titles.set(m.title, path);
  if (want === 'index') {
    if (m.desc.length < 50) errs.push(`description courte (${m.desc.length})`);
    if (!m.canonical) errs.push('canonical manquant');
    if (/noindex/.test(m.robots)) errs.push('noindex inattendu');
    if (!m.og) errs.push('og:title manquant');
  } else if (!/noindex/.test(m.robots)) errs.push('noindex manquant');
  if (m.h1 !== 1 && want === 'index') errs.push(`h1 = ${m.h1}`);
  if (m.lang !== 'fr') errs.push(`lang=${m.lang}`);
  for (const j of m.ld) { try { const o = JSON.parse(j); if (!o['@type']) errs.push('JSON-LD sans @type'); } catch { errs.push('JSON-LD invalide'); } }
  if (path.includes('/annonce/') && want === 'index' && !m.ld.length) errs.push('JSON-LD manquant sur la fiche');
  console.log(`${errs.length ? '✗' : '✓'} ${path}  « ${m.title} »  canonical=${m.canonical} robots=${m.robots || '-'} h1=${m.h1} ld=${m.ld.length}`);
  errs.forEach((e) => console.log('    ' + e));
  fail += errs.length;
}
for (const f of ['/robots.txt', '/sitemap.xml', '/llms.txt']) console.log(`   ${f} → ${(await fetch(BASE + f)).status}`);
await b.close();
console.log(fail ? `SEO_FAIL ${fail}` : 'SEO_OK');
