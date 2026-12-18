// Contenus éditables (« rien en dur ») en navigateur réel : un rédacteur (rôle editor) se connecte à l'admin (mot de passe,
// code e-mail, TOTP), modifie un libellé de menu dans « Libellés et listes », un bloc de l'accueil, un lien du menu, un
// libellé de statut et une liste d'options ; chaque modification est visible aussitôt sur le site (revalidation par le
// worker) ; puis retour à la version précédente et vérification que le site revient au texte d'origine. Aperçu non enregistré.
// Variables : SITE (site de production : next start), API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR (voir e2e-env.mjs).
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { totp } from './totp.mjs';
import { ADMIN, API, apiClient, BACKEND_DIR, CHROME, E2E_DIR, logMark, otpFor, psql, SITE, sleep } from './e2e-env.mjs';

const SHOTS = '/tmp/shots/contenu';
mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now();
const staffEmail = `e2e.contenu.${stamp}@wisal.test`;
const ok = (m) => console.log('✔', m);

execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'editor'], { cwd: BACKEND_DIR, stdio: 'pipe' });
ok(`compte équipe « rédacteur » créé (${staffEmail})`);

/** Texte de la page du site (HTML rendu par le serveur), en attendant qu'il contienne / ne contienne plus `text`. */
async function siteShows(path, text, { present = true, timeoutMs = 45000 } = {}) {
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < timeoutMs) {
    last = await fetch(SITE + path, { headers: { 'Cache-Control': 'no-cache' } }).then((r) => r.text());
    if (last.includes(text) === present) return Date.now() - t0;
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

  // Session de l'admin réutilisée pour les appels d'API (mêmes cookies, même jeton CSRF)
  const call = apiClient(API);
  for (const c of await page.cookies(API)) call.jar.set(c.name, c.value);

  // ------------------------------------------------------------ 1. Libellé du menu (écran « Libellés et listes »)
  await waitText('Libellés et listes');
  await page.type('input[placeholder="Chercher un texte ou une clé"]', 'menu.more');
  await page.keyboard.press('Enter');
  await waitText('bouton qui ouvre les autres rubriques');
  await clickText('button', 'Modifier');
  await waitText('Texte d’origine : Plus');
  const input = await page.waitForSelector('.ant-drawer-open input#fr');
  await input.click({ clickCount: 3 });
  await input.type('Autres rubriques');
  await shot('1-libelle-edition');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  let ms = await siteShows('/', '>Autres rubriques</summary>');
  ok(`libellé du menu « Plus » → « Autres rubriques » : visible sur le site en ${(ms / 1000).toFixed(1)} s`);

  // Deuxième modification (v2), puis retour à la version 1 depuis l'historique (écran), puis texte par défaut (écran)
  await call('/api/admin/content/entries/menu.more', { method: 'PUT', body: { value: { fr: 'Encore plus' } } });
  await siteShows('/', '>Encore plus</summary>');
  await page.keyboard.press('Escape');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitText('Libellés et listes');
  await page.type('input[placeholder="Chercher un texte ou une clé"]', 'menu.more');
  await page.keyboard.press('Enter');
  await waitText('Encore plus');
  await clickText('button', 'Modifier');
  await clickText('.ant-drawer-open button', 'Historique');
  await waitText('Version 2');
  await shot('1-historique');
  await clickText('.ant-drawer-open a', 'Rétablir');
  await clickText('.ant-popconfirm button', 'Rétablir');
  await waitText('Version rétablie');
  ms = await siteShows('/', '>Autres rubriques</summary>');
  ok(`historique : version 1 rétablie depuis l’écran, visible en ${(ms / 1000).toFixed(1)} s`);
  await page.waitForFunction(() => document.querySelectorAll('.ant-drawer-open').length <= 1);
  await clickText('.ant-drawer-open button', 'Texte par défaut');
  await clickText('.ant-popconfirm button', 'Rétablir');
  await waitText('Texte par défaut rétabli');
  ms = await siteShows('/', '>Plus</summary>');
  ok(`texte par défaut « Plus » rétabli depuis l’écran : visible en ${(ms / 1000).toFixed(1)} s`);
  await page.keyboard.press('Escape');

  // ------------------------------------------------------------ 2. Bloc de l'accueil (page CMS « accueil »)
  const pages = (await call('/api/admin/cms/pages?type=page')).items;
  const home = pages.find((p) => p.slug === 'accueil');
  if (!home) throw new Error('page « accueil » absente (migration 0033 non appliquée ?)');
  const full = await call(`/api/admin/cms/pages/${home.id}`);
  const original = full.blocks;
  const edited = original.map((b) => (b.type === 'hero' ? { ...b, title: `Le dentaire marocain, réuni ${stamp}` } : b));
  // Aperçu avant enregistrement (page /apercu du site, session du rédacteur)
  const d = deflateRawSync(Buffer.from(JSON.stringify(edited))).toString('base64url');
  const site = await browser.newPage();
  await site.setViewport({ width: 390, height: 844, isMobile: true });
  await site.goto(`${SITE}/apercu?page=accueil&d=${d}`, { waitUntil: 'domcontentloaded' });
  await site.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 60000 }, `Le dentaire marocain, réuni ${stamp}`);
  await site.screenshot({ path: `${SHOTS}/2-apercu-mobile.png`, fullPage: true });
  if (!(await site.evaluate(() => document.body.innerText.includes('Aperçu non enregistré')))) throw new Error('bandeau d’aperçu absent');
  await siteShows('/', `réuni ${stamp}`, { present: false, timeoutMs: 2000 });
  ok('aperçu non enregistré (390 px) : bloc modifié visible sur /apercu, accueil public inchangé');
  // Un visiteur (sans session) ne voit rien sur /apercu
  const anon = await fetch(`${SITE}/apercu?page=accueil&d=${d}`).then((r) => r.text());
  if (anon.includes(`réuni ${stamp}`)) throw new Error('aperçu visible sans session');
  ok('aperçu refusé à un visiteur sans session');

  await call(`/api/admin/cms/pages/${home.id}`, { method: 'PATCH', body: { blocks: edited } });
  ms = await siteShows('/', `Le dentaire marocain, réuni ${stamp}`);
  ok(`titre du bandeau d’accueil modifié : visible sur le site en ${(ms / 1000).toFixed(1)} s`);
  const versions = (await call(`/api/admin/cms/pages/${home.id}/versions`)).items;
  const previous = versions.find((v) => v.version === versions[0].version - 1);
  await call(`/api/admin/cms/pages/${home.id}/versions/${previous.version}/restore`, { method: 'POST' });
  ms = await siteShows('/', 'Tout le dentaire, connecté.');
  ok(`retour à la version ${previous.version} de l’accueil : titre d’origine revenu en ${(ms / 1000).toFixed(1)} s`);

  // ------------------------------------------------------------ 3. Lien du menu (écran « Menus et pied de page »)
  const header = (await call('/api/cms/menus/header')).items;
  const renamed = header.map((l) => (l.rubric === 'academy' ? { ...l, label: 'Formations continues' } : l));
  await call('/api/admin/cms/menus/header', { method: 'PUT', body: { items: renamed } });
  ms = await siteShows('/', '>Formations continues</a>');
  ok(`menu principal : « Formation » → « Formations continues » visible en ${(ms / 1000).toFixed(1)} s`);
  await page.goto(ADMIN + '/cms/menus', { waitUntil: 'domcontentloaded' });
  await waitText('Formations continues');
  await shot('3-menus');
  const mv = (await call('/api/admin/cms/menus/header/versions')).items;
  await call(`/api/admin/cms/menus/header/versions/${mv[1]?.version ?? mv[0].version}/restore`, { method: 'POST' });
  if (mv.length < 2) await call('/api/admin/cms/menus/header', { method: 'PUT', body: { items: header } });
  ms = await siteShows('/', '>Formations continues</a>', { present: false });
  ok(`menu : version précédente rétablie en ${(ms / 1000).toFixed(1)} s`);

  // ------------------------------------------------------------ 4. Nom d'une rubrique (suit menus, pied de page, accueil)
  const rub = (await call('/api/admin/content/entries/rubriques')).value;
  const rubEdited = { items: rub.items.map((i) => (i.value === 'lab' ? { ...i, label: { fr: 'Labos de prothèse' } } : i)) };
  await call('/api/admin/content/entries/rubriques', { method: 'PUT', body: { value: rubEdited } });
  ms = await siteShows('/', 'Labos de prothèse');
  const html = await fetch(SITE + '/').then((r) => r.text());
  const count = html.split('Labos de prothèse').length - 1;
  if (count < 3) throw new Error(`nom de rubrique présent ${count} fois seulement (menu « Plus », grille, pied de page attendus)`);
  ok(`rubrique « Laboratoires » renommée : menu, grille et pied de page à jour (${count} occurrences) en ${(ms / 1000).toFixed(1)} s`);
  await call('/api/admin/content/entries/rubriques', { method: 'DELETE' });
  await siteShows('/', 'Labos de prothèse', { present: false });
  ok('rubrique : texte par défaut rétabli');

  // ------------------------------------------------------------ 5. Libellé de statut et liste d'options
  const st = (await call('/api/admin/content/entries/statut.commande')).value;
  await call('/api/admin/content/entries/statut.commande', { method: 'PUT', body: { value: { items: st.items.map((i) => (i.value === 'shipped' ? { ...i, label: { fr: 'En route vers le cabinet' } } : i)) } } });
  const dict = await fetch(`${API}/api/content/dictionary`).then((r) => r.json());
  if (dict.lists['statut.commande'].find((i) => i.value === 'shipped').label !== 'En route vers le cabinet') throw new Error('statut non servi par le dictionnaire');
  ok('statut de commande « Expédiée » → « En route vers le cabinet » servi aux écrans de l’espace');
  const tr = (await call('/api/admin/content/entries/option.tranche_ca')).value;
  await call('/api/admin/content/entries/option.tranche_ca', { method: 'PUT', body: { value: { items: tr.items.map((i) => (i.value === 'gt_4m' ? { ...i, label: { fr: 'Au-delà de 4 millions MAD' } } : i)) } } });
  ms = await siteShows('/transfer', 'Au-delà de 4 millions MAD');
  ok(`liste d’options (tranches de chiffre d’affaires) : visible sur le site en ${(ms / 1000).toFixed(1)} s`);
  // Retour à la version précédente (historique)
  for (const key of ['statut.commande', 'option.tranche_ca']) {
    const v = (await call(`/api/admin/content/entries/${key}/versions`)).items;
    // version 1 = première modification ; rétablir le texte par défaut
    await call(`/api/admin/content/entries/${key}`, { method: 'DELETE' });
    if ((await call(`/api/admin/content/entries/${key}/versions`)).items.length !== v.length + 1) throw new Error('historique non tenu');
  }
  await siteShows('/transfer', 'Au-delà de 4 millions MAD', { present: false });
  ok('statut et liste d’options : textes d’origine rétablis, historique conservé');

  // ------------------------------------------------------------ Tour des écrans
  for (const [p, t] of [['/cms/blocs', 'Pages et blocs'], ['/cms/libelles', 'Libellés et listes'], ['/cms/menus', 'Menus du site'], [`/cms/pages/${home.id}`, 'Aperçu mobile']]) {
    await page.goto(ADMIN + p, { waitUntil: 'domcontentloaded' });
    await waitText(t);
    await shot(`ecran-${p.split('/').pop()}`);
  }
  ok('écrans Pages et blocs, Libellés et listes, Menus, éditeur (boutons d’aperçu) affichés');
  const audit = psql(`select count(*) from audit_logs where action like 'content.%' or action like 'cms.menu_%' or action = 'cms.page_updated'`);
  if (Number(audit) < 6) throw new Error('journal d’audit incomplet');
  ok(`journal d’audit : ${audit} entrées de contenu`);
  if (errors.length) throw new Error(`erreurs JavaScript : ${errors.join(' | ')}`);
  console.log('\nE2E CONTENU : OK');
} catch (e) {
  await shot('echec').catch(() => {});
  console.error('✘', e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
