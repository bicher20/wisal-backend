// « Rien en dur », lot 3, en navigateur réel : un rédacteur (rôle editor) se connecte à l'admin (mot de passe, code e-mail,
// TOTP) puis, depuis les écrans de l'admin :
//   1. Contenus → E-mails automatiques : modifie l'accusé de réception (objet, texte du bouton), voit l'aperçu dans
//      l'enveloppe réelle, enregistre (état « Modifié », aperçu de l'API à jour), puis rétablit le texte par défaut ;
//   2. Libellés et listes : renomme le filtre « Budget max » (Immobilier) et le bouton « Créer mon compte » → visibles sur le
//      site (navigateur), puis retour au texte d'origine ;
//   3. Libellés et listes → Pages ville : modifie le titre généré des pages ville Immobilier → visible sur /immo/ville/… .
// Variables : SITE, API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR (voir e2e-env.mjs).
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { totp } from './totp.mjs';
import { ADMIN, API, apiClient, BACKEND_DIR, CHROME, E2E_DIR, logMark, otpFor, SITE, sleep } from './e2e-env.mjs';

const SHOTS = process.env.SHOTS_DIR ?? '/tmp/shots/rien-en-dur-3';
mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now();
const staffEmail = `e2e.rien3.${stamp}@wisal.test`;
const ok = (m) => console.log('✔', m);

execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'editor'], { cwd: BACKEND_DIR, stdio: 'pipe' });
ok(`compte équipe « rédacteur » créé (${staffEmail})`);

async function siteShows(path, text, { present = true, timeoutMs = 60000 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const html = await fetch(SITE + path, { headers: { 'Cache-Control': 'no-cache' } }).then((r) => r.text());
    if (html.includes(text) === present) return Date.now() - t0;
    await sleep(1000);
  }
  throw new Error(`site ${path} : « ${text} » ${present ? 'absent' : 'toujours présent'} après ${timeoutMs / 1000} s`);
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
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
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png` });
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
/** Texte visible sur une page du site rendue par le navigateur (textes des composants clients lus au dictionnaire). */
async function browserShows(path, text, timeoutMs = 90000) {
  // Contexte neuf : pas de dictionnaire gardé en cache par le navigateur (public, 60 s)
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: 1440, height: 900 });
  await p.goto(SITE + path, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: timeoutMs }, text);
  await p.screenshot({ path: `${SHOTS}/site-${path.replace(/\W+/g, '_')}.png` });
  // Le libellé reste lié à son champ (accessibilité) : <label for> ou aria-labelledby (listes déroulantes React Aria)
  const linked = await p.evaluate((t) => {
    const l = [...document.querySelectorAll('label, span[id]')].find((x) => x.textContent?.trim() === t);
    if (!l) return 'libellé introuvable';
    if (l.tagName === 'LABEL' && l.getAttribute('for')) return Boolean(document.getElementById(l.getAttribute('for')));
    if (l.id && document.querySelector(`[aria-labelledby~="${l.id}"]`)) return true;
    return l.tagName === 'LABEL' ? Boolean(l.querySelector('input,select,textarea,button')) : 'non lié';
  }, text);
  await ctx.close();
  return linked;
}

let call;
try {
  // ------------------------------------------------------------ Connexion équipe
  await page.goto(ADMIN + '/cms/emails', { waitUntil: 'domcontentloaded' });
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
  await page.waitForFunction(() => location.pathname === '/cms/emails');
  ok('connexion du rédacteur (mot de passe, code e-mail, TOTP)');
  call = apiClient(API);
  for (const c of await page.cookies(API)) call.jar.set(c.name, c.value);
  // Droits OpenFGA du compte écrits par l'outbox (worker) : attendre qu'ils soient actifs
  for (let i = 0; ; i++) {
    try {
      await call('/api/admin/cms/email-templates');
      break;
    } catch (e) {
      if (i > 60) throw e;
      await sleep(1000);
    }
  }
  await call('/api/admin/cms/email-templates/lead_ack', { method: 'DELETE' });
  await page.reload({ waitUntil: 'domcontentloaded' });

  // ------------------------------------------------------------ 1. E-mail modifié dans l'éditeur, aperçu, retour au défaut
  await waitText('Accusé de réception d’une demande (compte inscrit)');
  await page.click('[data-testid="template-lead_ack"] button');
  await page.waitForSelector('.ant-drawer-open input#subject');
  await waitText('{{reference}}');
  const subj = await page.$eval('.ant-drawer-open input#subject', (e) => e.value);
  if (subj !== 'Votre demande {{reference}} est bien reçue') throw new Error(`objet par défaut inattendu : ${subj}`);
  await fill('.ant-drawer-open input#subject', 'Merci ! Demande {{reference}} reçue');
  await fill('.ant-drawer-open input#buttonLabel', 'Voir ma demande maintenant');
  await shot('1-editeur');
  await page.click('[data-testid="template-preview"]');
  const frame = await page.waitForSelector('.ant-modal [data-testid="email-frame"]');
  const srcdoc = await frame.evaluate((f) => f.getAttribute('srcdoc') ?? '');
  if (!srcdoc.includes('Voir ma demande maintenant') || !srcdoc.includes('class="btn"')) throw new Error('aperçu sans le nouveau bouton');
  if (!srcdoc.includes('Merci ! Demande WSL-2612-0042 reçue')) throw new Error('aperçu sans le nouvel objet');
  await shot('1-apercu');
  ok('éditeur : texte par défaut pré-rempli, aperçu dans l’enveloppe réelle (objet et bouton modifiés, données d’exemple)');
  await page.keyboard.press('Escape');
  await sleep(500);
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Modèle enregistré');
  await page.waitForFunction(() => document.querySelector('[data-testid="template-lead_ack"]')?.textContent?.includes('Modifié'));
  const prev = await call('/api/admin/emails/previews/lead_ack');
  if (prev.subject !== 'Merci ! Demande WSL-2612-0042 reçue' || !prev.html.includes('Voir ma demande maintenant')) throw new Error(`aperçu API non modifié : ${prev.subject}`);
  await shot('1-modifie');
  ok('enregistré : état « Modifié », e-mail envoyé avec le nouvel objet et le nouveau bouton');
  await page.click('[data-testid="template-lead_ack"] button');
  await page.waitForSelector('.ant-drawer-open input#subject');
  await clickText('.ant-drawer-open button', 'Rétablir le texte par défaut');
  await clickText('.ant-popover button', 'Oui');
  await waitText('Texte par défaut rétabli');
  const back = await call('/api/admin/emails/previews/lead_ack');
  if (back.subject !== 'Votre demande WSL-2612-0042 est bien reçue') throw new Error('retour au texte par défaut non appliqué');
  ok('« Rétablir le texte par défaut » : objet et bouton d’origine');

  // ------------------------------------------------------------ 2. Libellés de formulaire et de filtre
  await call('/api/admin/dictionary/entries/filtre.immo.budget_max', { method: 'DELETE' });
  await call('/api/admin/dictionary/entries/form.compte.creer_mon_compte', { method: 'DELETE' });
  await openEntry('filtre.immo.budget_max', 'Budget max');
  await fill('.ant-drawer-open #fr', 'Budget maximum');
  await shot('2-libelle');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  const linked = await browserShows('/immo', 'Budget maximum');
  ok(`filtre « Budget max » renommé dans l’admin : visible sur /immo${linked === true ? ', libellé lié à son champ' : ` (${linked})`}`);
  await openEntry('form.compte.creer_mon_compte', 'Créer mon compte');
  await fill('.ant-drawer-open #fr', 'Ouvrir mon compte gratuit');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  await browserShows('/inscription', 'Ouvrir mon compte gratuit');
  ok('bouton du formulaire d’inscription renommé dans l’admin : visible sur /inscription');

  // ------------------------------------------------------------ 3. Phrase générée des pages ville
  await call('/api/admin/dictionary/entries/ville.immo.titre', { method: 'DELETE' });
  await openEntry('ville.immo.titre', 'Locaux pour cabinet dentaire à {ville}');
  await fill('.ant-drawer-open #fr', 'Cabinets et locaux dentaires à {ville}');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  const ms = await siteShows('/immo/ville/casablanca', 'Cabinets et locaux dentaires à Casablanca');
  ok(`titre généré des pages ville modifié (variable {ville}) : visible sur /immo/ville/casablanca en ${(ms / 1000).toFixed(1)} s`);
} finally {
  if (call) {
    for (const k of ['filtre.immo.budget_max', 'form.compte.creer_mon_compte', 'ville.immo.titre']) await call(`/api/admin/dictionary/entries/${k}`, { method: 'DELETE' }).catch(() => {});
    await call('/api/admin/cms/email-templates/lead_ack', { method: 'DELETE' }).catch(() => {});
  }
  await browser.close();
}
if (call) {
  await siteShows('/immo/ville/casablanca', 'Locaux pour cabinet dentaire à Casablanca');
  ok('retours au texte d’origine : site revenu aux textes par défaut');
}
if (errors.length) console.log('Erreurs de page :', errors);
console.log('E2E_RIEN3_OK');
process.exit(0);
