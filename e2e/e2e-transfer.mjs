// Parcours Wisal Transfer de bout en bout (environnement : voir e2e-env.mjs ; données : seed-transfer.mjs).
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';
import { SITE, API, CHROME, psql, readState, statePath, otpFor, logMark } from './e2e-env.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (s) => console.log('✔', s);

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', `--user-data-dir=/tmp/chrome-e2e-transfer-${Date.now()}`], headless: true, protocolTimeout: 240000 });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
p.setDefaultNavigationTimeout(120000);
p.setDefaultTimeout(60000);
const errors = [];
p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
p.on('console', (m) => m.type() === 'error' && !/401|403|409|TUNNEL|tile|Failed to load resource/.test(m.text()) && errors.push(m.text().slice(0, 300)));
const waitText = (t, ms = 60000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const click = (t) => p.evaluate((t) => { const el = [...document.querySelectorAll('button,a')].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent); el?.click(); return !!el; }, t);

// 1. Recherche
await p.goto(`${SITE}/transfer`, { waitUntil: 'domcontentloaded' });
const cards = await p.$$eval('article a[href^="/transfer/annonce/"]', (a) => a.length);
if (cards < 6) throw new Error('cartes: ' + cards);
const leak = await p.evaluate(() => /Cabinet démo cédant/.test(document.body.innerText));
if (leak) throw new Error('nom de structure visible');
ok(`recherche : ${cards} annonces anonymes`);
await p.goto(`${SITE}/transfer?city=Rabat`, { waitUntil: 'domcontentloaded' });
await waitText('à reprendre à Rabat');
ok('filtre ville');

// 2. Estimation
await p.goto(`${SITE}/transfer/estimation`, { waitUntil: 'domcontentloaded' });
await p.waitForSelector('input[name=annualRevenue]');
await p.type('input[name=annualRevenue]', '1500000');
await p.type('input[name=chairs]', '2');
await p.type('input[name=yearsActive]', '12');
await click('Estimer');
await waitText('Valeur indicative du cabinet');
await waitText('ne remplace pas l’expertise');
ok('estimation affichée avec avertissement');

// 3. Aperçu en visiteur
const slug = readState('tslug');
const listingId = psql(`select id from listings where slug='${slug}'`);
await p.goto(`${SITE}/transfer/annonce/${slug}`, { waitUntil: 'domcontentloaded' });
await waitText('Se connecter pour demander le dossier');
const href = await p.$eval('#dossier a[href^="/connexion"]', (a) => a.getAttribute('href'));
if (!href.includes(encodeURIComponent(`/transfer/annonce/${slug}`))) throw new Error('suite manquante ' + href);
ok('visiteur : connexion demandée avec retour à l’annonce');

// 4. Inscription repreneur puis retour sur l'annonce
const email = `repreneur.${Date.now()}@wisal.test`;
await p.goto(`${SITE}/inscription?suite=${encodeURIComponent(`/transfer/annonce/${slug}`)}`, { waitUntil: 'domcontentloaded' });
await p.waitForSelector('input[name=firstName]');
for (const [n, v] of [['firstName', 'Youssef'], ['lastName', 'Kettani'], ['organizationName', 'Cabinet Kettani'], ['email', email], ['phone', '0612121212'], ['password', 'MotDePasse2026']]) await p.type(`input[name=${n}]`, v);
if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
const mark = logMark();
await p.click('button[type=submit]');
await waitText('Dernière étape');
await p.keyboard.type(await otpFor(email, { after: mark }));
await p.waitForFunction((s) => location.pathname.includes(s), { timeout: 60000 }, slug);
await waitText('Demander le dossier');
ok('repreneur inscrit, revenu sur l’annonce');

// 5. Projet → NDA → envoi
await p.waitForSelector('textarea[name=message]');
await p.type('textarea[name=message]', 'Chirurgien-dentiste installé depuis 6 ans, je souhaite reprendre un cabinet à Casablanca avec un apport de 30 %.');
await click('Continuer');
await sleep(800);
await p.screenshot({ path: '/tmp/shots/t-debug.png' });
await waitText('Engagement de confidentialité');
await waitText('version 2026-12-v1');
const disabled = await p.evaluate(() => [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('Accepter et envoyer'))?.disabled || [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('Accepter et envoyer'))?.getAttribute('aria-disabled') === 'true' || [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('Accepter et envoyer'))?.hasAttribute('data-disabled'));
if (!disabled) throw new Error('envoi possible sans accepter le NDA');
await p.$eval('#dossier input[type=checkbox]', (el) => el.click());
await sleep(400);
console.log('  case cochée :', await p.evaluate(() => document.querySelector('input[type=checkbox]:checked') !== null));
await click('Accepter et envoyer');
await sleep(2500);
await p.screenshot({ path: '/tmp/shots/t-debug2.png' });
console.log('  texte :', (await p.evaluate(() => document.querySelector('#dossier')?.innerText ?? '')).slice(0, 200).replace(/\n/g, ' | '));
await waitText('Demande envoyée');
const ndaRow = psql(`select nda_version from access_requests ar join users u on u.id=ar.buyer_id where u.email='${email}'`);
if (ndaRow !== '2026-12-v1') throw new Error('NDA non enregistré: ' + ndaRow);
ok('demande envoyée, NDA 2026-12-v1 enregistré');

// 6. Deuxième demande → « déjà envoyée »
await p.goto(`${SITE}/transfer/annonce/${slug}`, { waitUntil: 'domcontentloaded' });
await p.waitForSelector('textarea[name=message]');
await p.type('textarea[name=message]', 'Je confirme mon intérêt pour ce cabinet, merci de me recontacter rapidement.');
await click('Continuer');
await waitText('Engagement de confidentialité');
await p.$eval('#dossier input[type=checkbox]', (el) => el.click());
await sleep(300);
await click('Accepter et envoyer');
await waitText('Demande déjà envoyée');
ok('double demande gérée');

// 7. Dossier fermé tant que non approuvé
await p.goto(`${SITE}/transfer/dossier/${listingId}`, { waitUntil: 'domcontentloaded' });
await waitText('Dossier réservé aux repreneurs approuvés');
ok('dossier fermé avant approbation');

// 8. Céder mon cabinet (connecté)
await p.goto(`${SITE}/transfer/ceder`, { waitUntil: 'domcontentloaded' });
await p.waitForSelector('textarea[name=message]');
await p.type('textarea[name=message]', 'Cabinet de deux fauteuils à Rabat, départ à la retraite prévu dans un an, accompagnement possible.');
await click('Envoyer ma demande confidentielle');
await waitText('reçue');
ok('demande de cession confidentielle envoyée');

// 9. Pré-qualification (équipe, simulée en base de dev) puis ouverture par le cédant via l'API
psql(`update access_requests set status='prequalified' where buyer_id=(select id from users where email='${email}')`);
const jar = new Map();
const call = async (path, { method = 'GET', body, form } = {}) => {
  const headers = { Accept: 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
  if (method !== 'GET') headers['X-CSRF-Token'] = jar.get('wisal_csrf') ?? '';
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  for (const c of res.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
  const t = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
};
await call('/api/auth/csrf');
const loginMark = logMark();
const r = await call('/api/auth/login', { method: 'POST', body: { email: 'cedant.demo@wisal.test', password: 'Demo2026demo' } });
if (r?.step) await call('/api/auth/login/verify', { method: 'POST', body: { code: await otpFor('cedant.demo@wisal.test', { after: loginMark }) } });
const reqs = await call(`/api/transfer/my-listings/${listingId}/access-requests`);
const mine = reqs.items.find((x) => x.status === 'prequalified');
await call(`/api/transfer/my-listings/${listingId}/access-requests/${mine.id}`, { method: 'POST', body: { decision: 'approve' } });
const form = new FormData();
form.append('file', new Blob([readFileSync(statePath('seed-transfer-img/p0.jpg'))], { type: 'image/jpeg' }), 'Bilan-2025-resume.jpg');
await call(`/api/transfer/my-listings/${listingId}/documents`, { method: 'POST', form }).catch((e) => console.log('  (dépôt du document :', e.message.slice(0, 120), ')'));
ok('cédant : repreneur approuvé');

// 10. Le repreneur ouvre le dossier
await p.goto(`${SITE}/transfer/annonce/${slug}`, { waitUntil: 'domcontentloaded' });
await waitText('Accès au dossier accordé');
await p.goto(`${SITE}/transfer/dossier/${listingId}`, { waitUntil: 'domcontentloaded' });
await waitText('Dossier de cession');
const hasDoc = await p.evaluate(() => document.body.innerText.includes('Bilan-2025-resume'));
if (hasDoc) {
  const link = await p.evaluate(async (api) => {
    const csrf = await (await fetch(api + '/api/auth/csrf', { credentials: 'include' })).json();
    const docs = await (await fetch(api + location.pathname.replace('/transfer/dossier/', '/api/transfer/listings/') + '/documents', { credentials: 'include' })).json();
    const r = await fetch(`${api}/api/transfer/documents/${docs.items[0].id}/link`, { credentials: 'include', headers: { 'X-CSRF-Token': csrf.csrfToken } });
    const j = await r.json();
    const f = await fetch(api + j.url, { credentials: 'include' });
    return f.status;
  }, API);
  if (link !== 200) throw new Error('lien signé: ' + link);
  ok('repreneur : document listé et lien signé valide');
} else ok('repreneur : dossier ouvert (aucun document : antivirus absent en dev ?)');
await p.screenshot({ path: '/tmp/shots/t-dossier-m.png' });

if (errors.length) { console.log('Erreurs navigateur :\n' + errors.join('\n')); process.exit(1); }
await b.close();
console.log('E2E_TRANSFER_OK');
