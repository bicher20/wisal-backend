// Parcours e2e de la mesure d'audience (agent STATISTIQUES) contre un faux Umami (fake-umami.mjs) :
// 1. un visiteur (mobile) génère les événements attendus — page vue, recherche, recherche sans résultat, fiche vue,
//    clic « appeler », demande sans compte (événement client « contact » + conversion serveur « demande_envoyee »),
//    Core Web Vitals — et AUCUNE donnée personnelle n'atteint l'outil de mesure ;
// 2. rien n'est envoyé avec Do Not Track, après « ne pas mesurer mes visites », ni pour une fiche d'exemple ;
// 3. l'écran Statistiques de l'admin s'affiche (8 onglets) pour un commercial, sans violation axe-core grave ; captures.
// Prérequis : API (UMAMI_URL=faux Umami, UMAMI_API_KEY=umami_e2e, GOOGLE_SEARCH_CONSOLE_* vers le faux Google), worker,
// site (build de production), admin ; variables SITE, API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR, FAKE_UMAMI (adresse).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { authenticator } from 'otplib';
import puppeteer from 'puppeteer-core';
import { ADMIN, API, BACKEND_DIR, CHROME, E2E_DIR, SHOTS, SITE, gotoReady, logMark, otpFor, psql, sleep } from './e2e-env.mjs';

const FAKE = process.env.FAKE_UMAMI ?? 'http://127.0.0.1:9193';
const stamp = Date.now();
const ok = (m) => console.log('✔', m);
const fail = (m) => {
  throw new Error(`✘ ${m}`);
};
const envois = async () => (await fetch(`${FAKE}/__envois`)).json();
const byUa = (list, marker) => list.filter((h) => String(h.payload?.userAgent ?? '').includes(marker));
async function waitFor(pred, ms = 20000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await pred();
    if (v) return v;
    await sleep(300);
  }
  fail(`délai dépassé : ${what}`);
}

// Données de test : un laboratoire (non exemple) avec téléphone, une offre d'emploi non exemple, une fiche d'exemple
psql("update lab_profiles set phone='+212522000111' where slug='fictif-labo-atlas'");
const jobSlug = psql("select slug from listings where rubric='career' and status='published' and not is_example order by created_at limit 1");
const exampleSlug = psql("select slug from listings where rubric='immo' and status='published' and is_example order by created_at limit 1");
if (!jobSlug || !exampleSlug) fail('données de démonstration absentes (seed:demo et seed:fictif-dev)');
await fetch(`${FAKE}/__envois`, { method: 'DELETE' });

const PII = { name: `Karima Test${stamp}`, email: `karima.${stamp}@exemple-e2e.ma`, phone: '0661234567' };
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 600000 });
const errors = [];
async function visitor(marker, { mobile = true, dnt = false } = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(120000);
  page.setDefaultNavigationTimeout(240000);
  page.on('pageerror', (e) => errors.push(`${marker}: ${e.message.slice(0, 200)}`));
  await page.setViewport(mobile ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1440, height: 950 });
  await page.setUserAgent(`Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 ${marker}`);
  if (dnt) {
    await page.setExtraHTTPHeaders({ DNT: '1' });
    await page.evaluateOnNewDocument(() => Object.defineProperty(Navigator.prototype, 'doNotTrack', { get: () => '1' }));
  }
  return { ctx, page };
}

// ---------------------------------------------------------------- 1. Visiteur mesuré
{
  const { ctx, page } = await visitor('E2E-VISITEUR');
  await gotoReady(page, `${SITE}/?utm_source=e2e&utm_campaign=stats&email=${encodeURIComponent(PII.email)}`);
  await gotoReady(page, `${SITE}/career?q=assistant`);
  await gotoReady(page, `${SITE}/career?q=zzzintrouvable${stamp % 1000}`);
  await gotoReady(page, `${SITE}/career/${jobSlug}`);
  await gotoReady(page, `${SITE}/lab/fictif-labo-atlas`);
  // Clic « appeler » (lien tel:) : la navigation tel: est neutralisée, l'événement part avant
  await page.evaluate(() => {
    const a = document.querySelector('a[href^="tel:"]');
    if (!a) throw new Error('lien tel: absent');
    a.addEventListener('click', (e) => e.preventDefault(), { once: true });
    a.click();
  });
  // Demande sans compte (cession) : formulaire réel
  await gotoReady(page, `${SITE}/transfer/ceder`);
  await page.waitForSelector('textarea[name="message"]');
  await page.type('textarea[name="message"]', `Je souhaite céder mon cabinet à Casablanca, contactez-moi au ${PII.phone}.`);
  for (const [n, v] of [['name', PII.name], ['email', PII.email], ['phone', PII.phone]]) {
    const sel = `input[name="${n}"]`;
    if (await page.$(sel)) await page.type(sel, v);
  }
  await page.evaluate(() => [...document.querySelectorAll('button[type="submit"]')].find((b) => b.textContent.includes('Envoyer'))?.click());
  await page.waitForFunction(() => document.body.innerText.includes('reçue'), { timeout: 60000 }).catch(async (e) => {
    await page.screenshot({ path: `${SHOTS}/stats-ceder-echec.png` });
    throw e;
  });
  await gotoReady(page, `${SITE}/`); // départ de la page : Core Web Vitals envoyés (pagehide / visibilitychange)
  await ctx.close();
  const mine = await waitFor(async () => {
    const all = byUa(await envois(), 'E2E-VISITEUR');
    return all.some((h) => h.payload.name === 'demande_envoyee') && all.some((h) => h.payload.name === 'contact' && h.payload.data?.canal === 'formulaire') ? all : null;
  }, 30000, 'événements du visiteur');
  const names = mine.map((h) => h.payload.name ?? (h.type === 'performance' ? 'vitals' : 'page'));
  console.log('  envois reçus :', JSON.stringify(names));
  const need = (cond, label) => (cond ? ok(label) : fail(label));
  const pages = mine.filter((h) => h.type === 'event' && !h.payload.name);
  need(pages.length >= 6, `pages vues (${pages.length})`);
  need(pages.some((h) => h.payload.url === '/?utm_source=e2e&utm_campaign=stats'), 'page d’accueil : paramètres de campagne gardés, e-mail de l’adresse retiré');
  need(mine.some((h) => h.payload.name === 'recherche' && h.payload.data?.terme === 'assistant' && h.payload.data?.rubrique === 'career'), 'recherche (terme, rubrique)');
  need(mine.some((h) => h.payload.name === 'recherche_sans_resultat' && h.payload.data?.rubrique === 'career'), 'recherche sans résultat');
  need(mine.some((h) => h.payload.name === 'fiche_vue' && h.payload.data?.rubrique === 'career' && h.payload.data?.fiche === `/career/${jobSlug}`), 'fiche vue (emploi)');
  need(mine.some((h) => h.payload.name === 'fiche_vue' && h.payload.data?.rubrique === 'lab'), 'fiche vue (laboratoire)');
  need(mine.some((h) => h.payload.name === 'contact' && h.payload.data?.canal === 'telephone' && h.payload.data?.rubrique === 'lab'), 'clic « appeler » (contact téléphone)');
  need(mine.some((h) => h.payload.name === 'contact' && h.payload.data?.canal === 'formulaire' && h.payload.data?.rubrique === 'transfer'), 'formulaire envoyé (contact)');
  need(mine.some((h) => h.payload.name === 'demande_envoyee' && h.payload.data?.rubrique === 'transfer' && h.payload.data?.invite === true && h.payload.url === '/transfer/ceder'), 'conversion serveur demande_envoyee (page d’origine, invité)');
  need(mine.every((h) => h.payload.website && h.payload.hostname === new URL(SITE).hostname), 'site Umami et domaine renseignés');
  const vitals = mine.filter((h) => h.type === 'performance');
  need(vitals.length >= 1 && vitals.every((h) => typeof h.payload.lcp === 'number' || typeof h.payload.ttfb === 'number'), `Core Web Vitals (${vitals.length} envoi(s))`);
  const text = JSON.stringify(mine);
  for (const v of Object.values(PII)) if (text.includes(v)) fail(`donnée personnelle transmise : ${v}`);
  if (/[\w.-]+@[\w-]+\.\w+/.test(text)) fail('adresse e-mail transmise');
  if (text.includes('Je souhaite céder')) fail('texte libre du formulaire transmis');
  ok('aucune donnée personnelle (nom, e-mail, téléphone, message) dans les envois');
}

// ---------------------------------------------------------------- 2. Non mesurés : DNT, refus, fiche d'exemple
{
  const { ctx, page } = await visitor('E2E-DNT', { dnt: true });
  await gotoReady(page, `${SITE}/`);
  await gotoReady(page, `${SITE}/career?q=assistant`);
  await ctx.close();
  const r = await visitor('E2E-REFUS');
  await gotoReady(r.page, `${SITE}/confidentialite?mesure=off`);
  await r.page.waitForFunction(() => document.body.innerText.includes('ne sont plus mesurées'), { timeout: 20000 });
  if (!(await r.page.evaluate(() => !location.search.includes('mesure')))) fail('paramètre ?mesure non retiré de l’adresse');
  await gotoReady(r.page, `${SITE}/career/${jobSlug}`);
  await r.ctx.close();
  const ex = await visitor('E2E-EXEMPLE', { mobile: false });
  await gotoReady(ex.page, `${SITE}/immo/annonce/${exampleSlug}`);
  await gotoReady(ex.page, `${SITE}/career`); // contrôle positif : une page normale est mesurée
  await ex.ctx.close();
  await sleep(2500);
  const all = await envois();
  if (byUa(all, 'E2E-DNT').length) fail(`Do Not Track : ${byUa(all, 'E2E-DNT').length} envoi(s)`);
  ok('Do Not Track respecté (0 envoi)');
  if (byUa(all, 'E2E-REFUS').length) fail(`refus : ${byUa(all, 'E2E-REFUS').length} envoi(s)`);
  ok('« ne pas mesurer mes visites » respecté (0 envoi, confirmation affichée)');
  const exHits = byUa(all, 'E2E-EXEMPLE');
  if (exHits.some((h) => String(h.payload.url).includes('/immo/annonce/'))) fail('fiche d’exemple mesurée');
  if (!exHits.some((h) => h.payload.url === '/career')) fail('contrôle positif : page normale non mesurée');
  ok('fiche d’exemple ignorée (page normale mesurée)');
}

// ---------------------------------------------------------------- 3. Admin : écran Statistiques (commercial)
const staffEmail = `e2e.stats.${stamp}@wisal.test`;
execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'sales'], { cwd: BACKEND_DIR, stdio: 'pipe' });
ok(`commercial créé (${staffEmail})`);
const page = await browser.newPage();
page.setDefaultTimeout(180000);
page.setDefaultNavigationTimeout(240000);
page.on('pageerror', (e) => errors.push(`admin: ${e.message.slice(0, 200)}`));
await page.setViewport({ width: 1440, height: 1000 });
const waitText = (t, ms = 180000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = async (sel, t) => {
  const done = await page.evaluate((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().includes(t) && x.offsetParent !== null);
    if (el) el.click();
    return !!el;
  }, sel, t);
  if (!done) fail(`élément introuvable : ${sel} « ${t} »`);
};
await page.goto(`${ADMIN}/statistiques`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => location.pathname === '/connexion');
let mark = logMark();
await page.waitForSelector('input#email');
await page.type('input#email', staffEmail);
await page.type('input#password', 'StaffAudit2026');
await clickText('button', 'Se connecter');
await waitText('Code reçu par email');
await page.type('input#code', await otpFor(staffEmail, { after: mark }));
await clickText('button', 'Valider');
await page.waitForFunction(() => location.pathname === '/securite');
await waitText('Ou saisissez la clé');
const secret = await page.evaluate(() => document.querySelector('code')?.textContent?.trim());
await page.type('input#code', authenticator.generate(secret));
await clickText('button', 'Activer');
await waitText('J’ai noté mes codes');
await clickText('button', 'J’ai noté mes codes');
await page.waitForFunction(() => location.pathname === '/statistiques');
ok('connexion équipe (commercial) + double authentification');

const axe = readFileSync(new URL('./node_modules/axe-core/axe.min.js', import.meta.url), 'utf8');
let serious = 0;
async function audit(label) {
  await page.evaluate(axe);
  // Contenu de l'écran Statistiques (le menu latéral ProLayout, commun à tout l'admin, est hors du périmètre)
  const v = await page.evaluate(async () => (await window.axe.run(document.querySelector('.ant-pro-page-container') ?? document, { resultTypes: ['violations'] })).violations.filter((x) => ['serious', 'critical'].includes(x.impact)).map((x) => `${x.id}: ${x.help} — ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`));
  serious += v.length;
  console.log(`${v.length ? '✘' : '✓'} axe ${label}${v.length ? `\n   ${v.join('\n   ')}` : ''}`);
}
const TABS = [
  ['ensemble', 'Vue d’ensemble', 'Canaux d’acquisition'],
  ['entonnoirs', 'Entonnoirs', 'Fiches vues'],
  ['contenus', 'Contenus', 'Fiches les plus consultées'],
  ['evenements', 'Événements', 'Demande envoyée (lead)'],
  ['recherche', 'Recherche interne', 'Recherches sans résultat'],
  ['performances', 'Performances', 'LCP — affichage du contenu principal'],
  ['referencement', 'Référencement', 'Requêtes Google'],
  ['reglages', 'Réglages', 'Plan de marquage'],
];
for (const [key, label, expected] of TABS) {
  await page.goto(`${ADMIN}/statistiques?onglet=${key}&periode=30j`, { waitUntil: 'domcontentloaded' });
  await waitText(expected);
  await sleep(800);
  await page.screenshot({ path: `${SHOTS}/statistiques-${key}.png`, fullPage: true });
  ok(`onglet « ${label} » affiché`);
  if (['ensemble', 'referencement', 'reglages'].includes(key)) await audit(label);
}
// Mobile : vue d'ensemble lisible
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await page.goto(`${ADMIN}/statistiques?onglet=ensemble&periode=7j`, { waitUntil: 'domcontentloaded' });
await waitText('Canaux d’acquisition');
await sleep(800);
// Débordement : la page ET le contenu de l'écran (ProLayout masque le débordement du corps de page) ; les zones à
// défilement horizontal voulu (tableaux, périodes) ou rognées (texte tronqué « … ») ne comptent que par leur propre boîte
// Largeur de référence : celle du téléphone (390 px), pas window.innerWidth (élargie par le navigateur si le contenu déborde)
const overflow = await page.evaluate((W) => {
  const defile = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o !== 'visible') return true; } return false; };
  const els = [...document.querySelectorAll('.ant-pro-page-container *')].filter((e) => !defile(e));
  let pire = { px: Math.max(document.documentElement.scrollWidth - W, 0), qui: 'page' };
  for (const e of els) { const d = Math.round(e.getBoundingClientRect().right - W); if (d > pire.px) pire = { px: d, qui: `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 80)}` }; }
  return pire;
}, 390);
await page.screenshot({ path: `${SHOTS}/statistiques-mobile.png`, fullPage: true });
if (overflow.px > 2) fail(`débordement horizontal sur mobile (${overflow.px} px : ${overflow.qui})`);
ok('vue d’ensemble sur mobile sans débordement horizontal');
await audit('Vue d’ensemble (mobile)');
await browser.close();
if (serious) fail(`${serious} violation(s) axe graves`);
if (errors.length) console.log('Erreurs JavaScript :', errors);
void API;
console.log('E2E_STATS_OK');
