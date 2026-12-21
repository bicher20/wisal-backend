// axe-core sur les pages touchées par JURIDIQUE-CONTACT (21/12/2026) : pages légales FR/AR, accueil (bouton WhatsApp,
// contact du pied de page), fiche formation payante, crédits et panier (mentions de paiement). 0 violation sérieuse.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { API, CHROME, E2E_DIR, SITE, apiClient, gotoReady, logMark, otpFor, psql, sleep } from './e2e-env.mjs';

const axe = readFileSync(path.join(E2E_DIR, 'node_modules/axe-core/axe.min.js'), 'utf8');
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 300000 });
let bad = 0;
async function run(page, p, tag) {
  await gotoReady(page, SITE + p);
  await sleep(800);
  await page.evaluate(axe);
  const res = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ' :: ' + n.html.slice(0, 200)) })));
  const serious = res.filter((v) => ['serious', 'critical'].includes(v.impact));
  bad += serious.length;
  console.log(`${serious.length ? '✗' : '✓'} ${tag} ${p}${res.length > serious.length ? `  (mineur : ${res.filter((v) => !serious.includes(v)).map((v) => v.id).join(', ')})` : ''}`);
  for (const v of serious) console.log(`   [${v.impact}] ${v.id} : ${v.help} → ${v.nodes.join(' | ')}`);
}
const course = psql(`select c.slug from academy_courses c join academy_sessions s on s.course_id = c.id where c.status = 'published' and s.price > 0 and s.starts_at > now() order by s.starts_at limit 1`);
const listing = psql(`select slug from listings where rubric = 'immo' and status = 'published' order by created_at desc limit 1`);
const PUBLIC = ['/', '/mentions-legales', '/ar/mentions-legales', '/conditions', '/ar/conditions', '/confidentialite', '/cgv', '/ar/cgv', '/cookies', `/academy/${course}`, `/immo/annonce/${listing}`];

// Compte client pour les écrans de paiement
const email = `axe.juridique.${Date.now()}@wisal.test`;
const api = apiClient(API);
const mark = logMark();
await api('/api/auth/register', { body: { email, password: 'MotDePasse2026', firstName: 'Axe', lastName: 'Juridique', phone: '0612345678', accountType: 'practitioner', organizationName: 'Cabinet Axe', city: 'Meknès', acceptTerms: true } });
await api('/api/auth/verify-email', { body: { email, code: await otpFor(email, { after: mark }) } });
const variant = psql(`select v.id from supply_products p join supply_variants v on v.product_id = p.id where p.status = 'active' and v.active and v.stock > 0 limit 1`);
await api('/api/supply/cart/items', { body: { variantId: variant, qty: 1 } });
const host = new URL(SITE).hostname;

for (const [w, h] of [[390, 844], [1440, 1000]]) {
  const ctx = await b.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: w, height: h });
  for (const p of PUBLIC) await run(page, p, `visiteur ${w}`);
  await page.setCookie(...[...api.jar].map(([name, value]) => ({ name, value, domain: host, path: name === 'wisal_rt' || name === 'wisal_dev' ? '/api/auth' : '/' })));
  for (const p of ['/espace/credits', '/supply/panier']) await run(page, p, `connecté ${w}`);
  await ctx.close();
}
await b.close();
console.log(bad ? `AXE_JURIDIQUE_FAILED ${bad}` : 'AXE_JURIDIQUE_OK');
process.exit(bad ? 1 : 0);
