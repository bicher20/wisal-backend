// Parcours ciblés du lot « backlog » : filtres et chiffres clés Transfer, cession et devis sans compte,
// bouton Comparer du catalogue Equip, espace « Mes demandes » (dossiers de cession, détail, pièces).
// Environnement : voir e2e-env.mjs (SITE, API, DB, WORKER_LOG).
import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';
import { SITE, API, CHROME, psql, otpFor, logMark, gotoReady } from './e2e-env.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (s) => console.log('✔', s);
const stamp = Date.now();

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', `--user-data-dir=/tmp/chrome-e2e-backlog-${stamp}`], headless: true, protocolTimeout: 240000 });
const p = await b.newPage();
await p.setViewport({ width: 1366, height: 900 });
p.setDefaultNavigationTimeout(180000);
p.setDefaultTimeout(60000);
const errors = [];
p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
p.on('console', (m) => m.type() === 'error' && !/401|403|409|TUNNEL|Failed to load resource|tile/.test(m.text()) && errors.push(m.text().slice(0, 300)));
const waitText = (t, ms = 60000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const fill = async (sel, v) => { await p.waitForSelector(sel); await p.type(sel, v); };

try {
  // 1. Transfer : chiffres clés et filtres
  const all = await (await fetch(`${API}/api/transfer/listings?perPage=48`)).json();
  const withChairs = all.items.filter((i) => i.keyFigures?.chairs);
  if (!withChairs.length) throw new Error('aucune carte avec chiffres clés dans l’API');
  await p.goto(`${SITE}/transfer`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('article a[href^="/transfer/annonce/"]');
  await waitText('Fauteuils');
  ok(`cartes Transfer avec chiffres clés (${withChairs.length}/${all.items.length} annonces)`);
  const rr = withChairs[0].keyFigures.revenueRange;
  const expected = (await (await fetch(`${API}/api/transfer/listings?revenueRange=${rr}&minChairs=2`)).json()).total;
  await p.goto(`${SITE}/transfer?revenueRange=${rr}&minChairs=2`, { waitUntil: 'domcontentloaded' });
  await sleep(1500);
  const shown = await p.$$eval('article a[href^="/transfer/annonce/"]', (a) => a.length);
  if (shown !== expected) throw new Error(`filtres : ${shown} cartes, API ${expected}`);
  await waitText('Chiffre d’affaires');
  ok(`filtres CA + fauteuils appliqués depuis l’URL (${shown} résultat(s))`);

  // 2. Cession sans compte
  const sellerEmail = `cedant.${stamp}@wisal.test`;
  await p.goto(`${SITE}/transfer/ceder`, { waitUntil: 'domcontentloaded' });
  await fill('input[name=name]', 'Dr Amine Tazi');
  await fill('input[name=phone]', '0661223344');
  await fill('input[name=email]', sellerEmail);
  await fill('textarea[name=message]', 'Cabinet de deux fauteuils à Fès, je souhaite céder d’ici un an.');
  await p.click('form button[type=submit]');
  await waitText('reçue');
  const sellerLead = psql(`select rubric||'/'||type from leads where guest_email='${sellerEmail}'`);
  if (sellerLead !== 'transfer/cession_cabinet') throw new Error('lead cédant : ' + sellerLead);
  ok('cession sans compte : lead transfer/cession_cabinet créé');

  // 3. Equip : bouton Comparer sur les cartes, devis sans compte
  await gotoReady(p, `${SITE}/equip`);
  await p.waitForSelector('article button[aria-pressed]');
  const clicked = await p.evaluate(() => {
    const el = [...document.querySelectorAll('article button[aria-pressed="false"]')].find((x) => x.offsetParent);
    el?.scrollIntoView();
    el?.click();
    return !!el;
  });
  if (!clicked) throw new Error('aucun bouton Comparer visible');
  await p.waitForSelector('article button[aria-pressed="true"]');
  ok('catalogue Equip : « Comparer » ajoute le produit au comparateur');
  const slug = await p.$eval('article a[href^="/equip/"]', (a) => a.getAttribute('href'));
  const quoteEmail = `devis.${stamp}@wisal.test`;
  await p.goto(`${SITE}${slug}`, { waitUntil: 'domcontentloaded' });
  await fill('input[name=name]', 'Dr Salma Idrissi');
  await fill('input[name=phone]', '0662334455');
  await fill('input[name=email]', quoteEmail);
  await p.evaluate(() => [...document.querySelectorAll('form button[type=submit]')].find((x) => x.offsetParent)?.click());
  await waitText('Demande envoyée');
  const qLead = psql(`select rubric||'/'||type from leads where guest_email='${quoteEmail}'`);
  if (qLead !== 'equip/demande_devis') throw new Error('lead devis : ' + qLead);
  ok('devis Equip sans compte : lead créé');

  // 4. Espace : inscription, demande de financement, dossier de cession, détail et pièce
  const email = `backlog.${stamp}@wisal.test`;
  await p.goto(`${SITE}/inscription`, { waitUntil: 'domcontentloaded' });
  for (const [n, v] of [['firstName', 'Omar'], ['lastName', 'Bennani'], ['organizationName', 'Cabinet Bennani'], ['email', email], ['phone', '0661234567'], ['password', 'MotDePasse2026']]) await fill(`input[name=${n}]`, v);
  if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
  const mark = logMark();
  await p.click('button[type=submit]');
  await waitText('Dernière étape');
  const code = await otpFor(email, { after: mark });
  await p.keyboard.type(code);
  await p.waitForFunction(() => location.pathname === '/espace', { timeout: 60000 });
  ok('compte créé');
  const listing = all.items[0];
  const created = await p.evaluate(async (API, listingId) => {
    const csrf = (await (await fetch(`${API}/api/auth/csrf`, { credentials: 'include' })).json()).csrfToken;
    const post = (path, body) => fetch(`${API}${path}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) });
    const lead = await (await post('/api/leads', { rubric: 'finance', type: 'demande_financement', city: 'Rabat', message: 'Financement d’un fauteuil.', data: { montant: 350000, objet: 'equipement' } })).json();
    const nda = await (await fetch(`${API}/api/transfer/nda`)).json();
    const acc = await post(`/api/transfer/listings/${listingId}/access`, { message: 'Praticien installé à Rabat, je cherche à reprendre un cabinet.', acceptNda: true, ndaVersion: nda.version });
    return { lead, access: acc.status };
  }, API, listing.id);
  if (!created.lead.id || created.access !== 201) throw new Error('création : ' + JSON.stringify(created));
  await p.goto(`${SITE}/espace/demandes`, { waitUntil: 'domcontentloaded' });
  await waitText('Dossiers de cession demandés');
  await waitText(listing.title);
  ok('espace : dossier de cession demandé listé');
  await p.click(`a[href="/espace/demandes/${created.lead.id}"]`);
  await p.waitForFunction((id) => location.pathname === `/espace/demandes/${id}`, {}, created.lead.id);
  await waitText(created.lead.reference);
  await waitText('Ajouter une pièce');
  const pdf = `/tmp/backlog-${stamp}.pdf`;
  writeFileSync(pdf, '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
  const input = await p.$('input[type=file]');
  await input.uploadFile(pdf);
  await waitText(`backlog-${stamp}.pdf`);
  ok('détail de la demande : référence, suivi et pièce ajoutée');
  await p.screenshot({ path: `/tmp/shots/backlog-demande.png` });

  if (errors.length) throw new Error('erreurs console :\n' + errors.join('\n'));
  console.log('OK e2e-backlog');
} finally {
  await b.close();
}
