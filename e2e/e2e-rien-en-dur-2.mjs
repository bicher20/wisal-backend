// « Rien en dur », lot 2, en navigateur réel : un rédacteur (rôle editor) se connecte à l'admin (mot de passe, code e-mail,
// TOTP) puis, depuis les écrans de l'admin :
//   1. ajoute une ville à la liste unique « Villes proposées » → visible sur le site (plan des villes) et dans l'API (Lab) ;
//   2. reformule un message d'erreur métier → renvoyé par l'API (code inchangé) ;
//   3. modifie le titre de la page Campus → visible sur le site ;
//   4. modifie l'Espace candidats en brouillon : le site ne change pas, l'aperçu du brouillon le montre, « Publier »
//      l'applique ; puis brouillon de menu (invisible) et publication.
// Chaque modification est ensuite annulée (retour au texte par défaut ou à la version précédente).
// Variables : SITE (next start), API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR (voir e2e-env.mjs).
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { totp } from './totp.mjs';
import { ADMIN, API, apiClient, BACKEND_DIR, CHROME, E2E_DIR, logMark, otpFor, SITE, sleep } from './e2e-env.mjs';

const SHOTS = process.env.SHOTS_DIR ?? '/tmp/shots/rien-en-dur-2';
mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now();
const staffEmail = `e2e.rien2.${stamp}@wisal.test`;
const ok = (m) => console.log('✔', m);

execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'editor'], { cwd: BACKEND_DIR, stdio: 'pipe' });
ok(`compte équipe « rédacteur » créé (${staffEmail})`);

/** HTML rendu par le site, en attendant qu'il contienne / ne contienne plus `text`. */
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
/** Remplace le contenu d'un champ (sélection complète puis frappe). */
async function fill(selector, value) {
  const el = await page.waitForSelector(selector);
  await el.click({ clickCount: 3 });
  await page.keyboard.press('Backspace');
  await el.type(value);
}
/** Ouvre une entrée de « Libellés et listes » par recherche. */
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

let call;
try {
  // ------------------------------------------------------------ Connexion équipe (mot de passe + code + TOTP)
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

  // ------------------------------------------------------------ 1. Ville ajoutée à la liste unique
  await call('/api/admin/dictionary/entries/villes', { method: 'DELETE' });
  await openEntry('Villes proposées', 'Villes proposées');
  await clickText('.ant-drawer-open button', 'Ajouter une option');
  await sleep(500);
  const codes = await page.$$('.ant-drawer-open input[id$="_value"]');
  await codes.at(-1).type('ifrane');
  const labels = await page.$$('.ant-drawer-open input[id$="_label_fr"]');
  await labels.at(-1).type('Ifrane');
  await shot('1-ville');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  let ms = await siteShows('/villes', 'Ifrane');
  const lab = await fetch(API + '/api/lab/meta').then((r) => r.json());
  if (!lab.cities.includes('Ifrane')) throw new Error('ville absente de /api/lab/meta');
  await siteShows('/immo/ville/ifrane', 'Ifrane');
  ok(`ville « Ifrane » ajoutée dans l’admin : plan des villes du site en ${(ms / 1000).toFixed(1)} s, page /immo/ville/ifrane, annuaire Lab (API)`);

  // ------------------------------------------------------------ 2. Message d'erreur métier
  const before = await fetch(API + '/api/media/categories/rubrique-inconnue').then((r) => r.json());
  if (before.code !== 'NOT_FOUND' || before.message !== 'Rubrique introuvable.') throw new Error(`message initial inattendu : ${JSON.stringify(before)}`);
  await openEntry('Rubrique introuvable.', 'Rubrique introuvable.');
  await fill('.ant-drawer-open textarea#fr', 'Cette rubrique n’existe plus : voyez toutes les actualités.');
  await shot('2-erreur');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  const after = await fetch(API + '/api/media/categories/rubrique-inconnue').then((r) => r.json());
  if (after.code !== 'NOT_FOUND' || after.message !== 'Cette rubrique n’existe plus : voyez toutes les actualités.') throw new Error(`message non modifié : ${JSON.stringify(after)}`);
  ok('message d’erreur métier reformulé dans l’admin : renvoyé par l’API, code NOT_FOUND inchangé');

  // ------------------------------------------------------------ 3. En-tête Campus
  await openEntry('campus.titre', 'Campus : titre principal');
  await fill('.ant-drawer-open input#fr', 'Le dentaire commence au Campus.');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  ms = await siteShows('/campus', 'Le dentaire commence au Campus.');
  const campus = await browser.newPage();
  await campus.setViewport({ width: 390, height: 844 });
  await campus.goto(SITE + '/campus', { waitUntil: 'load' });
  await campus.screenshot({ path: `${SHOTS}/3-campus-390.png` });
  await campus.close();
  ok(`titre de la page Campus modifié : visible sur le site en ${(ms / 1000).toFixed(1)} s`);

  // ------------------------------------------------------------ 4. Brouillon puis publication (Espace candidats)
  const pages = await call('/api/admin/cms/pages?type=page');
  const cand = pages.items.find((p) => p.slug === 'rubrique-candidats');
  if (!cand) throw new Error('page rubrique-candidats absente (migration 0042)');
  const startVersion = cand.version;
  await page.goto(`${ADMIN}/cms/pages/${cand.id}`, { waitUntil: 'domcontentloaded' });
  await waitText('Enregistrer le brouillon');
  await fill('input#blocks_0_title', 'Votre poste dentaire, en brouillon.');
  await clickText('button', 'Enregistrer le brouillon');
  await page.waitForFunction(() => document.body.innerText.includes('Brouillon enregistré') || document.querySelector('.ant-message-error, .ant-form-item-explain-error'), { timeout: 60000 });
  const err = await page.evaluate(() => [...document.querySelectorAll('.ant-message-error, .ant-form-item-has-error')].map((e) => (e.closest('.ant-card')?.querySelector('.ant-card-head-title')?.textContent ?? '') + ' > ' + (e.querySelector('label')?.textContent ?? '') + ' ' + (e.querySelector('input,textarea')?.id ?? '') + ' : ' + e.textContent).join(' | '));
  if (err) throw new Error(`enregistrement du brouillon refusé : ${err}`);
  await waitText('Brouillon non publié');
  await shot('4-brouillon-admin');
  await sleep(3000);
  await siteShows('/candidats', 'Votre poste dentaire, en brouillon.', { present: false, timeoutMs: 5000 });
  await siteShows('/candidats', 'Votre prochain poste dans le dentaire commence ici.', { timeoutMs: 5000 });
  ok('brouillon enregistré : le site affiche toujours la version publiée');
  const preview = await browser.newPage();
  await preview.goto(`${SITE}/apercu?brouillon=${cand.id}`, { waitUntil: 'load' });
  await preview.waitForFunction(() => document.body.innerText.includes('Votre poste dentaire, en brouillon.'), { timeout: 60000 });
  await preview.waitForFunction(() => document.body.innerText.includes('Aperçu du brouillon enregistré'));
  await preview.screenshot({ path: `${SHOTS}/4-apercu-brouillon.png` });
  await preview.close();
  const anon = await fetch(`${SITE}/apercu?brouillon=${cand.id}`).then((r) => r.text());
  if (anon.includes('Votre poste dentaire, en brouillon.')) throw new Error('aperçu du brouillon visible sans session');
  ok('aperçu du brouillon : visible par le rédacteur (mise en page de la page), invisible sans session');
  await clickText('button', 'Publier');
  await waitText('Publier ces modifications sur le site ?');
  await clickText('.ant-popover button', 'Publier');
  await waitText('Publié : le site est à jour');
  ms = await siteShows('/candidats', 'Votre poste dentaire, en brouillon.');
  ok(`« Publier » : brouillon appliqué au site en ${(ms / 1000).toFixed(1)} s`);
  const versions = await call(`/api/admin/cms/pages/${cand.id}/versions`);
  if (versions.items[0].kind !== 'published' || versions.items[1].kind !== 'draft') throw new Error(`historique inattendu : ${JSON.stringify(versions.items.slice(0, 3))}`);
  ok('historique : version publiée et brouillon conservés');
  // Retour à la version d'origine (dans le brouillon, puis publication)
  await call(`/api/admin/cms/pages/${cand.id}/versions/${startVersion}/restore?to=draft`, { method: 'POST' });
  await call(`/api/admin/cms/pages/${cand.id}/draft/publish`, { method: 'POST' });
  await siteShows('/candidats', 'Votre prochain poste dans le dentaire commence ici.');
  ok('retour à la version d’origine (chargée dans le brouillon puis publiée)');

  // Menu : brouillon invisible puis publication
  const menuBefore = await call('/api/admin/cms/menus/header_actions');
  // Menu jamais enregistré : on part des boutons par défaut du site
  const DEFAULT_ACTIONS = [{ label: 'Espace candidats', href: '/candidats' }, { label: 'Publier une annonce', href: '/immo/publier' }];
  if (!menuBefore.exists) await call('/api/admin/cms/menus/header_actions', { method: 'PUT', body: { items: DEFAULT_ACTIONS } });
  await page.goto(`${ADMIN}/cms/menus`, { waitUntil: 'domcontentloaded' });
  await waitText('Boutons de l’en-tête');
  await sleep(800);
  await clickText('.ant-tabs-tab-btn', 'Boutons de l’en-tête');
  await waitText('Le dernier lien est le bouton principal');
  await waitText('Enregistrer le brouillon');
  await sleep(800);
  const actionLabels = await page.$$('input[id$="_label"]');
  await actionLabels[0].click({ clickCount: 3 });
  await page.keyboard.press('Backspace');
  await actionLabels[0].type('Candidats');
  await clickText('button', 'Enregistrer le brouillon');
  await waitText('Brouillon enregistré');
  await sleep(3000);
  await siteShows('/', '>Candidats<', { present: false, timeoutMs: 5000 });
  await clickText('button', 'Publier');
  await waitText('Publier ce menu sur le site ?');
  await clickText('.ant-popover button', 'Publier');
  await waitText('Menu publié');
  ms = await siteShows('/', '>Candidats<');
  ok(`menu : brouillon invisible sur le site, puis publié (visible en ${(ms / 1000).toFixed(1)} s)`);
  if (menuBefore.exists) await call('/api/admin/cms/menus/header_actions', { method: 'PUT', body: { items: menuBefore.items } });
  else await call('/api/admin/cms/menus/header_actions', { method: 'PUT', body: { items: DEFAULT_ACTIONS } });
  await siteShows('/', '>Espace candidats<');

  if (errors.length) throw new Error(`erreurs JavaScript : ${errors.join(' | ')}`);
  console.log('E2E_RIEN2_OK');
} catch (e) {
  await shot('echec').catch(() => {});
  console.log('texte de la page :', (await page.evaluate(() => document.body.innerText).catch(() => '')).slice(0, 1500));
  throw e;
} finally {
  // Remise au texte par défaut (ville, message d'erreur, titre Campus)
  if (call) {
    for (const key of ['villes', 'campus.titre']) await call(`/api/admin/dictionary/entries/${key}`, { method: 'DELETE' }).catch(() => {});
    const entries = await call('/api/admin/dictionary/entries?q=Rubrique%20introuvable').catch(() => ({ items: [] }));
    for (const e of entries.items.filter((x) => x.modified)) await call(`/api/admin/dictionary/entries/${e.key}`, { method: 'DELETE' }).catch(() => {});
  }
  await browser.close();
}
