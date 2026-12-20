// Parcours Wisal Design + Build : un architecte crée son profil (réalisations) → l'équipe le valide (API admin)
// → un dentiste le trouve dans l'annuaire et envoie un brief en le choisissant → l'équipe transmet (API admin)
// → l'architecte voit la demande (coordonnées partagées avec accord) et répond par un devis PDF → le dentiste voit le devis.
// Variables : FRONT_URL, API_URL, WORKER_LOG (journal du worker de la copie), API_DIR (clone de l'API).
import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { totp } from './totp.mjs';
import { SITE, API, BACKEND_DIR, CHROME, otpFor, logMark, gotoReady, reloadReady } from './e2e-env.mjs';

const BASE = SITE;
const API_DIR = BACKEND_DIR;
const SHOTS = '/tmp/shots/design-build';
const PHOTO = process.env.PHOTO ?? '/tmp/db-realisation.jpg';
const PDF = process.env.PDF ?? '/tmp/db-devis.pdf';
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
  const email = `db.staff.${Date.now()}@wisal.test`;
  const password = `Staff${Date.now()}x9`;
  execSync(`printf '%s\\n' '${password}' | npx tsx scripts/create-super-admin.ts --email ${email} --first Equipe --last Projets --phone 0611111111`, { cwd: API_DIR, stdio: 'pipe', env: process.env });
  csrf = (await staff('/api/auth/csrf')).csrfToken;
  const mark = logMark();
  const r = await staff('/api/auth/login', { method: 'POST', body: { email, password } });
  if (r?.step === 'email_otp') await staff('/api/auth/login/verify', { method: 'POST', body: { code: await lastCode(email, mark) } });
  const s = await staff('/api/auth/mfa/setup', { method: 'POST' });
  await staff('/api/auth/mfa/enable', { method: 'POST', body: { code: totp(s.secret) } });
}
async function retry(fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i > 15) throw e;
      await sleep(1000); // laisse l'outbox écrire les droits staff
    }
  }
}

// ---------- navigateur ----------
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true });
const errors = [];
async function newPage(mobile) {
  const ctx = await b.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport(mobile ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1440, height: 900 });
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
  p.on('console', (m) => m.type() === 'error' && !/401|403|404|TUNNEL|accounts\.google|gsi/.test(m.text()) && errors.push(m.text().slice(0, 300)));
  return p;
}
const waitText = (p, t, ms = 30000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = (p, t, sel = 'button,a') =>
  p.evaluate((t, sel) => {
    const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().startsWith(t) && (x.offsetParent || x.getClientRects().length));
    el?.click();
    return !!el;
  }, t, sel);
async function check(p, label) {
  const done = await p.evaluate((label) => {
    const el = [...document.querySelectorAll('input[type=checkbox]')].find((i) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((i.closest('label')?.textContent ?? '').trim()));
    el?.click();
    return !!el && el.checked;
  }, label);
  if (!done) throw new Error(`case « ${label} » introuvable`);
}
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
async function register(p, { first, last, org, email }) {
  await gotoReady(p, `${BASE}/inscription`);
  for (const [n, v] of [['firstName', first], ['lastName', last], ['organizationName', org], ['email', email], ['phone', '0677889900'], ['password', 'MotDePasse2026']]) await p.type(`input[name=${n}]`, v);
  if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
  const mark = logMark();
  await p.click('button[type=submit]');
  await waitText(p, 'Dernière étape');
  await p.keyboard.type(await lastCode(email, mark));
  await p.waitForFunction(() => location.pathname.startsWith('/espace'), { timeout: 20000 });
}

const stamp = Date.now();
const firm = `Atelier Cabinet ${stamp}`;
let pro, dentist;
try {
  // 1. L'architecte crée son profil, ajoute une réalisation et l'envoie en vérification
  pro = await newPage(false);
  await register(pro, { first: 'Yasmine', last: 'Alaoui', org: 'Studio Alaoui', email: `archi.${stamp}@wisal.test` });
  await gotoReady(pro, `${BASE}/espace/pro`);
  await waitText(pro, 'Nom de votre cabinet ou entreprise');
  await pro.type('input[name=organizationName]', firm);
  await pro.type('input[name=headline]', 'Architecte d’intérieur spécialisée dans les cabinets dentaires');
  await pro.type('textarea[name=description]', 'Conception complète de cabinets : circulation, stérilisation, radiologie et suivi de chantier.');
  for (const l of ['Plan d’aménagement et circulation', 'Conception de la salle de stérilisation', 'Casablanca', 'Rabat']) await check(pro, l);
  await pro.type('input[name=priceMinMad]', '1500');
  await pro.type('input[name=priceMaxMad]', '4000');
  await pick(pro, 'Unité du tarif', 'MAD / m²');
  await pro.type('input[name=dentalProjectsCount]', '35');
  await clickText(pro, 'Créer mon profil');
  await waitText(pro, 'Réalisations (0/20)');
  ok('profil professionnel créé (brouillon)');
  const input = await pro.$('input[type=file][aria-label="Ajouter des photos de réalisations"]');
  await input.uploadFile(PHOTO);
  await waitText(pro, 'Réalisations (1/20)');
  await clickText(pro, 'Envoyer en vérification');
  await waitText(pro, 'L’équipe Wisal vérifie votre profil');
  await pro.screenshot({ path: `${SHOTS}/espace-pro-1440.png`, fullPage: true });
  ok('réalisation ajoutée, profil envoyé en vérification');
  const profile = await pro.evaluate(async (api) => (await (await fetch(`${api}/api/pros/me/profiles`, { credentials: 'include' })).json()).items[0], API);

  // 2. L'équipe Wisal valide le profil
  await staffLogin();
  await retry(() => staff(`/api/admin/designbuild/profiles/${profile.id}/moderate`, { method: 'POST', body: { decision: 'approve' } }));
  ok('profil validé par l’équipe (API admin)');

  // 3. Le dentiste trouve l'architecte et envoie un brief en le choisissant
  dentist = await newPage(true);
  await register(dentist, { first: 'Imane', last: 'Tazi', org: 'Cabinet Tazi', email: `dentiste.db.${stamp}@wisal.test` });
  ok('dentiste inscrit');
  await gotoReady(dentist, `${BASE}/design?city=Casablanca`);
  for (let i = 0; i < 10 && !(await dentist.evaluate((s) => document.body.innerText.includes(s), firm)); i++) {
    await sleep(3000);
    await reloadReady(dentist);
  }
  await waitText(dentist, firm);
  await waitText(dentist, '1 500 – 4 000 MAD');
  await dentist.screenshot({ path: `${SHOTS}/annuaire-390.png`, fullPage: true });
  ok('annuaire Design filtré par ville : profil visible avec sa fourchette');
  await clickText(dentist, firm, 'a');
  await dentist.waitForFunction(() => location.pathname.startsWith('/design/pro/'), { timeout: 20000 });
  await waitText(dentist, 'Présentation');
  await dentist.screenshot({ path: `${SHOTS}/fiche-pro-390.png`, fullPage: true });
  await clickText(dentist, 'Décrire mon projet', 'a');
  await dentist.waitForFunction(() => location.pathname === '/design/projet', { timeout: 20000 });
  await waitText(dentist, `Vous avez choisi ${firm}`);
  await pick(dentist, 'Ville', 'Casablanca');
  await dentist.type('input[name=surfaceM2]', '140');
  await dentist.type('input[name=chairs]', '3');
  await dentist.type('input[name=budgetMad]', '450000');
  await pick(dentist, 'Démarrage souhaité', 'Dans les 3 mois');
  await pick(dentist, 'Votre local', 'Local trouvé ailleurs');
  await check(dentist, 'Conception de la salle de radiologie');
  await dentist.type('textarea[name=message]', 'Cabinet de 3 fauteuils avec une salle panoramique, style clair et chaleureux.');
  if (!(await dentist.evaluate(() => { const i = [...document.querySelectorAll('input[type=checkbox]')].find((x) => x.closest('label')?.textContent?.includes('J’accepte que Wisal transmette')); i?.click(); return i?.checked; }))) throw new Error('accord de partage non coché');
  await dentist.screenshot({ path: `${SHOTS}/brief-390.png`, fullPage: true });
  await clickText(dentist, 'Envoyer mon projet');
  await waitText(dentist, 'envoyée');
  ok('brief envoyé avec le professionnel souhaité et l’accord de partage');
  await clickText(dentist, 'Suivre mon projet', 'a');
  await dentist.waitForFunction(() => /^\/espace\/projets\/.+/.test(location.pathname), { timeout: 20000 });
  const projectId = dentist.url().split('/').pop();
  await waitText(dentist, 'Reçue par Wisal');

  // 4. L'équipe transmet la demande à l'architecte
  const adm = await staff(`/api/admin/designbuild/projects/${projectId}`);
  if (!JSON.stringify(adm).includes(profile.id)) throw new Error('le professionnel souhaité n’apparaît pas côté équipe');
  await staff(`/api/admin/designbuild/projects/${projectId}/forward`, { method: 'POST', body: { profileIds: [profile.id], noteToPro: 'Dentiste pressée, merci de répondre sous 48 h.' } });
  ok('demande transmise par l’équipe (API admin)');

  // 5. L'architecte voit la demande (coordonnées partagées) et répond par un devis PDF
  await gotoReady(pro, `${BASE}/espace/pro/demandes`);
  await waitText(pro, 'Nouvelle');
  await clickText(pro, 'Aménagement · Casablanca', 'a');
  await pro.waitForFunction(() => /^\/espace\/pro\/demandes\/.+/.test(location.pathname), { timeout: 20000 });
  await waitText(pro, 'Imane Tazi');
  await waitText(pro, 'merci de répondre sous 48 h');
  ok('demande reçue côté pro, avec coordonnées (accord donné) et note de l’équipe');
  await pro.type('input[name=amountMad]', '280000');
  await pro.type('input[name=delayWeeks]', '10');
  await pro.type('textarea[name=message]', 'Conception complète, plans d’exécution et suivi de chantier inclus.');
  const f = await pro.$('#quote-file');
  await f.uploadFile(PDF);
  await clickText(pro, 'Envoyer le devis');
  await waitText(pro, 'Votre devis');
  await pro.screenshot({ path: `${SHOTS}/demande-pro-1440.png`, fullPage: true });
  ok('devis PDF envoyé');

  // 6. Le dentiste voit le devis
  await reloadReady(dentist);
  await waitText(dentist, '280 000 MAD');
  await waitText(dentist, firm);
  await waitText(dentist, 'Ouvrir le devis PDF');
  await waitText(dentist, 'Devis reçu');
  await dentist.screenshot({ path: `${SHOTS}/projet-dentiste-390.png`, fullPage: true });
  ok('le dentiste voit le devis (montant, professionnel, PDF) dans son espace');

  // 7. Écran large : annuaire Build et formulaire de devis travaux
  const wide = await newPage(false);
  await gotoReady(wide, `${BASE}/build`);
  await waitText(wide, 'Comment ça marche');
  await wide.screenshot({ path: `${SHOTS}/build-1440.png`, fullPage: true });
  await gotoReady(wide, `${BASE}/build/devis`);
  await waitText(wide, 'Corps de métier');
  await wide.screenshot({ path: `${SHOTS}/devis-invite-1440.png`, fullPage: true });
  ok('pages Build (annuaire et demande de devis sans compte)');

  if (errors.length) throw new Error(`erreurs navigateur :\n${errors.join('\n')}`);
  console.log('E2E DESIGN+BUILD OK');
} catch (e) {
  console.error('✘', e.message);
  for (const [n, p] of [['pro', pro], ['dentiste', dentist]]) if (p) await p.screenshot({ path: `${SHOTS}/echec-${n}.png`, fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await b.close();
}
