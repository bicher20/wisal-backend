import { readFileSync } from 'node:fs';
import { BASE, PRIVATE, PUBLIC, browser, login, slug } from './lib-audit.mjs';
const axe = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const s = await slug();
const b = await browser();
let bad = 0;
async function run(page, path, tag) {
  await page.goto(BASE + path, { waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 600));
  await page.evaluate(axe);
  const res = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ' :: ' + (n.failureSummary || '').split('\n').slice(1, 2).join('')) })));
  const serious = res.filter((v) => ['serious', 'critical'].includes(v.impact));
  const minor = res.filter((v) => !['serious', 'critical'].includes(v.impact));
  bad += serious.length;
  console.log(`${serious.length ? '✗' : '✓'} ${tag} ${path}${minor.length ? `  (mineur: ${minor.map((v) => v.id).join(', ')})` : ''}`);
  for (const v of serious) { console.log(`   [${v.impact}] ${v.id}: ${v.help}`); v.nodes.forEach((n) => console.log('      ' + n.slice(0, 220))); }
}
for (const [w, h] of [[390, 844], [1440, 1000]]) {
  const ctx = await b.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: w, height: h });
  for (const p of PUBLIC(s).filter((p) => !p.includes('?') || p === '/immo?city=Inconnue')) await run(page, p, `anon${w}`);
  await login(page);
  for (const p of PRIVATE) await run(page, p, `auth${w}`);
  await ctx.close();
}
await b.close();
if (!bad) console.log('AXE_OK');
