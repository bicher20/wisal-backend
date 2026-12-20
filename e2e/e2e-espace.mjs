import puppeteer from 'puppeteer-core';
import { SITE, API, CHROME, otpFor, logMark, gotoReady } from './e2e-env.mjs';
const email = `espace.${Date.now()}@wisal.test`;
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true });
const p = await b.newPage();
await p.setViewport({ width: 1366, height: 900 });
p.on('console', (m) => m.type() === 'error' && !/401|TUNNEL|403/.test(m.text()) && console.log('[console]', m.text().slice(0, 2500)));
p.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)));
const ok = (s) => console.log('✔', s);
const waitText = (t, ms = 15000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
// Le build de production précharge les liens du menu ; Chrome diffère puis abandonne ces requêtes, et « networkidle2 »
// peut ne jamais arriver. On attend le chargement puis l'hydratation React (sinon un clic arrive avant les gestionnaires).
const go = async (url) => {
  await p.goto(url, { waitUntil: 'load' });
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => Object.keys(b).some((k) => k.startsWith('__reactProps'))), { timeout: 30000 });
};
const clickText = (t) => p.evaluate((t) => [...document.querySelectorAll('button,a')].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent)?.click(), t);
// garde : non connecté → connexion
await go(`${SITE}/espace/demandes`);
await p.waitForFunction(() => location.pathname === '/connexion', { timeout: 10000 });
if (!p.url().includes('suite=%2Fespace%2Fdemandes')) throw new Error('suite manquante ' + p.url());
ok('espace protégé, redirection vers la connexion avec retour');
await go(`${SITE}/inscription`);
for (const [n, v] of [['firstName', 'Omar'], ['lastName', 'Bennani'], ['organizationName', 'Cabinet Bennani'], ['email', email], ['phone', '0661234567'], ['password', 'MotDePasse2026']]) await p.type(`input[name=${n}]`, v);
if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
const mark = logMark();
await p.click('button[type=submit]');
await waitText('Dernière étape');
const code = await otpFor(email, { after: mark });
await p.keyboard.type(code);
await p.waitForFunction(() => location.pathname === '/espace', { timeout: 15000 });
await waitText('Bonjour Omar');
ok('inscrit et arrivé sur l’aperçu');
await p.screenshot({ path: '/tmp/shots/espace.png' });
await go(`${SITE}/espace/messages`);
// l'espace s'affiche après la lecture de la session : on attend le bouton avant de cliquer (clic perdu sinon)
await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => x.textContent?.trim().startsWith('Nouveau message') && x.offsetParent), { timeout: 30000 });
await clickText('Nouveau message');
await p.waitForSelector('input[name=subject]');
await p.type('input[name=subject]', 'Question sur un local à Rabat');
await p.type('textarea[name=body]', 'Bonjour, le local d’Agdal est-il toujours disponible ?');
await clickText('Envoyer');
await p.waitForFunction(() => /\/espace\/messages\/[0-9a-f-]{36}/.test(location.pathname), { timeout: 15000 });
await waitText('toujours disponible');
await p.type('textarea[aria-label="Votre message"]', 'Merci d’avance.');
await p.keyboard.press('Enter');
await waitText('Merci d’avance.');
ok('conversation créée et message envoyé');
await p.screenshot({ path: '/tmp/shots/espace-chat.png' });
await go(`${SITE}/espace/profil`);
await waitText('Cet appareil');
const fn = await p.$('input[name=firstName]'); await fn.click({ clickCount: 3 }); await fn.type('Omar-Amine');
await clickText('Enregistrer');
await waitText('Profil enregistré');
ok('profil modifié, appareil courant listé');
await go(`${SITE}/espace/credits`);
await waitText('Solde actuel');
// Demande à l'équipe : « Envoyer la demande », ou « Demander à l’équipe (virement) » quand des packs sont vendus par carte
await clickText('Pro');
if (!(await p.evaluate(() => { const el = [...document.querySelectorAll('button')].find((x) => /^(Envoyer la demande|Demander à l’équipe)/.test(x.textContent?.trim() ?? '') && x.offsetParent); el?.click(); return !!el; }))) throw new Error('bouton de demande à l’équipe absent');
await waitText('l’équipe Wisal vous recontacte');
ok('demande de crédits envoyée');
await go(`${SITE}/espace/demandes`);
// Intitulé fourni par l'API (LEAD_TYPE_LABELS : « Achat de crédits ») depuis le lot backlog
await waitText('Achat de crédits');
ok('la demande apparaît dans « Mes demandes »');
await p.screenshot({ path: '/tmp/shots/espace-demandes.png' });
// Déconnexion (#63 : étape instable) : page hydratée et bouton visible AVANT le clic (sinon le clic tombe avant les
// gestionnaires React), clic sur le bouton de la page de profil (le menu du compte peut aussi en contenir un, masqué),
// puis preuve côté serveur : la session est fermée (/api/auth/me → 401), indépendamment du rendu de l'en-tête.
await gotoReady(p, `${SITE}/espace/profil`);
await waitText('Cet appareil');
const logout = await p.waitForFunction(
  () => [...document.querySelectorAll('main button, main a')].find((x) => x.textContent?.trim() === 'Se déconnecter' && x.offsetParent && Object.keys(x).some((k) => k.startsWith('__reactProps'))),
  { timeout: 30000 },
);
await Promise.all([p.waitForFunction(() => location.pathname === '/', { timeout: 30000 }), logout.asElement().click()]);
const me = await p.evaluate(async (api) => (await fetch(`${api}/api/auth/me`, { credentials: 'include' })).status, API);
if (me !== 401) throw new Error(`session encore ouverte après déconnexion (/api/auth/me → ${me})`);
const cookies = (await p.cookies(API)).map((c) => c.name);
if (cookies.includes('wisal_at')) throw new Error('cookie de session encore présent après déconnexion');
ok('déconnexion (session fermée côté API)');
await b.close();
console.log('E2E_ESPACE_OK');
