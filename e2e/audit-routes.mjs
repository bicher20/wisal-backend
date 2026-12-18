import { BASE, IGNORE, PRIVATE, PUBLIC, browser, login, slug } from './lib-audit.mjs';
import { mkdirSync } from 'node:fs';
mkdirSync('/tmp/audit', { recursive: true });
const s = await slug();
const b = await browser();
const problems = [];
const links = new Set();
async function visit(page, path, tag, vw) {
  const errs = [];
  const onC = (m) => { if (['error', 'warn'].includes(m.type()) && !IGNORE.test(m.text()) && !IGNORE.test(m.location()?.url ?? '')) errs.push(`[${m.type()}] ${m.text().slice(0, 200)}`); };
  const onE = (e) => errs.push(`[pageerror] ${e.message.slice(0, 200)}`);
  page.on('console', onC); page.on('pageerror', onE);
  const res = await page.goto(BASE + path, { waitUntil: 'networkidle2', timeout: 90000 }).catch((e) => ({ status: () => 'ERR ' + e.message }));
  await new Promise((r) => setTimeout(r, 700));
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, path: location.pathname + location.search, hrefs: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')) }));
  m.hrefs.filter((h) => h && h.startsWith('/') && !h.startsWith('//')).forEach((h) => links.add(h.split('#')[0]));
  if (m.sw > m.iw + 1) errs.push(`overflow ${m.sw}>${m.iw}`);
  const name = `${tag}-${vw}-${path.replace(/[^a-z0-9]+/gi, '_').slice(0, 60) || 'home'}`;
  await page.screenshot({ path: `/tmp/audit/${name}.png`, fullPage: true });
  page.off('console', onC); page.off('pageerror', onE);
  const st = typeof res?.status === 'function' ? res.status() : '?';
  console.log(`${errs.length ? '✗' : '✓'} ${tag} ${vw} ${path} → ${m.path} [${st}]`);
  for (const e of errs) { console.log('    ' + e); problems.push(`${tag} ${vw} ${path}: ${e}`); }
}
for (const [vw, w, h] of [['m', 390, 844], ['d', 1440, 1000]]) {
  const ctx = await b.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: w, height: h, isMobile: w < 600, hasTouch: w < 600 });
  for (const p of [...PUBLIC(s), ...PRIVATE]) await visit(page, p, 'anon', vw);
  await login(page);
  for (const p of [...PRIVATE, `/immo/annonce/${s}`, '/']) await visit(page, p, 'auth', vw);
  await ctx.close();
}
// liens internes
const broken = [];
for (const l of [...links].sort()) {
  const r = await fetch(BASE + l, { redirect: 'manual' });
  if (r.status >= 400) broken.push(`${r.status} ${l}`);
}
console.log('\nLiens internes vérifiés :', links.size, '— cassés :', broken.length);
broken.forEach((x) => console.log('  ' + x));
await b.close();
if (!problems.length) console.log('ROUTES_OK');
