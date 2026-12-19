// « Rien en dur », lot 4, en navigateur réel. Un rédacteur (rôle editor) se connecte à l'admin (mot de passe, code e-mail,
// TOTP) puis :
//   1. Libellés et listes : renomme l'entrée « Aperçu » du menu de l'espace personnel → un praticien connecté la voit dans
//      /espace (texte du groupe « Espace personnel ») ;
//   2. liste d'options « Équipement : état du matériel » : libellé et ordre changés → /api/equip/meta et le site
//      (catalogue Équipement) suivent ; ajout d'une valeur refusé ;
//   3. historique d'un projet (« Demande reçue par l’équipe Wisal. ») modifié → visible dans le suivi du projet ;
//   4. retour au texte par défaut partout, vérifié sur le site.
// Variables : SITE, API, ADMIN_URL, DB, WORKER_LOG (journal où lire les codes : celui de l'API), BACKEND_DIR, DEMO_PASSWORD.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { totp } from './totp.mjs';
import { ADMIN, API, apiClient, BACKEND_DIR, CHROME, E2E_DIR, logMark, otpFor, psql, SITE, sleep } from './e2e-env.mjs';

const SHOTS = process.env.SHOTS_DIR ?? '/tmp/shots/rien-en-dur-4';
mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now();
const staffEmail = `e2e.rien4.${stamp}@wisal.test`;
const DEMO = 'demo.praticien@exemple.wisal.ma';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD;
if (!DEMO_PASSWORD) throw new Error('DEMO_PASSWORD manquant (mot de passe du compte de démonstration praticien de la base de test)');
const ok = (m) => console.log('✔', m);

execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'editor'], { cwd: BACKEND_DIR, stdio: 'pipe' });
ok(`compte équipe « rédacteur » créé (${staffEmail})`);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
page.setDefaultTimeout(120000);
page.setDefaultNavigationTimeout(240000);
const waitText = (t, ms = 120000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = async (sel, t) => {
  const done = await page.evaluate(
    (sel, t) => {
      const el = [...document.querySelectorAll(sel)].reverse().find((x) => x.textContent?.trim().includes(t) && x.offsetParent !== null);
      if (el) el.click();
      return !!el;
    },
    sel,
    t,
  );
  if (!done) throw new Error(`élément introuvable : ${sel} « ${t} »`);
};
async function fill(selector, value) {
  const el = await page.waitForSelector(selector);
  await el.click({ clickCount: 3 });
  await page.keyboard.press('Backspace');
  await el.type(value);
}
async function openEntry(query, expected) {
  await page.goto(ADMIN + '/cms/libelles', { waitUntil: 'domcontentloaded' });
  await waitText('Libellés et listes');
  const search = await page.waitForSelector('input[placeholder="Chercher un texte ou une clé"]');
  await search.type(query);
  await page.keyboard.press('Enter');
  await waitText(expected);
  await clickText('button', 'Modifier');
  await page.waitForFunction(() => [...document.querySelectorAll('.ant-drawer-open button')].some((b) => b.textContent?.includes('Historique')));
  await sleep(800);
}

/** Session du praticien de démonstration (mot de passe + code e-mail), cookies posés dans un contexte neuf. */
// Compte d'exemple : l'e-mail n'est pas envoyé, l'API écrit le code dans son journal (API_LOG)
const API_LOG = process.env.API_LOG ?? '/tmp/api.log';
const apiLogSize = () => (existsSync(API_LOG) ? readFileSync(API_LOG, 'utf8').length : 0);
async function exampleOtp(email, after) {
  for (let i = 0; i < 120; i++) {
    const log = readFileSync(API_LOG, 'utf8').slice(after);
    const at = log.lastIndexOf(email);
    const code = at >= 0 ? log.slice(at).match(/\b(\d{6})\b/)?.[1] : undefined;
    if (code) return code;
    await sleep(500);
  }
  throw new Error(`code introuvable pour ${email} dans ${API_LOG}`);
}
async function demoContext() {
  const c = apiClient(API);
  const mark = apiLogSize();
  const r = await c('/api/auth/login', { body: { email: DEMO, password: DEMO_PASSWORD } });
  if (r?.step === 'email_otp') await c('/api/auth/login/verify', { body: { code: await exampleOtp(DEMO, mark) } });
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await p.setCookie(...[...c.jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/' })));
  return { ctx, p, c };
}
/** Texte visible sur une page du site (contexte neuf : le dictionnaire n'est pas gardé en cache par le navigateur). */
async function shows(p, path, text, { present = true, timeoutMs = 90000, shot } = {}) {
  const t0 = Date.now();
  for (;;) {
    await p.goto(SITE + path, { waitUntil: 'domcontentloaded' });
    const found = await p
      .waitForFunction((t, present) => document.body.innerText.includes(t) === present, { timeout: 15000 }, text, present)
      .then(() => true)
      .catch(() => false);
    if (found) break;
    if (Date.now() - t0 > timeoutMs) throw new Error(`site ${path} : « ${text} » ${present ? 'absent' : 'toujours présent'}`);
    await sleep(2000);
  }
  if (shot) await p.screenshot({ path: `${SHOTS}/${shot}.png`, fullPage: false });
  return Date.now() - t0;
}

let call;
const KEYS = ['espace.menu.apercu', 'option.etat_equipement', 'historique.projet.recue'];
try {
  // ------------------------------------------------------------ Connexion équipe
  await page.goto(ADMIN + '/cms/libelles', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => location.pathname === '/connexion');
  const pos = logMark();
  await page.waitForSelector('input#email');
  await page.type('input#email', staffEmail);
  await page.type('input#password', 'StaffAudit2026');
  await clickText('button', 'Se connecter');
  await waitText('Code reçu par email');
  await page.type('input#code', await otpFor(staffEmail, { after: pos, timeoutMs: 45000 }));
  await clickText('button', 'Valider');
  await page.waitForFunction(() => location.pathname === '/securite');
  await waitText('Ou saisissez la clé');
  const secret = await page.evaluate(() => document.querySelector('code')?.textContent?.trim());
  await page.type('input#code', totp(secret));
  await clickText('button', 'Activer');
  await waitText('noté mes codes');
  await clickText('button', 'noté mes codes');
  await page.waitForFunction(() => location.pathname === '/cms/libelles');
  ok('connexion du rédacteur (mot de passe, code e-mail, TOTP)');
  call = apiClient(API);
  for (const c of await page.cookies(API)) call.jar.set(c.name, c.value);
  for (let i = 0; ; i++) {
    try {
      await call('/api/admin/dictionary/groups');
      break;
    } catch (e) {
      if (i > 60) throw e;
      await sleep(1000);
    }
  }
  for (const k of KEYS) await call(`/api/admin/dictionary/entries/${k}`, { method: 'DELETE' }).catch(() => {});
  const groups = (await call('/api/admin/dictionary/groups')).items.map((g) => g.label);
  for (const g of ['Espace personnel', 'Fiches, panier et parcours du site', 'Historiques (suivi des projets et des commandes)', 'Listes d’options']) if (!groups.includes(g)) throw new Error(`groupe absent de l’admin : ${g}`);
  ok('admin : groupes « Espace personnel », « Fiches… », « Historiques », « Listes d’options » présents');

  // ------------------------------------------------------------ 1. Texte de l'espace personnel
  const demo = await demoContext();
  await shows(demo.p, '/espace', 'Aperçu', { shot: '1-avant' });
  await openEntry('espace.menu.apercu', 'Aperçu');
  await fill('.ant-drawer-open #fr', 'Tableau de bord');
  await page.screenshot({ path: `${SHOTS}/1-admin.png` });
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  const fresh = await demoContext();
  const ms1 = await shows(fresh.p, '/espace', 'Tableau de bord', { shot: '1-apres' });
  ok(`menu de l’espace : « Aperçu » renommé « Tableau de bord » dans l’admin, vu par le praticien connecté en ${(ms1 / 1000).toFixed(1)} s`);
  await fresh.ctx.close();

  // ------------------------------------------------------------ 2. Liste d'options servie par l'API
  const def = await call('/api/admin/dictionary/entries/option.etat_equipement');
  const items = def.value.items.map((i) => (i.value === 'used' ? { ...i, label: { fr: 'Seconde main' } } : i));
  const reordered = [items.find((i) => i.value === 'used'), ...items.filter((i) => i.value !== 'used')];
  let refused = false;
  try {
    await call('/api/admin/dictionary/entries/option.etat_equipement', { method: 'PUT', body: { value: { items: [...reordered, { value: 'hs', label: { fr: 'Hors service' } }] } } });
  } catch {
    refused = true;
  }
  if (!refused) throw new Error('ajout d’une valeur accepté dans une liste « libellés et ordre »');
  await call('/api/admin/dictionary/entries/option.etat_equipement', { method: 'PUT', body: { value: { items: reordered } } });
  const meta = await fetch(`${API}/api/equip/meta`).then((r) => r.json());
  if (meta.conditions.used !== 'Seconde main' || Object.keys(meta.conditions)[0] !== 'used') throw new Error(`/api/equip/meta non modifié : ${JSON.stringify(meta.conditions)}`);
  const slug = psql(`select slug from products where condition = 'used' and status = 'published' order by created_at limit 1`);
  if (!slug) throw new Error('aucun équipement d’occasion publié dans la base');
  const ms2 = await shows(demo.p, `/equip/${slug}`, 'Seconde main', { shot: '2-site' });
  ok(`liste « état du matériel » : libellé et ordre modifiés (ajout refusé), /api/equip/meta et la fiche /equip/${slug} suivent (${(ms2 / 1000).toFixed(1)} s)`);

  // ------------------------------------------------------------ 3. Historique d'un projet
  const project = psql(`select pr.id from project_requests pr join leads l on l.id = pr.lead_id join users u on u.id = l.requester_id join project_events e on e.request_id = pr.id where u.email = '${DEMO}' and e.message_key = 'historique.projet.recue' limit 1`);
  if (!project) throw new Error('aucun projet du praticien de démonstration avec un historique repris');
  await shows(demo.p, `/espace/projets/${project}`, 'Demande reçue par l’équipe Wisal.');
  await openEntry('historique.projet.recue', 'Demande reçue par l’équipe Wisal.');
  await fill('.ant-drawer-open #fr', 'Votre demande est bien arrivée chez Wisal.');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  await shows(demo.p, `/espace/projets/${project}`, 'Votre demande est bien arrivée chez Wisal.', { shot: '3-historique' });
  ok('historique du projet : phrase modifiée dans l’admin, visible dans le suivi (y compris pour un évènement passé)');
} finally {
  if (call) for (const k of KEYS) await call(`/api/admin/dictionary/entries/${k}`, { method: 'DELETE' }).catch(() => {});
}
// ------------------------------------------------------------ 4. Retour au défaut
const back = await demoContext();
await shows(back.p, '/espace', 'Aperçu', { shot: '4-defaut' });
await shows(back.p, '/espace', 'Tableau de bord', { present: false });
const meta = await fetch(`${API}/api/equip/meta`).then((r) => r.json());
if (meta.conditions.used !== 'Occasion') throw new Error('retour au défaut non appliqué sur /api/equip/meta');
ok('retour au texte par défaut : menu, liste et historique revenus aux textes d’origine');
await browser.close();
console.log('E2E_RIEN4_OK');
