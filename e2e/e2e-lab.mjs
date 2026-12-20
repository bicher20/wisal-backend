// Parcours Wisal Lab : un laboratoire s'inscrit et publie sa fiche → l'équipe Wisal le vérifie (API admin)
// → un dentiste crée un bon de travail (schéma dentaire + fichier STL) → le labo fait avancer le bon et écrit
// → le dentiste voit l'avancement et le message.
// Variables : FRONT_URL (site), API_URL (API), WORKER_LOG (journal du worker où passent les codes), API_DIR (clone de l'API).
import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { totp } from './totp.mjs';
import { SITE, API, BACKEND_DIR, CHROME, otpFor, logMark, gotoReady, reloadReady } from './e2e-env.mjs';

const BASE = SITE;
const API_DIR = BACKEND_DIR;
const SHOTS = '/tmp/shots/lab';
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (s) => console.log('✔', s);
// Code email : lu dans le journal du worker de l'environnement, émis après `mark` (logMark()).
const lastCode = (email, mark) => otpFor(email, { after: mark });

// ---------- session staff (API) ----------
const jar = new Map();
let csrf;
async function staff(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(';');
    jar.set(kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1));
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return data;
}
async function staffLogin() {
  const email = `lab.staff.${Date.now()}@wisal.test`;
  const password = `Staff${Date.now()}x9`;
  execSync(`printf '%s\\n' '${password}' | npx tsx scripts/create-super-admin.ts --email ${email} --first Equipe --last Lab --phone 0611111111`, { cwd: API_DIR, stdio: 'pipe', env: process.env });
  csrf = (await staff('/api/auth/csrf')).csrfToken;
  const mark = logMark();
  const r = await staff('/api/auth/login', { method: 'POST', body: { email, password } });
  if (r?.step === 'email_otp') await staff('/api/auth/login/verify', { method: 'POST', body: { code: await lastCode(email, mark) } });
  const s = await staff('/api/auth/mfa/setup', { method: 'POST' });
  await staff('/api/auth/mfa/enable', { method: 'POST', body: { code: totp(s.secret) } });
}

// ---------- navigateur ----------
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true });
const errors = [];
async function newPage(mobile) {
  const ctx = await b.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport(mobile ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1440, height: 900 });
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
  p.on('console', (m) => m.type() === 'error' && !/401|403|404|TUNNEL|accounts\.google|tile\./.test(m.text()) && errors.push(m.text().slice(0, 300)));
  return p;
}
const waitText = (p, t, ms = 30000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = (p, t, sel = 'button,a') =>
  p.evaluate((t, sel) => {
    const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().startsWith(t) && (x.offsetParent || x.getClientRects().length));
    el?.click();
    return !!el;
  }, t, sel);
/** Choisit une option dans une liste déroulante HeroUI repérée par son libellé. */
async function pick(p, label, option) {
  const opened = await p.evaluate((label) => {
    const l = [...document.querySelectorAll('label, span')].find((x) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((x.textContent ?? '').trim()));
    const root = l?.closest('[data-slot="select"], .w-full') ?? l?.parentElement;
    const btn = root?.querySelector('button');
    btn?.click();
    return !!btn;
  }, label);
  if (!opened) throw new Error(`liste « ${label} » introuvable`);
  await p.waitForSelector('[role="option"]', { timeout: 10000 });
  const done = await p.evaluate((option) => {
    const o = [...document.querySelectorAll('[role="option"]')].find((x) => x.textContent?.trim() === option);
    o?.click();
    return !!o;
  }, option);
  if (!done) throw new Error(`option « ${option} » absente dans « ${label} »`);
  await p.waitForFunction(() => !document.querySelector('[role="listbox"]'), { timeout: 5000 }).catch(() => {});
}
async function register(p, { type, first, last, org, email }) {
  await gotoReady(p, `${BASE}/inscription${type === 'practitioner' ? '' : `?profil=${type}`}`);
  for (const [n, v] of [['firstName', first], ['lastName', last], ['organizationName', org], ['email', email], ['phone', '0677889900'], ['password', 'MotDePasse2026']]) await p.type(`input[name=${n}]`, v);
  if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
  const mark = logMark();
  await p.click('button[type=submit]');
  await waitText(p, 'Dernière étape');
  await p.keyboard.type(await lastCode(email, mark));
  await p.waitForFunction(() => location.pathname.startsWith('/espace'), { timeout: 20000 });
}

const stl = '/tmp/lab-e2e.stl';
{
  const buf = Buffer.alloc(84 + 50 * 2);
  buf.write('wisal e2e', 0);
  buf.writeUInt32LE(2, 80);
  writeFileSync(stl, buf);
}

const stamp = Date.now();
let lab, dentist;
try {
  // 1. Le laboratoire s'inscrit et publie sa fiche
  lab = await newPage(false);
  await register(lab, { type: 'lab', first: 'Hamid', last: 'Bennani', org: `Labo Atlas ${stamp}`, email: `labo.${stamp}@wisal.test` });
  ok('laboratoire inscrit (compte « lab »)');
  await gotoReady(lab, `${BASE}/espace/lab/fiche`);
  await waitText(lab, 'Présentation');
  await lab.type('textarea[name=description]', 'Laboratoire de prothèse à Casablanca : CFAO, zircone, céramique et gouttières.');
  for (const chip of ['Couronne', 'Bridge', 'Zircone', 'Casablanca', 'Rabat']) {
    if (!(await lab.evaluate((t) => { const el = [...document.querySelectorAll('button[aria-pressed]')].find((x) => x.textContent?.trim() === t); el?.click(); return !!el; }, chip))) throw new Error(`puce ${chip} absente`);
  }
  await lab.type('input[name=turnaroundDays]', '5');
  await lab.type('input[name=phone]', '0522112233');
  const switchOn = (t) => lab.evaluate((t) => [...document.querySelectorAll('input[role=switch]')].find((i) => i.closest('label')?.textContent?.includes(t))?.checked, t);
  for (const t of ['J’accepte les empreintes', 'Publier ma fiche']) {
    if (!(await switchOn(t))) await lab.locator(`::-p-text(${t})`).click();
    await sleep(300);
    if (!(await switchOn(t))) throw new Error(`interrupteur « ${t} » resté désactivé`);
  }
  const saved = lab.waitForResponse((r) => r.url().includes('/profile') && r.request().method() === 'PUT', { timeout: 15000 });
  await clickText(lab, 'Enregistrer la fiche');
  const res = await saved;
  if (res.status() !== 200) throw new Error(`enregistrement de la fiche : ${res.status()} ${await res.text()}`);
  ok('fiche publiée (en attente de vérification)');
  await lab.screenshot({ path: `${SHOTS}/fiche-labo-1440.png`, fullPage: true });
  const orgId = await lab.evaluate(async (api) => (await (await fetch(`${api}/api/lab/my-labs`, { credentials: 'include' })).json()).items[0].id, API);

  // 2. L'équipe Wisal vérifie le laboratoire via l'API d'administration
  await staffLogin();
  for (let i = 0; ; i++) {
    try {
      await staff(`/api/admin/organizations/${orgId}/decision`, { method: 'POST', body: { decision: 'approve' } });
      break;
    } catch (e) {
      if (i > 15) throw e;
      await sleep(1000); // laisse l'outbox écrire les droits staff
    }
  }
  ok('laboratoire vérifié par l’équipe (API admin)');

  // 3. Le dentiste trouve le labo vérifié et crée un bon de travail
  dentist = await newPage(true);
  await register(dentist, { type: 'practitioner', first: 'Imane', last: 'Tazi', org: 'Cabinet Tazi', email: `dentiste.${stamp}@wisal.test` });
  ok('dentiste inscrit');
  await gotoReady(dentist, `${BASE}/lab?q=${encodeURIComponent(`Atlas ${stamp}`)}`);
  for (let i = 0; i < 10 && !(await dentist.evaluate((s) => document.body.innerText.includes(s), `Labo Atlas ${stamp}`)); i++) {
    await sleep(3000);
    await reloadReady(dentist);
  }
  await waitText(dentist, `Labo Atlas ${stamp}`);
  await waitText(dentist, 'Vérifié');
  await dentist.screenshot({ path: `${SHOTS}/annuaire-390.png`, fullPage: true });
  ok('annuaire : laboratoire visible avec le badge « Vérifié »');
  await clickText(dentist, `Labo Atlas ${stamp}`, 'a, a *');
  await dentist.waitForFunction(() => /^\/lab\/.+/.test(location.pathname), { timeout: 20000 });
  await waitText(dentist, '05 22 11 22 33'); // format d'affichage des téléphones (CORRECTIFS-B)
  if (!(await dentist.$('script[type="application/ld+json"]'))) throw new Error('JSON-LD absent de la fiche');
  await dentist.screenshot({ path: `${SHOTS}/fiche-publique-390.png`, fullPage: true });
  ok('fiche publique (téléphone visible après vérification, JSON-LD)');
  await clickText(dentist, 'Créer un bon de travail', 'a');
  await dentist.waitForFunction(() => location.pathname === '/espace/lab/nouveau', { timeout: 20000 });
  await waitText(dentist, 'Référence patient');
  await dentist.type('input[name=patientRef]', 'AB-0142');
  await pick(dentist, 'Type de travail', 'Prothèse fixe · Couronne');
  await dentist.waitForSelector('g[role=checkbox]');
  for (const n of ['11', '21']) await dentist.evaluate((n) => [...document.querySelectorAll('g[role=checkbox]')].find((g) => g.getAttribute('aria-label').startsWith(`${n} —`)).dispatchEvent(new MouseEvent('click', { bubbles: true })), n);
  // clavier : flèche droite depuis la 21 puis Espace sélectionne la 22
  await dentist.evaluate(() => [...document.querySelectorAll('g[role=checkbox]')].find((g) => g.getAttribute('aria-label').startsWith('21 —')).focus());
  await dentist.keyboard.press('ArrowRight');
  await dentist.keyboard.press('Space');
  const checked = await dentist.$$eval('g[role=checkbox][aria-checked=true]', (g) => g.map((x) => x.getAttribute('aria-label').split(' ')[0]));
  if (checked.sort().join() !== '11,21,22') throw new Error(`dents cochées : ${checked}`);
  ok('schéma dentaire FDI : 11, 21 (souris) et 22 (clavier)');
  await pick(dentist, 'Matériau', 'Zircone');
  await pick(dentist, 'Teintier', 'VITA classical');
  await pick(dentist, 'Teinte', 'A2');
  await dentist.type('textarea[name=notes]', 'Limite juxta-gingivale, contacts serrés.');
  const fileInput = await dentist.$('input[type=file][aria-label="Choisir des fichiers"]');
  await fileInput.uploadFile(stl);
  await waitText(dentist, 'lab-e2e.stl');
  await dentist.screenshot({ path: `${SHOTS}/bon-formulaire-390.png`, fullPage: true });
  await clickText(dentist, 'Envoyer le bon de travail');
  await dentist.waitForFunction(() => location.pathname.startsWith('/espace/lab/commandes/'), { timeout: 30000 });
  const orderUrl = dentist.url();
  await waitText(dentist, 'lab-e2e.stl');
  await waitText(dentist, 'AB-0142');
  ok('bon de travail créé avec le fichier STL');

  // 4. Le labo fait avancer le bon et écrit au dentiste
  for (let i = 0; i < 15; i++) {
    await gotoReady(lab, orderUrl);
    if (await lab.evaluate(() => document.body.innerText.includes('Accuser réception'))) break;
    await sleep(1500); // droits OpenFGA écrits par l'outbox
  }
  await waitText(lab, 'Accuser réception');
  await clickText(lab, 'Accuser réception');
  await waitText(lab, 'Passer en fabrication');
  await clickText(lab, 'Passer en fabrication');
  await waitText(lab, 'Envoyer en essayage');
  ok('le labo accuse réception puis passe le bon en fabrication');
  await lab.type('textarea[aria-label="Votre message"]', 'Bien reçu, essayage prévu jeudi.');
  await lab.click('button[aria-label="Envoyer"]');
  await waitText(lab, 'Bien reçu, essayage prévu jeudi.');
  await lab.screenshot({ path: `${SHOTS}/bon-labo-1440.png`, fullPage: true });
  ok('message du labo envoyé');

  // 5. Le dentiste voit l'avancement et le message
  await reloadReady(dentist);
  await waitText(dentist, 'Bien reçu, essayage prévu jeudi.');
  const current = await dentist.$eval('ol[aria-label="Avancement"] [aria-current="step"]', (el) => el.textContent).catch(() => '');
  if (!/fabrication/i.test(current)) throw new Error(`étape courante côté dentiste : « ${current} »`);
  await waitText(dentist, 'Historique');
  if (await dentist.evaluate(() => document.body.innerText.includes('Passer en fabrication'))) throw new Error('le dentiste voit les actions du labo');
  await dentist.screenshot({ path: `${SHOTS}/bon-dentiste-390.png`, fullPage: true });
  ok('le dentiste voit « En fabrication », l’historique et le message');
  await gotoReady(dentist, `${BASE}/espace/lab`);
  await waitText(dentist, 'AB-0142');
  ok('liste « mes bons » du dentiste');

  if (errors.length) throw new Error('Erreurs console/page :\n' + errors.join('\n'));
  console.log('E2E_LAB_OK');
} catch (e) {
  console.log('ÉCHEC', e.message);
  for (const [n, p] of [['labo', lab], ['dentiste', dentist]]) await p?.screenshot({ path: `${SHOTS}/echec-${n}.png`, fullPage: true }).catch(() => {});
  if (errors.length) console.log(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await b.close();
}
