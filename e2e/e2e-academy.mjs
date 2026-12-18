// E2E Academy : l'organisme crée une formation + une session (site) → l'équipe Wisal valide (API, compte staff avec double authentification)
// → un dentiste s'inscrit (site) → l'organisme voit l'inscrit, et le dentiste retrouve sa formation dans son espace.
// Environnement : voir e2e-env.mjs (BACKEND_DIR = clone de l'API branché sur la même base).
import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { totp } from './totp.mjs';
import { API, SITE, CHROME, WORKER_LOG, BACKEND_DIR as BACKEND, FAKE_CMI_PORT, psql } from './e2e-env.mjs';
const stamp = Date.now();
const ok = (s) => console.log('✔', s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function lastCode(email) {
  const log = readFileSync(WORKER_LOG, 'utf8');
  const i = log.lastIndexOf(email);
  return i < 0 ? undefined : log.slice(i).match(/\b(\d{6})\b/)?.[1];
}
async function waitCode(email, after) {
  for (let i = 0; i < 30; i++) {
    const c = lastCode(email);
    if (c && c !== after) return c;
    await sleep(500);
  }
  throw new Error('code introuvable pour ' + email);
}

/** Client API minimal avec cookies + CSRF (pour les comptes et la modération). */
function client() {
  const jar = new Map();
  let csrf;
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function call(path, { method = 'GET', body } = {}) {
    if (!csrf && method !== 'GET') csrf = (await call('/api/auth/csrf')).csrfToken;
    const headers = { Accept: 'application/json', Cookie: cookie() };
    if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    const t = await res.text();
    const data = t ? JSON.parse(t) : null;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${t}`);
    return data;
  }
  return { call };
}

async function registerUser(email, accountType, extra = {}) {
  const c = client();
  await c.call('/api/auth/register', {
    method: 'POST',
    body: { email, password: 'MotDePasse2026', firstName: extra.firstName ?? 'Test', lastName: extra.lastName ?? 'Academy', phone: '0661234567', accountType, acceptTerms: true, ...extra.body },
  });
  await c.call('/api/auth/verify-email', { method: 'POST', body: { email, code: await waitCode(email) } });
  return c;
}

async function staffClient() {
  const email = `staff.academy.${stamp}@wisal.test`;
  const password = `Staff${stamp}x9`;
  execSync(`printf '%s\\n' '${password}' | npm run -s admin:create -- --email ${email} --first Equipe --last Academy --phone 0611111111`, { cwd: BACKEND, stdio: 'pipe' });
  const c = client();
  const r = await c.call('/api/auth/login', { method: 'POST', body: { email, password } });
  if (r?.step === 'email_otp') await c.call('/api/auth/login/verify', { method: 'POST', body: { code: await waitCode(email) } });
  const s = await c.call('/api/auth/mfa/setup', { method: 'POST' });
  await c.call('/api/auth/mfa/enable', { method: 'POST', body: { code: totp(s.secret) } });
  return c;
}

/** Connexion par le site (gère l'étape du code par email sur un nouvel appareil). */
async function siteLogin(page, email) {
  await page.goto(`${SITE}/connexion`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[name=email]', { timeout: 180000 });
  await hydrated(page, 'button[type=submit]');
  await page.type('input[name=email]', email);
  await page.type('input[name=password]', 'MotDePasse2026');
  const before = lastCode(email);
  await page.click('button[type=submit]');
  await page.waitForFunction(() => location.pathname !== '/connexion' || document.body.innerText.includes('Code envoyé'), { timeout: 120000 });
  if (await page.evaluate(() => location.pathname === '/connexion')) {
    const code = await waitCode(email, before);
    await page.keyboard.type(code);
    await page.waitForFunction(() => location.pathname !== '/connexion', { timeout: 120000 });
  }
}

/** Attend que React ait pris la main sur la page (sinon un clic soumet le formulaire « à l'ancienne »). */
const hydrated = (page, sel = 'button') =>
  page.waitForFunction((s) => { const el = document.querySelector(s); return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps')); }, { timeout: 120000 }, sel);

const setField = (page, name, value) =>
  page.evaluate(
    (n, v) => {
      const el = document.querySelector(`[name="${n}"]`);
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    name,
    value,
  );
const clickText = (page, t) => page.evaluate((t) => {
  const b = [...document.querySelectorAll('button,a')].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent);
  b?.click();
  return !!b;
}, t);
const waitText = (page, t, timeout = 30000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, t);
const localInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

// --- Comptes ---
const orgEmail = `orga.${stamp}@wisal.test`;
const dentEmail = `dent.${stamp}@wisal.test`;
await registerUser(orgEmail, 'training_org', { firstName: 'Nadia', lastName: 'Formation', body: { organizationName: `Institut Démo ${stamp}` } });
await registerUser(dentEmail, 'practitioner', { firstName: 'Karim', lastName: 'Dentiste', body: { organizationName: 'Cabinet Karim' } });
ok('comptes organisme et dentiste créés');

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 900000 });
const errors = [];
const watch = (p) => {
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
  p.on('console', (m) => m.type() === 'error' && !/401|403|TUNNEL|tile|Failed to load resource/.test(m.text()) && errors.push(m.text().slice(0, 300)));
};

// --- L'organisme crée la formation et une session ---
const ctxOrg = await b.createBrowserContext();
const org = await ctxOrg.newPage();
watch(org);
org.setDefaultNavigationTimeout(180000);
org.setDefaultTimeout(120000);
await org.setViewport({ width: 1440, height: 1000 });
await siteLogin(org, orgEmail);
await org.goto(`${SITE}/espace/academy/organisateur/nouvelle`, { waitUntil: 'domcontentloaded' });
await org.waitForSelector('input[name=title]', { timeout: 180000 });
await hydrated(org, 'button[type=submit]');
const title = `Implantologie guidée : du plan au geste ${stamp}`;
await org.type('input[name=title]', title);
await org.type('textarea[name=summary]', 'Deux jours pour maîtriser la chirurgie guidée, de la planification à la pose.');
await org.type('textarea[name=description]', 'Programme : planification numérique, conception du guide, protocoles de forage, cas cliniques et travaux pratiques sur modèles.');
await org.evaluate(() => {
  const label = [...document.querySelectorAll('label')].find((l) => /Chirurgien|dentiste/i.test(l.textContent ?? ''));
  label?.click();
});
// Thème : première liste déroulante du formulaire
await org.evaluate(() => document.querySelector('form button[aria-haspopup="listbox"]')?.click());
await org.waitForSelector('[role=option]', { timeout: 15000 });
await org.evaluate(() => [...document.querySelectorAll('[role=option]')].find((o) => o.textContent?.includes('Implantologie'))?.click());
await sleep(500);
await clickText(org, 'Enregistrer et ajouter les sessions');
await org.waitForFunction(() => /\/espace\/academy\/organisateur\/[0-9a-f-]{36}$/.test(location.pathname), { timeout: 120000 });
const courseId = org.url().split('/').pop();
ok('formation créée en brouillon');

await org.waitForSelector('input[name=startsAt]', { timeout: 120000 }).catch(async () => {
  await clickText(org, 'Ajouter une session');
  await org.waitForSelector('input[name=startsAt]', { timeout: 120000 });
});
const start = new Date(Date.now() + 20 * 86400000);
start.setHours(9, 0, 0, 0);
const end = new Date(start.getTime() + 8 * 3600000);
await setField(org, 'startsAt', localInput(start));
await setField(org, 'endsAt', localInput(end));
await setField(org, 'city', 'Casablanca');
await setField(org, 'venue', 'Hôtel démo, Maârif');
await setField(org, 'capacity', '2');
await setField(org, 'price', '3500');
await clickText(org, 'Ajouter la session');
await waitText(org, 'Casablanca');
ok('session ajoutée (Casablanca, 2 places)');
await clickText(org, 'Envoyer en vérification');
await waitText(org, 'vérification');
ok('formation envoyée en vérification');

// Avant validation : invisible du public
const pre = await fetch(`${API}/api/academy/courses?q=${stamp}`).then((r) => r.json());
if (pre.items.length !== 0) throw new Error('formation visible avant validation');

// --- L'équipe Wisal valide ---
const staff = await staffClient();
let approved = false;
for (let i = 0; i < 20 && !approved; i++) {
  try {
    await staff.call(`/api/admin/academy/courses/${courseId}/decision`, { method: 'POST', body: { decision: 'approve' } });
    approved = true;
  } catch (e) {
    if (!/403/.test(String(e))) throw e;
    await sleep(1000); // droits staff en cours d'écriture par l'outbox
  }
}
if (!approved) throw new Error('validation staff impossible');
ok('formation validée par l’équipe Wisal');

// --- Le dentiste s'inscrit (mobile) ---
const ctxDent = await b.createBrowserContext();
const dent = await ctxDent.newPage();
watch(dent);
dent.setDefaultNavigationTimeout(180000);
dent.setDefaultTimeout(120000);
await dent.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await siteLogin(dent, dentEmail);
await dent.goto(`${SITE}/academy?city=Casablanca&q=${stamp}`, { waitUntil: 'domcontentloaded' });
await waitText(dent, title, 180000);
await hydrated(dent, 'main a');
ok('formation visible dans le catalogue filtré par ville');
await dent.evaluate((t) => [...document.querySelectorAll('a')].find((a) => a.textContent?.includes(t))?.click(), title);
await dent.waitForFunction(() => location.pathname.startsWith('/academy/'), { timeout: 120000 });
await waitText(dent, 'S’inscrire', 180000);
await hydrated(dent, 'main button');
await dent.screenshot({ path: '/tmp/shots/academy-fiche-mobile.png' });
// Session payante (3 500 MAD) : avec le paiement par carte configuré (lot backlog-final), place réservée puis banque CMI ;
// sans paiement en ligne, inscription directe (« Inscription confirmée »).
await clickText(dent, 'S’inscrire');
const step = await dent
  .waitForFunction((bank) => (location.host.endsWith(bank) ? 'banque' : document.body.innerText.includes('Inscription confirmée') ? 'gratuite' : null), { timeout: 120000 }, `:${FAKE_CMI_PORT}`)
  .then((h) => h.jsonValue());
if (step === 'banque') {
  await waitText(dent, 'Paiement de test');
  await dent.click('#approve');
  await dent.waitForFunction(() => location.pathname === '/paiement/ok', { timeout: 120000 });
  await waitText(dent, 'Paiement accepté', 120000);
  const reg = psql(`select r.status from academy_registrations r join users u on u.id=r.user_id where u.email='${dentEmail}'`);
  if (reg !== 'confirmed') throw new Error('inscription après paiement : ' + reg);
  ok('inscription du dentiste payée par carte (CMI de test) et confirmée');
} else ok('inscription du dentiste (sans paiement en ligne)');
await dent.goto(`${SITE}/espace/academy`, { waitUntil: 'domcontentloaded' });
await waitText(dent, title, 180000);
ok('formation dans « Mes formations » du dentiste');
await dent.screenshot({ path: '/tmp/shots/academy-espace-mobile.png' });

// --- L'organisme voit l'inscrit ---
await org.goto(`${SITE}/espace/academy/organisateur/${courseId}`, { waitUntil: 'domcontentloaded' });
await waitText(org, 'Casablanca', 180000);
await hydrated(org, 'main button');
await waitText(org, 'Voir les inscrits', 120000);
await clickText(org, 'Voir les inscrits');
await waitText(org, 'Karim', 120000);
ok('l’organisme voit le dentiste inscrit');
await org.screenshot({ path: '/tmp/shots/academy-organisateur-desktop.png', fullPage: true });

await org.goto(`${SITE}/academy?q=${stamp}`, { waitUntil: 'domcontentloaded' });
await waitText(org, title, 180000);
await org.screenshot({ path: '/tmp/shots/academy-catalogue-desktop.png' });
const overflow = await dent.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
if (overflow) throw new Error('débordement horizontal sur mobile');

await b.close();
if (errors.length) {
  console.log('Erreurs navigateur :', errors);
  process.exit(1);
}
console.log('E2E_ACADEMY_OK');
