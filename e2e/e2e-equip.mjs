// Parcours Equip : catalogue → catégorie → fiche → comparer 2 produits → comparateur → devis groupé sans compte (vérifié en base).
import puppeteer from 'puppeteer-core';
import { SITE as BASE, CHROME, psql, gotoReady } from './e2e-env.mjs';
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
const errors = [];
p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
p.on('console', (m) => m.type() === 'error' && !/401|TUNNEL|403|tile\.openstreetmap|accounts\.google/.test(m.text()) && errors.push(m.text().slice(0, 300)));
const ok = (s) => console.log('✔', s);
const waitText = (t, ms = 30000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = (t, sel = 'button,a') => p.evaluate((t, sel) => { const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent); el?.click(); return !!el; }, t, sel);
try {
  await gotoReady(p, `${BASE}/equip`);
  await p.evaluate(() => localStorage.removeItem('wisal.equip.compare'));
  await waitText('Équipement dentaire');
  if (!(await clickText('Stérilisation et hygiène', 'a'))) throw new Error('puce catégorie absente');
  await p.waitForFunction(() => location.search.includes('category=sterilisation'), { timeout: 30000 });
  await waitText('Autoclave classe B 22 L');
  ok('catalogue filtré par catégorie');
  await clickText('Autoclave classe B 18 L', 'a');
  await p.waitForFunction(() => location.pathname.startsWith('/equip/') && !location.pathname.endsWith('/equip'), { timeout: 30000 });
  await waitText('Caractéristiques');
  if (!(await p.$('script[type="application/ld+json"]'))) throw new Error('JSON-LD absent');
  ok('fiche produit (caractéristiques, JSON-LD)');
  await clickText('Comparer');
  await waitText('Ajoutez un 2ᵉ produit');
  ok('produit ajouté, bac du comparateur visible');
  await p.evaluate(() => [...document.querySelectorAll('section a')].find((a) => a.textContent?.includes('Autoclave'))?.click());
  await p.waitForFunction(() => document.body.innerText.includes('Comparer') && !document.body.innerText.includes('Autoclave classe B 18 L\nNeuf'), { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 800));
  await p.evaluate(() => [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-pressed') === 'false' && x.textContent?.includes('Comparer'))?.click());
  await waitText('Comparer (2)');
  ok('deuxième produit ajouté depuis « Produits similaires »');
  await clickText('Comparer (2)', 'a');
  await p.waitForFunction(() => location.pathname === '/equip/comparer', { timeout: 30000 });
  await waitText('Capacité');
  const cols = await p.$$eval('thead th', (t) => t.length);
  if (cols !== 3) throw new Error(`colonnes attendues 3, reçues ${cols}`);
  await p.evaluate(() => document.querySelector('[role="switch"], input[type="checkbox"][role="switch"], label:has(input[type=checkbox]) input')?.click());
  ok('comparateur : 2 produits alignés');
  await p.screenshot({ path: '/tmp/shots/eq-compare-m.png', fullPage: true });
  // devis groupé sans compte (lot backlog : devis invité) ; le lien de connexion ramène au comparateur
  const loginHref = await p.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Se connecter' && a.closest('form'))?.getAttribute('href'));
  if (!loginHref || !decodeURIComponent(loginHref).includes('suite=/equip/comparer')) throw new Error('lien « Se connecter » sans retour au comparateur : ' + loginHref);
  const email = `equip.${Date.now()}@wisal.test`;
  await p.type('input[name=name]', 'Imane Tazi');
  await p.type('input[name=phone]', '0677889900');
  await p.type('input[name=email]', email);
  await p.type('input[autocomplete="address-level2"]', 'Rabat');
  await clickText('Recevoir mon devis');
  await waitText('Demande envoyée');
  const lead = psql(`select rubric||'/'||type||'/'||coalesce(city,'')||'/'||jsonb_array_length(data->'products') from leads where guest_email='${email}'`);
  if (lead !== 'equip/demande_devis/Rabat/2') throw new Error('lead du devis groupé inattendu : ' + lead);
  ok('devis groupé sans compte envoyé (lead equip/demande_devis, 2 produits, Rabat)');
  if (errors.length) throw new Error('Erreurs console/page :\n' + errors.join('\n'));
  console.log('E2E_EQUIP_OK');
} catch (e) {
  console.log('ÉCHEC', e.message);
  await p.screenshot({ path: '/tmp/shots/eq-fail.png', fullPage: true });
  if (errors.length) console.log(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await b.close();
}
