// Contenus éditables (« rien en dur ») en navigateur réel : un rédacteur (rôle editor) se connecte à l'admin (mot de passe,
// code e-mail, TOTP), modifie un libellé de menu dans « Libellés et listes », un bloc de l'accueil, un lien du menu, un
// libellé de statut et une liste d'options ; chaque modification est visible aussitôt sur le site (revalidation par le
// worker) ; puis retour à la version précédente et vérification que le site revient au texte d'origine. Aperçu non enregistré.
// Variables : SITE (site de production : next start), API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR (voir e2e-env.mjs).
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
page.on('console', (m) => m.type() === 'error' && console.log('console:', m.text().slice(0, 300)));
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
  // Point de départ connu : texte d'origine (un passage précédent a pu le laisser modifié)
  await call('/api/admin/dictionary/entries/menu.more', { method: 'DELETE' });
  await waitText('Libellés et listes');
  await page.type('input[placeholder="Chercher un texte ou une clé"]', 'menu.more');
  await page.keyboard.press('Enter');
  await waitText('bouton qui ouvre les autres rubriques');
  await clickText('button', 'Modifier');
  await waitText('Texte d’origine : Plus');
  await sleep(600);
  const input = await page.waitForSelector('.ant-drawer-open input#fr');
  await input.click({ clickCount: 3 });
  await input.type('Autres rubriques');
  await shot('1-libelle-edition');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Enregistré : visible sur le site');
  let ms = await siteShows('/', '>Autres rubriques</summary>');
  ok(`libellé du menu « Plus » → « Autres rubriques » : visible sur le site en ${(ms / 1000).toFixed(1)} s`);

  // Deuxième modification (v2), puis retour à la version 1 depuis l'historique (écran), puis texte par défaut (écran)
  await call('/api/admin/dictionary/entries/menu.more', { method: 'PUT', body: { value: { fr: 'Encore plus' } } });
  await siteShows('/', '>Encore plus</summary>');
  await page.keyboard.press('Escape');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitText('Libellés et listes');
  await page.type('input[placeholder="Chercher un texte ou une clé"]', 'menu.more');
  await page.keyboard.press('Enter');
  await waitText('Encore plus');
  await clickText('button', 'Modifier');
  // Tiroir chargé (bouton actif) et ouvert avant de cliquer
  await page.waitForFunction(() => [...document.querySelectorAll('.ant-drawer-open button')].some((b) => b.textContent?.includes('Historique') && !b.disabled));
  await sleep(600);
  await clickText('.ant-drawer-open button', 'Historique');
  await waitText('Actuelle', 30000);
  await shot('1-historique');
  // Première ligne « Rétablir » = version juste avant l'actuelle (« Autres rubriques »)
  await page.evaluate(() => [...document.querySelectorAll('.ant-drawer-open a')].find((a) => a.textContent?.trim() === 'Rétablir')?.click());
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
  // Départ propre : blocs laissés par un passage interrompu de cet e2e retirés
  const leftover = (b) => /(Salle de soins|Présentation|réuni) \d{13}|"Visite du cabinet"/.test(JSON.stringify(b));
  const original = full.blocks.filter((b) => !leftover(b));
  if (original.length !== full.blocks.length) await call(`/api/admin/cms/pages/${home.id}`, { method: 'PATCH', body: { blocks: original } });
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
  // Point de départ connu (un passage interrompu a pu laisser le libellé modifié)
  let header = (await call('/api/cms/menus/header')).items;
  if (header.some((l) => l.label === 'Formations continues')) {
    header = header.map(({ label, ...l }) => (l.rubric === 'academy' ? l : { ...l, ...(label ? { label } : {}) }));
    await call('/api/admin/cms/menus/header', { method: 'PUT', body: { items: header } });
    header = (await call('/api/cms/menus/header')).items;
  }
  const renamed = header.map((l) => (l.rubric === 'academy' ? { ...l, label: 'Formations continues' } : l));
  await call('/api/admin/cms/menus/header', { method: 'PUT', body: { items: renamed } });
  ms = await siteShows('/', '>Formations continues</a>');
  ok(`menu principal : « Formation » → « Formations continues » visible en ${(ms / 1000).toFixed(1)} s`);
  await page.bringToFront();
  await page.goto(ADMIN + '/cms/menus', { waitUntil: 'domcontentloaded' });
  await waitText('Formations continues');
  await shot('3-menus');
  const mv = (await call('/api/admin/cms/menus/header/versions')).items;
  // Version précédente = celle dont le contenu est le menu d'avant la modification
  const prev = mv.slice(1).find((v) => JSON.stringify(v.items) === JSON.stringify(header));
  if (prev) await call(`/api/admin/cms/menus/header/versions/${prev.version}/restore`, { method: 'POST' });
  else await call('/api/admin/cms/menus/header', { method: 'PUT', body: { items: header } });
  ms = await siteShows('/', '>Formations continues</a>', { present: false });
  ok(`menu : version précédente rétablie en ${(ms / 1000).toFixed(1)} s`);

  // ------------------------------------------------------------ 4. Nom d'une rubrique (suit menus, pied de page, accueil)
  const rub = (await call('/api/admin/dictionary/entries/rubriques')).value;
  const rubEdited = { items: rub.items.map((i) => (i.value === 'lab' ? { ...i, label: { fr: 'Labos de prothèse' } } : i)) };
  await call('/api/admin/dictionary/entries/rubriques', { method: 'PUT', body: { value: rubEdited } });
  ms = await siteShows('/', 'Labos de prothèse');
  const html = await fetch(SITE + '/').then((r) => r.text());
  const count = html.split('Labos de prothèse').length - 1;
  if (count < 3) throw new Error(`nom de rubrique présent ${count} fois seulement (menu « Plus », grille, pied de page attendus)`);
  ok(`rubrique « Laboratoires » renommée : menu, grille et pied de page à jour (${count} occurrences) en ${(ms / 1000).toFixed(1)} s`);
  await call('/api/admin/dictionary/entries/rubriques', { method: 'DELETE' });
  await siteShows('/', 'Labos de prothèse', { present: false });
  ok('rubrique : texte par défaut rétabli');

  // ------------------------------------------------------------ 5. Libellé de statut et liste d'options
  const st = (await call('/api/admin/dictionary/entries/statut.commande')).value;
  await call('/api/admin/dictionary/entries/statut.commande', { method: 'PUT', body: { value: { items: st.items.map((i) => (i.value === 'shipped' ? { ...i, label: { fr: 'En route vers le cabinet' } } : i)) } } });
  const dict = await fetch(`${API}/api/content/dictionary`).then((r) => r.json());
  if (dict.lists['statut.commande'].find((i) => i.value === 'shipped').label !== 'En route vers le cabinet') throw new Error('statut non servi par le dictionnaire');
  ok('statut de commande « Expédiée » → « En route vers le cabinet » servi aux écrans de l’espace');
  const tr = (await call('/api/admin/dictionary/entries/option.tranche_ca')).value;
  await call('/api/admin/dictionary/entries/option.tranche_ca', { method: 'PUT', body: { value: { items: tr.items.map((i) => (i.value === 'gt_4m' ? { ...i, label: { fr: 'Au-delà de 4 millions MAD' } } : i)) } } });
  ms = await siteShows('/transfer', 'Au-delà de 4 millions MAD');
  ok(`liste d’options (tranches de chiffre d’affaires) : visible sur le site en ${(ms / 1000).toFixed(1)} s`);
  // Retour à la version précédente (historique)
  for (const key of ['statut.commande', 'option.tranche_ca']) {
    const v = (await call(`/api/admin/dictionary/entries/${key}/versions`)).items;
    // version 1 = première modification ; rétablir le texte par défaut
    await call(`/api/admin/dictionary/entries/${key}`, { method: 'DELETE' });
    if ((await call(`/api/admin/dictionary/entries/${key}/versions`)).items.length !== v.length + 1) throw new Error('historique non tenu');
  }
  await siteShows('/transfer', 'Au-delà de 4 millions MAD', { present: false });
  ok('statut et liste d’options : textes d’origine rétablis, historique conservé');

  // ------------------------------------------------------------ 6. Images et vidéos (médiathèque, #54)
  const sendFile = async (url, buf, name, type) => {
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type }), name);
    fd.append('title', name);
    return call(url, { form: fd });
  };
  const png = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x054a87:s=800x600', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']);
  const img = await sendFile('/api/admin/mediatheque', png, 'cabinet.png', 'image/png');
  await call(`/api/admin/mediatheque/${img.id}`, { method: 'PATCH', body: { alt: `Salle de soins ${stamp}`, focalX: 25, focalY: 70 } });
  const vidFile = `${tmpdir()}/e2e-contenu-${stamp}.mp4`;
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=3', '-c:v', 'libx264', '-preset', 'ultrafast', vidFile]);
  const vid = await sendFile('/api/admin/mediatheque', readFileSync(vidFile), 'visite.mp4', 'video/mp4');
  if (vid.kind !== 'video' || !vid.poster) throw new Error('vidéo non compressée');
  ok(`médiathèque : image (texte alternatif, point focal 25 % / 70 %) et vidéo de 3 s compressée (H.264 sans son, ${vid.durationS} s, ${vid.width}×${vid.height}, affiche)`);
  const withMedia = [
    ...original,
    { type: 'image', image: img.key, alt: `Salle de soins ${stamp}` },
    { type: 'video', source: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: `Présentation ${stamp}` },
    { type: 'video', source: 'file', media: vid.key, title: 'Visite du cabinet' },
  ];
  await call(`/api/admin/cms/pages/${home.id}`, { method: 'PATCH', body: { blocks: withMedia } });
  ms = await siteShows('/', `Salle de soins ${stamp}`);
  let h = await fetch(SITE + '/').then((r) => r.text());
  if (!h.includes('object-position:25% 70%')) throw new Error('point focal absent du rendu');
  if (h.includes('youtube-nocookie.com/embed')) throw new Error('lecteur YouTube chargé avant le clic');
  if (!h.includes(`${vid.key}.mp4?v=1`)) throw new Error('vidéo hébergée absente');
  ok(`accueil : image avec texte alternatif et point focal, vidéo YouTube en façade (aucun lecteur avant le clic), vidéo hébergée — visibles en ${(ms / 1000).toFixed(1)} s`);
  await site.bringToFront();
  await site.setViewport({ width: 1440, height: 900 });
  await site.goto(SITE + '/', { waitUntil: 'domcontentloaded' });
  const btn = await site.waitForSelector(`button[aria-label="Lire la vidéo : Présentation ${stamp}"]`);
  await btn.evaluate((b) => b.scrollIntoView());
  await btn.click();
  await site.waitForSelector('iframe[src^="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"]');
  ok('clic sur la vidéo : lecteur youtube-nocookie.com inséré (autorisé par la CSP)');
  const csp = (await fetch(SITE + '/')).headers.get('content-security-policy') ?? '';
  if (!/frame-src[^;]*youtube-nocookie\.com/.test(csp) || !/frame-src[^;]*player\.vimeo\.com/.test(csp)) throw new Error('CSP sans les lecteurs vidéo');
  await site.screenshot({ path: `${SHOTS}/6-videos.png`, fullPage: true });
  const replaced = await sendFile(`/api/admin/mediatheque/${img.id}/replace`, execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xc2410c:s=800x600', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']), 'orange.png', 'image/png');
  if (replaced.version !== 2) throw new Error('remplacement sans nouvelle version');
  ms = await siteShows('/', `${encodeURIComponent(img.key + '-lg.webp?v=2').replace(/%2F/g, '%2F')}`).catch(() => siteShows('/', `${img.key}-lg.webp?v=2`));
  ok(`image remplacée partout : nouvelle version servie par le site en ${(ms / 1000).toFixed(1)} s`);
  const del = await call(`/api/admin/mediatheque/${img.id}`, { method: 'DELETE' }).then(() => 'supprimé', (e) => e.message);
  if (!del.includes('409')) throw new Error('média utilisé supprimé');
  ok('suppression d’un média utilisé refusée');
  await call(`/api/admin/cms/pages/${home.id}`, { method: 'PATCH', body: { blocks: original } });
  await siteShows('/', `Salle de soins ${stamp}`, { present: false });
  await call(`/api/admin/mediatheque/${img.id}`, { method: 'DELETE' });
  await call(`/api/admin/mediatheque/${vid.id}`, { method: 'DELETE' });
  ok('accueil rétabli ; médias devenus inutilisés supprimés');

  // ------------------------------------------------------------ Tour des écrans
  await page.bringToFront();
  for (const [p, t] of [['/cms/blocs', 'Pages et blocs'], ['/cms/libelles', 'Libellés et listes'], ['/cms/menus', 'Menus du site'], ['/cms/medias', 'Médiathèque'], [`/cms/pages/${home.id}`, 'Aperçu mobile']]) {
    await page.goto(ADMIN + p, { waitUntil: 'domcontentloaded' });
    await waitText(t);
    await page.waitForFunction(() => !document.querySelector('.ant-skeleton, .ant-spin-spinning'), { timeout: 60000 });
    await sleep(500);
    await shot(`ecran-${p.split('/').pop()}`);
  }
  ok('écrans Pages et blocs, Libellés et listes, Menus, Médiathèque, éditeur (boutons d’aperçu) affichés');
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
