// Parcours ADMIN-CRUD (navigateur réel) : un membre de l'équipe (super admin, TOTP) gère chaque rubrique de A à Z
// sans code — crée un contenu au nom d'un utilisateur ou d'un organisme, le modifie (photo comprise), le publie,
// le voit sur le site, le retire, le met à la corbeille, le restaure, et vérifie l'historique (journal avant/après).
// Puis : actions groupées, export CSV, suppression définitive depuis la Corbeille.
// Résultat par rubrique dans $E2E_STATE/admin-crud-result.json (lu par les gates) ; jeton E2E_ADMIN_CRUD_OK en fin.
// Usage : set -a; . ./e2e.env; set +a; node e2e-admin-crud.mjs [immo transfer career academy lab corbeille pros comptes catalogue campus exports journal carte]
// ADMIN-CRUD-2 : fiches Aménagement/Travaux, comptes et structures, revente et corbeille des catalogues, Campus, exports et
// actions groupées, journal de l'équipe, carte à épingle (serveur de tuiles synthétique : node /home/claude/swarm/maps/server.mjs).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { createRequire } from 'node:module';
import { totp } from './totp.mjs';
import { ADMIN, BACKEND_DIR as BACKEND, CHROME, E2E_DIR, SITE, STATE, logMark, otpFor, psql, sleep } from './e2e-env.mjs';

const SHOTS = '/tmp/shots/admin-crud';
mkdirSync(SHOTS, { recursive: true });
const only = process.argv.slice(2);
const want = (r) => !only.length || only.includes(r);
const stamp = Date.now();
const tag = stamp.toString(36);
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const ok = (m) => console.log('✔', m);
const RESULT = path.join(STATE, 'admin-crud-result.json');
const result = existsSync(RESULT) ? JSON.parse(readFileSync(RESULT, 'utf8')) : {};
const done = (r) => {
  result[r] = { ok: true, at: new Date().toISOString() };
  writeFileSync(RESULT, JSON.stringify(result, null, 2));
  console.log(`RUBRIQUE_${r}_OK`);
};

// ------------------------------------------------------------------ Comptes de départ (données inventées)
const staffEmail = `e2e.crud.${stamp}@wisal.test`;
execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'super_admin'], { cwd: BACKEND, stdio: 'pipe' });
ok(`compte équipe super admin (${staffEmail})`);

/** Compte client + structure (insertion directe : on teste l'admin, pas l'inscription). */
function customer(kind, orgType, orgName) {
  const email = `e2e.crud.${kind}.${stamp}@wisal.test`;
  const uid = psql(
    `insert into users (email, password_hash, first_name, last_name, phone, account_type, status, email_verified_at, referral_code) values (${q(email)}, 'x', ${q('Client' + kind)}, ${q('E2E' + tag)}, '+212600000002', ${q(kind)}, 'active', now(), ${q(('R' + tag + kind).slice(0, 14).toUpperCase())}) returning id`,
  ).split('\n')[0];
  if (orgType) {
    const oid = psql(`insert into organizations (type, name, city, verification_status) values (${q(orgType)}, ${q(orgName)}, 'Casablanca', 'approved') returning id`).split('\n')[0];
    psql(`insert into memberships (user_id, organization_id, role) values (${q(uid)}, ${q(oid)}, 'owner')`);
    // Droits OpenFGA comme à l'inscription (traités par le worker via l'outbox)
    const tuples = { writes: [{ user: 'platform:wisal', relation: 'platform', object: `organization:${oid}` }, { user: `user:${uid}`, relation: 'owner', object: `organization:${oid}` }], deletes: [] };
    psql(`insert into outbox (topic, payload) values ('authz.tuples', ${q(JSON.stringify(tuples))}::jsonb)`);
    return { email, id: uid, orgId: oid };
  }
  return { email, id: uid };
}
const practitioner = customer('practitioner', 'cabinet', `Cabinet Sourire E2E ${tag}`);
const trainer = customer('training_org', 'training_org', `Institut Atlas E2E ${tag}`);
const labOwner = customer('lab', 'lab', `Laboratoire Rif E2E ${tag}`);
const proOwner = customer('advertiser', null, null);
ok('comptes clients (praticien + organisme de formation)');

const sharpPkg = createRequire(path.join(BACKEND, 'package.json'))('sharp');
const photo = path.join(SHOTS, `photo-${tag}.jpg`);
await sharpPkg({ create: { width: 1200, height: 800, channels: 3, background: { r: 120, g: 160, b: 200 } } }).jpeg().toFile(photo);

// ------------------------------------------------------------------ Navigateur
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, timeout: 180000, protocolTimeout: 600000, args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 950 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
const consoleLines = [];
page.on('console', (m) => ['error', 'warn'].includes(m.type()) && consoleLines.push(m.text().slice(0, 300)));
page.on('requestfailed', (r) => consoleLines.push(`échec réseau ${r.method()} ${r.url()}`));
page.setDefaultTimeout(120000);
page.setDefaultNavigationTimeout(240000);
const DL = path.join('/tmp/admincrud-dl', tag);
mkdirSync(DL, { recursive: true });
const cdp = await page.createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL }).catch(() => cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL }));

const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png` });
const waitText = (t, ms = 120000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const visible = 'el => el.offsetParent !== null';
/** Clic sur un élément visible contenant le texte (dans la portée la plus récente si donnée). */
async function clickText(sel, t, scope) {
  const handle = await page.waitForFunction(
    (sel, t, scope) => {
      const roots = scope ? [...document.querySelectorAll(scope)].filter((x) => x.offsetParent !== null || getComputedStyle(x).position === 'fixed') : [document];
      const root = roots.at(-1);
      if (!root) return null;
      return [...root.querySelectorAll(sel)].find((x) => x.textContent?.trim().includes(t) && x.offsetParent !== null && !x.disabled) ?? null;
    },
    { timeout: 60000 },
    sel,
    t,
    scope ?? null,
  );
  await handle.asElement().click();
}
const drawer = '.ant-drawer-open .ant-drawer-body';
/** Élément de formulaire (dans le tiroir ou la modale ouverte) repéré par son libellé. */
async function formItem(label) {
  return (
    await page.waitForFunction(
      (label) => {
        const items = [...document.querySelectorAll('.ant-modal-wrap .ant-form-item, .ant-drawer-open .ant-form-item')].filter((x) => x.offsetParent !== null);
        const it = items.find((x) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((x.querySelector('label')?.textContent ?? '').trim()));
        return it && it.querySelector('input, textarea') ? it : null;
      },
      { timeout: 30000 },
      label,
    )
  ).asElement();
}
async function typeIn(label, value, { clear = true } = {}) {
  const item = await formItem(label);
  const el = await item.$('textarea, input');
  await el.click({ clickCount: 3 });
  if (clear) {
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyA');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
  }
  await el.type(String(value));
}
/** Choix dans un Select antd : ouverture, saisie éventuelle, clic sur l'option visible. */
async function choose(label, optionText, search) {
  const item = await formItem(label);
  const sel = await item.$('.ant-select');
  await sel.click();
  if (search) await page.keyboard.type(search, { delay: 30 });
  // Clic DOM sur l'option visible (l'animation d'ouverture rend parfois le nœud « non cliquable » pour CDP)
  await page.waitForFunction(
    (t) => {
      const all = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].filter((x) => x.offsetParent !== null);
      const o = all.find((x) => x.textContent.trim() === t) ?? all.find((x) => x.textContent.includes(t));
      if (!o) return false;
      o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      o.click();
      return true;
    },
    { timeout: 30000 },
    optionText,
  );
  await page.keyboard.press('Escape').catch(() => undefined);
  await sleep(150);
}
async function confirmModal(okText) {
  // Bouton de validation de la fenêtre de confirmation ouverte (texte exact, dernier visible)
  await page.waitForFunction(
    (t) => {
      const b = [...document.querySelectorAll('.ant-modal button')].filter((x) => x.offsetParent !== null && x.textContent.trim() === t).at(-1);
      if (!b) return false;
      b.click();
      return true;
    },
    { timeout: 60000 },
    okText,
  );
  await sleep(500);
}
/** Envoi d'un formulaire puis attente d'un texte ; en cas d'échec, remonte les erreurs de validation et messages affichés. */
async function submitAndWait(sel, button, scope, expected) {
  await clickText(sel, button, scope);
  try {
    await waitText(expected, 60000);
  } catch {
    const errs = await page.evaluate(() => [...document.querySelectorAll('.ant-form-item-explain-error, .ant-message-notice')].map((e) => e.textContent.trim()).filter(Boolean));
    throw new Error(`« ${expected} » non affiché après « ${button} » : ${errs.join(' | ') || 'aucune erreur visible'}`);
  }
}
const until = async (fn, what, tries = 120) => {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return;
    await sleep(500);
  }
  throw new Error(`attente : ${what}`);
};
const siteHas = async (url, text) => {
  const res = await fetch(SITE + url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(60000) }).catch(() => null);
  if (!res) return false;
  return res.status === 200 && (await res.text()).includes(text);
};
/** Onglet du tiroir ouvert : clic DOM sur le bouton d'onglet, puis attente de sa sélection. */
async function tab(name) {
  await page.waitForFunction(
    (name) => {
      const tabs = [...document.querySelectorAll('.ant-drawer .ant-tabs-tab')].filter((x) => x.offsetParent !== null && x.textContent.trim().startsWith(name));
      const t = tabs.at(-1);
      if (!t) return false;
      if (t.classList.contains('ant-tabs-tab-active')) return true;
      (t.querySelector('[role=tab]') ?? t).click();
      return false;
    },
    { timeout: 60000, polling: 500 },
    name,
  );
}

/** Clic DOM sur un élément visible repéré par un sélecteur (robuste aux animations des tiroirs et des fenêtres). */
async function clickSel(sel) {
  await page.waitForFunction(
    (sel) => {
      const el = [...document.querySelectorAll(sel)].find((x) => x.offsetParent !== null && !x.disabled);
      if (!el) return false;
      el.click();
      return true;
    },
    { timeout: 60000, polling: 500 },
    sel,
  );
  await sleep(300);
}

/** Choix d'un segment (Produits / Corbeille…) : clic répété jusqu'à la sélection effective. */
async function segment(name) {
  await page.waitForFunction(
    (name) => {
      const it = [...document.querySelectorAll('.ant-segmented-item')].find((x) => x.offsetParent !== null && x.textContent.trim() === name);
      if (!it) return false;
      if (it.classList.contains('ant-segmented-item-selected')) return true;
      (it.querySelector('input') ?? it).click();
      return false;
    },
    { timeout: 60000, polling: 700 },
    name,
  );
  await sleep(500);
}

/** Onglet de page (hors tiroir) : clic DOM répété jusqu'à ce qu'il soit actif (robuste aux rendus successifs). */
async function pageTab(name) {
  await page.waitForFunction(
    (name) => {
      const t = [...document.querySelectorAll('.ant-tabs-tab')].filter((x) => x.offsetParent !== null && !x.closest('.ant-drawer') && x.textContent.trim().startsWith(name)).at(0);
      if (!t) return false;
      if (t.classList.contains('ant-tabs-tab-active')) return true;
      (t.querySelector('[role=tab]') ?? t).click();
      return false;
    },
    { timeout: 60000, polling: 500 },
    name,
  );
  await sleep(300);
}

// ------------------------------------------------------------------ Connexion équipe (mot de passe + code email + TOTP)
async function login() {
  await page.goto(ADMIN + '/corbeille', { waitUntil: 'domcontentloaded' });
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
  await page.waitForFunction(() => location.pathname === '/corbeille');
  ok('connexion équipe + double authentification');
}

const historyHas = async (actions) => {
  await tab('Historique');
  for (const a of actions) await waitText(a, 30000);
};

/** Parcours d'une rubrique à annonces. */
async function listingFlow({ rubric, adminPath, tabName, title, fill, publicPath, needsPhoto }) {
  await page.goto(ADMIN + adminPath, { waitUntil: 'domcontentloaded' });
  if (tabName) await pageTab(tabName);
  await clickText('button', 'Nouvelle annonce');
  await waitText('Compte de l’annonceur');
  await choose('Compte de l’annonceur', practitioner.email, practitioner.email);
  await fill();
  await shot(`${rubric}-1-creation`);
  await submitAndWait('button', 'Créer en brouillon', drawer, 'Annonceur :');
  const id = psql(`select id from listings where title = ${q(title)}`);
  if (!id) throw new Error(`${rubric} : annonce non créée`);
  const owner = psql(`select owner_id from listings where id = ${q(id)}`);
  if (owner !== practitioner.id) throw new Error(`${rubric} : propriétaire inattendu`);
  ok(`${rubric} : créée au nom du praticien`);

  // Modification (titre) par l'équipe
  const newTitle = `${title} (modifiée)`;
  await typeIn('Titre', newTitle);
  await clickText('button', 'Enregistrer', drawer);
  await until(() => psql(`select title from listings where id = ${q(id)}`) === newTitle, 'titre modifié');
  const audited = psql(`select meta->'after'->>'title' from audit_logs where target_id = ${q(id)} and action = 'listing.updated_by_staff' order by created_at desc limit 1`);
  if (audited !== newTitle) throw new Error(`${rubric} : journal avant/après absent`);
  ok(`${rubric} : modifiée (journal avant/après)`);

  if (needsPhoto) {
    await tab('Photos');
    const input = await page.waitForSelector('.ant-drawer-open input[type=file]');
    await input.uploadFile(photo);
    await until(() => Number(psql(`select count(*) from listing_photos where listing_id = ${q(id)}`)) === 1, 'photo enregistrée');
    await page.waitForSelector('.ant-drawer-open .ant-image img');
    ok(`${rubric} : photo ajoutée`);
  }
  await tab('Publication');
  await clickText('button', 'Publier', drawer);
  await until(() => psql(`select status from listings where id = ${q(id)}`) === 'published', 'publication');
  const slug = psql(`select slug from listings where id = ${q(id)}`);
  await until(() => siteHas(publicPath(slug), newTitle), 'visible sur le site', 240);
  await shot(`${rubric}-2-publiee`);
  ok(`${rubric} : publiée et visible sur le site`);

  await clickText('button', 'Retirer du site', drawer);
  await confirmModal('Retirer');
  await until(() => psql(`select status from listings where id = ${q(id)}`) === 'draft', 'retrait');
  await until(async () => !(await siteHas(publicPath(slug), newTitle)), 'retirée du site', 240);
  ok(`${rubric} : retirée du site`);

  await clickText('button', 'Mettre à la corbeille', drawer);
  await confirmModal('Mettre à la corbeille');
  await until(() => psql(`select count(*) from content_trash where target_id = ${q(id)}`) === '1', 'corbeille');
  ok(`${rubric} : mise à la corbeille`);

  // Restauration depuis la Corbeille commune
  await page.goto(ADMIN + '/corbeille', { waitUntil: 'domcontentloaded' });
  await waitText(newTitle);
  await shot(`${rubric}-3-corbeille`);
  await (await page.waitForSelector(`[data-testid="trash-restore-${id}"]`)).click();
  await until(() => psql(`select count(*) from content_trash where target_id = ${q(id)}`) === '0', 'restauration');
  if (psql(`select status from listings where id = ${q(id)}`) !== 'draft') throw new Error(`${rubric} : statut restauré inattendu`);
  ok(`${rubric} : restaurée`);

  // Historique visible dans la fiche
  await page.goto(ADMIN + adminPath, { waitUntil: 'domcontentloaded' });
  if (tabName) await pageTab(tabName);
  await clickText('a', newTitle);
  await historyHas(['Créé par l’équipe', 'Modifié par l’équipe', 'Publié par l’équipe', 'Retiré du site', 'Mis à la corbeille', 'Restauré']);
  await shot(`${rubric}-4-historique`);
  await page.keyboard.press('Escape');
  ok(`${rubric} : historique complet`);
  return id;
}

let failed = false;
try {
  await login();

  if (want('immo')) {
    const title = `Plateau médical E2E ${tag} à Maârif`;
    await listingFlow({
      rubric: 'immo',
      adminPath: '/immo',
      title,
      needsPhoto: true,
      publicPath: (s) => `/immo/annonce/${s}`,
      fill: async () => {
        await choose('Transaction', 'Location');
        await choose('Type de bien', 'Plateau médical');
        await typeIn('Titre', title);
        await typeIn('Description', 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche du tramway.');
        await typeIn('Ville', 'Casablanca');
        await typeIn('Prix (MAD)', '15000');
        await choose('Unité du prix', 'par mois');
        await typeIn('Surface (m²)', '110');
        await clickText('.ant-drawer-open .ant-collapse-header', 'Saisie manuelle');
        await typeIn('Latitude', '33.587');
        await typeIn('Longitude', '-7.632');
        await clickText('.ant-drawer-open label', 'Position vérifiée');
      },
    });
    done('immo');
  }

  if (want('transfer')) {
    const title = `Cabinet à céder E2E ${tag} Rabat`;
    await listingFlow({
      rubric: 'transfer',
      adminPath: '/transfer',
      tabName: 'Annonces',
      title,
      needsPhoto: true,
      publicPath: (s) => `/transfer/annonce/${s}`,
      fill: async () => {
        await choose('Type d’opération', 'Cession totale');
        await choose('Type de cabinet', 'Omnipratique');
        await typeIn('Titre', title);
        await typeIn('Description', 'Cabinet ouvert depuis quinze ans, deux fauteuils, patientèle fidèle, accompagnement de six mois par le cédant.');
        await typeIn('Ville', 'Rabat');
        await typeIn('Prix demandé (MAD)', '850000');
      },
    });
    done('transfer');
  }

  if (want('career')) {
    const title = `Stage assistante dentaire E2E ${tag}`;
    await listingFlow({
      rubric: 'career',
      adminPath: '/career',
      tabName: 'Stages et premiers emplois',
      title,
      needsPhoto: false,
      publicPath: (s) => `/career/${s}`,
      fill: async () => {
        await choose('Contrat', 'Stage');
        await choose('Métier', 'Assistant(e) dentaire');
        await typeIn('Titre', title);
        await typeIn('Description', 'Cabinet moderne à Maârif accueille une stagiaire assistante dentaire : accueil, aide au fauteuil, stérilisation et rendez-vous. Encadrement assuré.');
        await typeIn('Ville', 'Casablanca');
        await choose('Niveau', 'Étudiant(e) / stage');
        await choose('Temps de travail', 'Temps plein');
      },
    });
    // Le stage apparaît dans la vue Campus
    done('career');
  }

  if (want('academy')) {
    const title = `Endodontie pratique E2E ${tag}`;
    await page.goto(ADMIN + '/academy', { waitUntil: 'domcontentloaded' });
    await clickText('button', 'Nouvelle formation');
    await waitText('Organisme de formation');
    await choose('Organisme de formation', `Institut Atlas E2E ${tag}`, `Atlas E2E ${tag}`);
    await typeIn('Titre', title);
    await typeIn('Résumé', 'Une journée de travaux pratiques en endodontie mécanisée.');
    await typeIn('Programme détaillé', 'Programme : diagnostic, mise en forme canalaire mécanisée, irrigation, obturation, cas cliniques et travaux pratiques sur dents extraites.');
    await choose('Thème', 'Endodontie');
    await choose('Public', 'Chirurgiens-dentistes');
    await submitAndWait('button', 'Créer en brouillon', drawer, 'Sessions (0)');
    const id = psql(`select id from academy_courses where title = ${q(title)}`);
    if (psql(`select organization_id from academy_courses where id = ${q(id)}`) !== trainer.orgId) throw new Error('academy : organisme inattendu');
    ok('academy : formation créée au nom de l’organisme');
    await typeIn('Formateurs', 'Dr Exemple Formateur');
    await clickText('button', 'Enregistrer', drawer);
    await until(() => psql(`select trainers from academy_courses where id = ${q(id)}`) === 'Dr Exemple Formateur', 'modification');
    ok('academy : modifiée');
    await tab('Sessions');
    await clickText('button', 'Nouvelle session');
    const start = new Date(Date.now() + 30 * 86400_000);
    const fmt = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} 09:00`;
    const end = new Date(start.getTime());
    for (const [label, d] of [['Début', start], ['Fin', end]]) {
      const item = await formItem(label);
      const input = await item.$('input');
      await input.click();
      await input.type(label === 'Fin' ? fmt(d).replace('09:00', '17:00') : fmt(d));
      await page.keyboard.press('Enter');
      await sleep(200);
    }
    await typeIn('Ville (présentiel)', 'Casablanca');
    await typeIn('Prix (MAD)', '1800');
    await typeIn('Places', '12');
    await shot('academy-session-avant');
    await confirmModal('Enregistrer');
    await sleep(2500);
    await shot('academy-session-apres');
    try {
      await until(() => psql(`select count(*) from academy_sessions where course_id = ${q(id)}`) === '1', 'session créée', 60);
    } catch (e) {
      const errs = await page.evaluate(() => [...document.querySelectorAll('.ant-form-item-explain-error, .ant-message-notice')].map((x) => x.textContent.trim()).filter(Boolean));
      throw new Error(`${e.message} : ${errs.join(' | ') || 'aucune erreur visible'}`);
    }
    ok('academy : session ajoutée');
    await tab('Publication');
    await clickText('button', 'Publier', drawer);
    await until(() => psql(`select status from academy_courses where id = ${q(id)}`) === 'published', 'publication');
    const slug = psql(`select slug from academy_courses where id = ${q(id)}`);
    await until(() => siteHas(`/academy/${slug}`, title), 'visible sur le site', 240);
    ok('academy : publiée et visible sur le site');
    await clickText('button', 'Retirer du site', drawer);
    await confirmModal('Retirer');
    await until(() => psql(`select status from academy_courses where id = ${q(id)}`) === 'draft', 'retrait');
    await until(async () => !(await siteHas(`/academy/${slug}`, title)), 'retirée du site', 240);
    ok('academy : retirée du site');
    await clickText('button', 'Mettre à la corbeille', drawer);
    await confirmModal('Mettre à la corbeille');
    await until(() => psql(`select count(*) from content_trash where target_id = ${q(id)}`) === '1', 'corbeille');
    await clickText('button', 'Restaurer', drawer);
    await until(() => psql(`select count(*) from content_trash where target_id = ${q(id)}`) === '0', 'restauration');
    ok('academy : corbeille puis restauration depuis la fiche');
    await historyHas(['Créée par l’équipe', 'Modifiée par l’équipe', 'Mis à la corbeille', 'Restauré']);
    await shot('academy-historique');
    await page.keyboard.press('Escape');
    done('academy');
  }

  if (want('lab')) {
    // Fiche d'un laboratoire modifiée et publiée par l'équipe (présentation, travaux, photo), visible sur le site
    const labName = `Laboratoire Rif E2E ${tag}`;
    await page.goto(ADMIN + '/lab', { waitUntil: 'domcontentloaded' });
    await pageTab('Fiches (modifier)');
    const search = (await page.waitForFunction(() => [...document.querySelectorAll('input[placeholder="Nom du laboratoire"]')].find((x) => x.offsetParent !== null) ?? null)).asElement();
    await search.type(`Rif E2E ${tag}`);
    await page.keyboard.press('Enter');
    await clickText('a', labName);
    await waitText('Présentation');
    await typeIn('Présentation', 'Laboratoire de prothèse fixe et amovible à Casablanca : céramique, zircone, CFAO, livraison en 5 jours.');
    await choose('Travaux réalisés', 'Couronne');
    await page.evaluate(() => {
      const item = [...document.querySelectorAll('.ant-drawer-body .ant-form-item')].find((x) => x.textContent.includes('Fiche publiée'));
      const sw = item?.querySelector('button[role=switch]');
      if (sw && sw.getAttribute('aria-checked') !== 'true') sw.click();
    });
    await clickText('button', 'Enregistrer', drawer);
    await until(() => psql(`select published from lab_profiles where organization_id = ${q(labOwner.orgId)}`) === 't', 'fiche publiée');
    ok('lab : fiche modifiée et publiée par l’équipe');
    await tab('Photos');
    const input = await page.waitForSelector('.ant-drawer-open input[type=file]');
    await input.uploadFile(photo);
    await until(() => Number(psql(`select count(*) from lab_profile_photos where organization_id = ${q(labOwner.orgId)}`)) === 1, 'photo du laboratoire');
    ok('lab : photo ajoutée');
    const slug = psql(`select slug from lab_profiles where organization_id = ${q(labOwner.orgId)}`);
    await until(() => siteHas(`/lab/${slug}`, labName), 'fiche visible sur le site', 240);
    ok('lab : fiche visible sur le site');
    await tab('Historique');
    await waitText('Fiche enregistrée', 30000);
    await page.keyboard.press('Escape');
    done('lab');
  }

  if (want('corbeille')) {
    // Deux offres d'emploi au nom du praticien, actions groupées, export CSV, suppression définitive (super admin)
    const titles = [`Offre ${tag} groupée A (E2E)`, `Offre ${tag} groupée B (E2E)`];
    for (const t of titles) {
      psql(
        `insert into listings (rubric, transaction, category, title, slug, description, city, owner_id, status, details) values ('career', 'cdi', 'secretary', ${q(t)}, ${q('grp-' + tag + '-' + Math.random().toString(36).slice(2, 8))}, 'Cabinet à Rabat recherche secrétaire médicale en CDI, accueil et gestion des rendez-vous, expérience appréciée.', 'Rabat', ${q(practitioner.id)}, 'draft', '{"experienceLevel":"experienced","schedule":"full_time"}')`,
      );
    }
    await page.goto(ADMIN + '/career', { waitUntil: 'domcontentloaded' });
    await waitText(titles[0]);
    const search = await page.waitForSelector('[data-testid="listing-search"] input');
    await search.type(`Offre ${tag} groupée`);
    await page.keyboard.press('Enter');
    await until(async () => (await page.$$eval('.ant-table-tbody tr.ant-table-row', (rows) => rows.length)) === 2, 'filtre de recherche', 60);
    await page.$$eval('.ant-table-tbody tr.ant-table-row .ant-checkbox-input', (els) => els.forEach((e) => e.click()));
    await clickText('[data-testid="bulk-bar"] button', 'Publier');
    await confirmModal('Publier');
    await until(() => psql(`select count(*) from listings where title like ${q('Offre ' + tag + ' groupée %')} and status = 'published'`) === '2', 'publication groupée');
    ok('actions groupées : 2 offres publiées');
    rmSync(DL, { recursive: true, force: true });
    mkdirSync(DL, { recursive: true });
    // Machine chargée : le clic peut tomber pendant la fermeture de la confirmation → jusqu'à 3 essais
    for (let i = 0; i < 3 && !readdirSync(DL).some((f) => f.endsWith('.csv')); i++) {
      await sleep(1000);
      await clickText('button', 'Exporter (CSV)');
      await until(() => readdirSync(DL).some((f) => f.endsWith('.csv')), 'fichier CSV téléchargé', 40).catch(() => undefined);
    }
    await until(() => readdirSync(DL).some((f) => f.endsWith('.csv')), 'fichier CSV téléchargé', 10);
    const csv = readFileSync(path.join(DL, readdirSync(DL).find((f) => f.endsWith('.csv'))), 'utf8');
    if (!csv.includes(titles[0]) || !csv.includes('Email annonceur')) throw new Error('CSV incomplet');
    ok('export CSV téléchargé (filtres appliqués)');
    await sleep(500);
    await page.$$eval('.ant-table-tbody tr.ant-table-row .ant-checkbox-input', (els) => els.forEach((e) => e.checked || e.click()));
    await clickText('[data-testid="bulk-bar"] button', 'Mettre à la corbeille');
    await confirmModal('Mettre à la corbeille');
    await until(() => psql(`select count(*) from content_trash t join listings l on l.id = t.target_id where l.title like ${q('Offre ' + tag + ' groupée %')}`) === '2', 'corbeille groupée');
    ok('actions groupées : 2 offres à la corbeille');
    const idA = psql(`select id from listings where title = ${q(titles[0])}`);
    await page.goto(ADMIN + '/corbeille', { waitUntil: 'domcontentloaded' });
    await waitText(titles[0]);
    await (await page.waitForSelector(`[data-testid="trash-purge-${idA}"]`)).click();
    await confirmModal('Supprimer définitivement');
    await until(() => psql(`select count(*) from listings where id = ${q(idA)}`) === '0', 'suppression définitive');
    if (psql(`select count(*) from audit_logs where target_id = ${q(idA)} and action = 'listing.purged'`) !== '1') throw new Error('purge non journalisée');
    await shot('corbeille-purge');
    ok('Corbeille : suppression définitive par le super admin (journalisée)');
    done('corbeille');
  }


  /** Téléchargement d'un export : vide le dossier, clique, renvoie le contenu du CSV reçu. */
  const exportCsv = async (selector) => {
    rmSync(DL, { recursive: true, force: true });
    mkdirSync(DL, { recursive: true });
    await clickSel(selector);
    await until(() => readdirSync(DL).some((f) => f.endsWith('.csv')), `CSV ${selector}`, 60);
    await sleep(300);
    return readFileSync(path.join(DL, readdirSync(DL).find((f) => f.endsWith('.csv'))), 'utf8');
  };
  /** Champ « tags » (villes) : saisie puis Entrée. */
  const typeTag = async (label, value) => {
    const item = await formItem(label);
    await (await item.$('.ant-select')).click();
    await page.keyboard.type(value);
    await page.keyboard.press('Enter');
    await sleep(200);
  };

  if (want('pros')) {
    // Fiche Aménagement créée au nom d'un compte (structure créée), photo, publication visible, corbeille, restauration, historique
    const orgName = `Atelier Concept E2E ${tag}`;
    const meta = await (await fetch(`${process.env.API}/api/pros/meta`)).json();
    const serviceLabel = Object.values(meta.designServices)[0];
    await page.goto(ADMIN + '/design-build', { waitUntil: 'domcontentloaded' });
    await pageTab('Fiches (gérer)');
    await clickText('button', 'Nouvelle fiche');
    await waitText('Compte du professionnel');
    await choose('Compte du professionnel', proOwner.email, proOwner.email);
    await typeIn('Nom de la structure', orgName);
    await typeIn('Accroche', 'Conception de cabinets dentaires ergonomiques clés en main');
    await typeIn('Présentation', 'Plans, ergonomie des postes, circuits de stérilisation et suivi de chantier pour cabinets dentaires au Maroc.');
    await choose('Services et corps de métier', serviceLabel);
    await typeTag('Villes desservies', 'Casablanca');
    await shot('pros-1-creation');
    await submitAndWait('button', 'Créer en brouillon', drawer, 'Photos (0)');
    const id = psql(`select p.id from pro_profiles p join organizations o on o.id = p.organization_id where o.name = ${q(orgName)}`);
    if (!id) throw new Error('pros : fiche non créée');
    if (psql(`select m.user_id from memberships m join pro_profiles p on p.organization_id = m.organization_id where p.id = ${q(id)} and m.role = 'owner'`) !== proOwner.id) throw new Error('pros : propriétaire inattendu');
    ok('pros : fiche créée au nom du compte (structure créée)');
    await typeIn('Accroche', 'Conception de cabinets dentaires ergonomiques et lumineux');
    await clickText('button', 'Enregistrer', drawer);
    await until(() => psql(`select headline from pro_profiles where id = ${q(id)}`) === 'Conception de cabinets dentaires ergonomiques et lumineux', 'fiche modifiée');
    ok('pros : modifiée');
    await tab('Photos');
    const input = await page.waitForSelector('.ant-drawer-open input[type=file]');
    await input.uploadFile(photo);
    await until(() => Number(psql(`select count(*) from pro_photos where profile_id = ${q(id)}`)) === 1, 'photo du portfolio');
    ok('pros : photo ajoutée');
    await tab('Publication');
    await clickText('button', 'Publier', drawer);
    await until(() => psql(`select status from pro_profiles where id = ${q(id)}`) === 'published', 'publication');
    const slug = psql(`select slug from pro_profiles where id = ${q(id)}`);
    await until(() => siteHas(`/design/pro/${slug}`, orgName), 'fiche visible sur le site', 240);
    await shot('pros-2-publiee');
    ok('pros : publiée et visible sur le site');
    await clickText('button', 'Mettre à la corbeille', drawer);
    await confirmModal('Mettre à la corbeille');
    await until(() => psql(`select count(*) from content_trash where target_id = ${q(id)}`) === '1', 'corbeille');
    await until(async () => !(await siteHas(`/design/pro/${slug}`, orgName)), 'retirée du site', 240);
    ok('pros : corbeille, retirée de l’annuaire');
    await clickText('button', 'Restaurer', drawer);
    await until(() => psql(`select status from pro_profiles where id = ${q(id)}`) === 'published', 'restauration');
    ok('pros : restaurée');
    await historyHas(['Créé par l’équipe', 'Modifié par l’équipe', 'Photos ajoutées', 'Mis à la corbeille', 'Restauré']);
    await shot('pros-3-historique');
    await page.keyboard.press('Escape');
    done('pros');
  }

  if (want('comptes')) {
    const email = `e2e.invite.${stamp}@wisal.test`;
    await page.goto(ADMIN + '/utilisateurs', { waitUntil: 'domcontentloaded' });
    await clickText('button', 'Nouveau compte');
    await waitText('Le client choisit lui-même son mot de passe');
    await choose('Type de compte', 'Candidat');
    await typeIn('Prénom', 'Salma');
    await typeIn('Nom', `Invitée ${tag}`);
    await typeIn('Email', email);
    await typeIn('Téléphone', '0612345670');
    await shot('comptes-1-creation');
    await submitAndWait('button', 'Créer le compte', drawer, 'Structures (0)');
    const uid = psql(`select id from users where email = ${q(email)}`);
    if (!uid) throw new Error('comptes : compte non créé');
    if (psql(`select count(*) from audit_logs where target_id = ${q(uid)} and action = 'user.invited_by_staff'`) !== '1') throw new Error('comptes : invitation non envoyée');
    ok('comptes : compte créé au nom du client, invitation envoyée');
    await typeIn('Téléphone', '0698765430');
    await clickText('button', 'Enregistrer', drawer);
    await until(() => psql(`select phone from users where id = ${q(uid)}`) === '+212698765430', 'téléphone modifié');
    ok('comptes : coordonnées modifiées');
    await tab('Accès');
    await clickText('button', 'Désactiver', drawer);
    await confirmModal('Désactiver');
    await until(() => psql(`select status from users where id = ${q(uid)}`) === 'disabled', 'désactivation');
    await clickText('button', 'Réactiver', drawer);
    await until(() => psql(`select status from users where id = ${q(uid)}`) === 'active', 'réactivation');
    ok('comptes : désactivé puis réactivé');
    await historyHas(['Invitation envoyée', 'Modifié par l’équipe', 'Compte désactivé', 'Compte réactivé']);
    await shot('comptes-2-historique');
    await page.keyboard.press('Escape');
    // Structure : ville modifiée
    await sleep(800);
    await page.waitForFunction(() => {
      const t = [...document.querySelectorAll('.ant-tabs-tab')].find((x) => x.offsetParent !== null && x.textContent.trim() === 'Structures');
      if (!t) return false;
      if (t.classList.contains('ant-tabs-tab-active')) return true;
      (t.querySelector('[role=tab]') ?? t).click();
      return false;
    }, { polling: 500, timeout: 60000 });
    const search = await page.waitForSelector('input[data-testid="org-search"], [data-testid="org-search"] input', { visible: true });
    await search.type(`Sourire E2E ${tag}`);
    await page.keyboard.press('Enter');
    await page.waitForFunction((t) => {
      const a = [...document.querySelectorAll('.ant-table-tbody a')].find((x) => x.offsetParent !== null && x.textContent.trim() === t);
      if (!a) return false;
      a.click();
      return true;
    }, { timeout: 60000, polling: 500 }, `Cabinet Sourire E2E ${tag}`);
    await waitText('Membres (1)');
    await typeIn('Ville', 'Rabat');
    await clickText('button', 'Enregistrer', drawer);
    await until(() => psql(`select city from organizations where id = ${q(practitioner.orgId)}`) === 'Rabat', 'structure modifiée');
    await shot('comptes-3-structure');
    await page.keyboard.press('Escape');
    ok('comptes : structure modifiée');
    done('comptes');
  }

  if (want('catalogue')) {
    // Revente au nom d'un praticien (2 photos → vérification), corbeille et restauration ; produit Fournitures à la corbeille
    const name = `Autoclave classe B E2E ${tag}`;
    const catName = psql(`select name from equip_categories where parent_id is not null and active order by position limit 1`);
    await page.goto(ADMIN + '/equip/produits', { waitUntil: 'domcontentloaded' });
    await clickSel('[data-testid="new-resale"]');
    await waitText('Praticien vendeur');
    await choose('Praticien vendeur', practitioner.email, practitioner.email);
    await choose('Catégorie', catName, catName);
    await typeIn('Matériel', name);
    await typeIn('Description', 'Autoclave entretenu chaque année, carnet de maintenance disponible, vendu pour cause de déménagement du cabinet.');
    await choose('État', 'Occasion');
    await typeIn('Prix (MAD)', '22000');
    const files = await page.waitForSelector('.ant-modal-wrap input[type=file]');
    await files.uploadFile(photo, photo);
    await sleep(800);
    await shot('catalogue-1-revente');
    await clickText('.ant-modal button', 'Créer');
    await until(() => psql(`select status from products where name = ${q(name)}`) === 'pending_review', 'revente en vérification', 120);
    const pid = psql(`select id from products where name = ${q(name)}`);
    if (psql(`select seller_id from products where id = ${q(pid)}`) !== practitioner.id) throw new Error('catalogue : vendeur inattendu');
    ok('catalogue : revente créée au nom du praticien et envoyée en vérification');
    await page.goto(ADMIN + '/equip/produits', { waitUntil: 'domcontentloaded' });
    await clickSel(`[data-testid="trash-${pid}"]`);
    await confirmModal('Mettre à la corbeille');
    await until(() => psql(`select status from products where id = ${q(pid)}`) === 'archived', 'produit à la corbeille');
    await segment('Corbeille');
    await clickSel(`[data-testid="restore-${pid}"]`);
    await until(() => psql(`select status from products where id = ${q(pid)}`) === 'pending_review', 'produit restauré');
    ok('catalogue : Équipement — corbeille puis restauration au statut d’origine');
    const sname = `Gants nitrile E2E ${tag}`;
    const sid = psql(`insert into supply_products (slug, name, status) values (${q('gants-' + tag)}, ${q(sname)}, 'active') returning id`).split('\n')[0];
    await page.goto(ADMIN + '/supply/produits', { waitUntil: 'domcontentloaded' });
    await clickText('a', sname);
    await clickSel('[data-testid="supply-trash"]');
    await confirmModal('Mettre à la corbeille');
    await until(() => psql(`select count(*) from content_trash where target_id = ${q(sid)}`) === '1', 'produit Fournitures à la corbeille');
    await segment('Corbeille');
    await clickSel(`[data-testid="supply-restore-${sid}"]`);
    await until(() => psql(`select status from supply_products where id = ${q(sid)}`) === 'active', 'produit Fournitures restauré');
    await shot('catalogue-2-fournitures');
    ok('catalogue : Fournitures — corbeille au lieu de la suppression définitive, restauration');
    done('catalogue');
  }

  if (want('campus')) {
    const title = `Forum des métiers dentaires E2E ${tag}`;
    const eid = psql(`insert into campus_events (slug, title, kind, description, city, starts_at, status) values (${q('forum-' + tag)}, ${q(title)}, 'fair', 'Rencontres entre étudiants et cabinets recruteurs.', 'Rabat', now() + interval '20 days', 'published') returning id`).split('\n')[0];
    await page.goto(ADMIN + '/career', { waitUntil: 'domcontentloaded' });
    await pageTab('Événements Campus');
    await clickSel(`[data-testid="event-trash-${eid}"]`);
    await confirmModal('Mettre à la corbeille');
    await until(() => psql(`select status from campus_events where id = ${q(eid)}`) === 'archived', 'événement à la corbeille');
    if (psql(`select count(*) from content_trash where target_id = ${q(eid)}`) !== '1') throw new Error('campus : pas dans la corbeille');
    ok('campus : événement à la corbeille (plus de suppression définitive)');
    await clickSel(`[data-testid="event-restore-${eid}"]`);
    await until(() => psql(`select status from campus_events where id = ${q(eid)}`) === 'published', 'événement restauré');
    await shot('campus-restaure');
    ok('campus : restauré');
    done('campus');
  }

  if (want('exports')) {
    // CRM : export filtré puis action groupée (attribution) sur une sélection
    await page.goto(ADMIN + '/crm/liste', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ant-table-tbody tr.ant-table-row');
    const leads = await exportCsv('[data-testid="export-leads"]');
    if (!leads.includes('Référence') || leads.split('\n').length < 3) throw new Error('export CRM vide');
    ok('exports : CRM (filtres appliqués)');
    const ref1 = await page.$eval('.ant-table-tbody tr.ant-table-row', (r) => r.textContent);
    await page.$eval('.ant-table-tbody tr.ant-table-row .ant-checkbox-input', (e) => e.click());
    const sel = await exportCsv('[data-testid="export-leads"]');
    if (sel.trim().split('\n').length !== 2) throw new Error('export de la sélection CRM : une ligne attendue');
    ok('exports : CRM (lignes cochées)');
    const leadRef = sel.trim().split('\n')[1].split(';')[0];
    await page.evaluate(() => {
      const s = document.querySelector('[data-testid="bulk-bar"] .ant-select');
      s?.querySelector('.ant-select-selector, .ant-select-content')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    await page.waitForFunction(() => {
      const o = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find((x) => x.offsetParent !== null && x.textContent.includes('Personne'));
      if (!o) return false;
      o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      o.click();
      return true;
    });
    await (await page.waitForSelector('[data-testid="bulk-assign"]:not([disabled])')).click();
    await confirmModal('Attribuer');
    await until(() => psql(`select assignee_id is null from leads where reference = ${q(leadRef)}`) === 't', 'attribution groupée');
    await shot('exports-1-crm');
    ok(`exports : action groupée CRM (${ref1 ? 'lead désattribué' : ''})`);
    for (const [url, tabName, sel2, header] of [
      ['/supply/commandes', null, '[data-testid="export-orders"]', 'Commande'],
      ['/academy', 'Inscriptions', '[data-testid="export-registrations"]', 'Formation'],
      ['/career', 'Candidatures', '[data-testid="export-applications"]', 'Offre'],
      ['/paiements', null, '[data-testid="export-payments"]', 'Référence'],
    ]) {
      await page.goto(ADMIN + url, { waitUntil: 'domcontentloaded' });
      if (tabName) await pageTab(tabName);
      const csv = await exportCsv(sel2);
      if (!csv.split('\n')[0].includes(header)) throw new Error(`export ${url} : en-tête inattendu`);
      ok(`exports : ${url}${tabName ? ` › ${tabName}` : ''}`);
    }
    if (Number(psql(`select count(*) from audit_logs where action like '%.exported' and created_at > now() - interval '30 minutes'`)) < 6) throw new Error('exports non journalisés');
    done('exports');
  }

  if (want('journal')) {
    await page.goto(ADMIN + '/audit', { waitUntil: 'domcontentloaded' });
    await waitText('Journal de l’équipe');
    await waitText('user.updated_by_staff');
    const headers = await page.$$eval('.ant-tabs-tabpane-active .ant-table-thead th', (ths) => ths.map((t) => t.textContent.trim()));
    if (headers.includes('IP')) throw new Error('journal : colonne IP visible');
    const text = await page.evaluate(() => document.querySelector('.ant-tabs-tabpane-active')?.textContent ?? '');
    if (/auth\.login/.test(text)) throw new Error('journal : action de sécurité visible');
    await shot('journal');
    ok('journal : actions de l’équipe, sans IP ni actions de sécurité');
    done('journal');
  }

  if (want('carte')) {
    // Fiche d'annonce : épingle posée sur la carte Wisal (tuiles synthétiques), confirmation obligatoire, position enregistrée
    const title = `Local carte E2E ${tag} Maârif`;
    psql(
      `insert into listings (rubric, transaction, category, title, slug, description, city, owner_id, organization_id, status, price, price_unit, surface_m2, details) values ('immo', 'rent', 'medical_floor', ${q(title)}, ${q('carte-' + tag)}, 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche du tramway.', 'Casablanca', ${q(practitioner.id)}, ${q(practitioner.orgId)}, 'draft', 14000, 'month', 100, '{}')`,
    );
    const lid = psql(`select id from listings where title = ${q(title)}`);
    await page.goto(ADMIN + '/immo', { waitUntil: 'domcontentloaded' });
    const search = await page.waitForSelector('[data-testid="listing-search"] input', { visible: true });
    await search.type(`carte E2E ${tag}`);
    await page.keyboard.press('Enter');
    await clickText('a', title);
    await page.waitForSelector('[data-testid="location-picker"] [data-map-status="ready"]', { timeout: 120000 });
    const mapEl = await page.$('[data-testid="location-picker"] [data-map-status="ready"]');
    await mapEl.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await sleep(2000);
    const box = await mapEl.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await sleep(80);
    await page.mouse.up();
    await page.waitForSelector('[data-testid="pin-pending"]');
    // Sans confirmation : rien n'est enregistré
    await clickText('button', 'Enregistrer', drawer);
    await sleep(2000);
    if (psql(`select lat is null from listings where id = ${q(lid)}`) !== 't') throw new Error('carte : position enregistrée sans confirmation');
    // La fiche rechargée a oublié l'épingle non confirmée : on la repose puis on confirme
    const map2 = await page.waitForSelector('[data-testid="location-picker"] [data-map-status="ready"]', { timeout: 120000 });
    await map2.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await sleep(2000);
    const box2 = await map2.boundingBox();
    await page.mouse.move(box2.x + box2.width / 2 + 20, box2.y + box2.height / 2);
    await page.mouse.down();
    await sleep(80);
    await page.mouse.up();
    await page.waitForSelector('[data-testid="pin-pending"]');
    await (await page.waitForSelector('[data-testid="pin-confirm"]:not([disabled])')).click();
    await page.waitForSelector('[data-testid="pin-confirmed"]');
    await shot('carte-1-epingle');
    await clickText('button', 'Enregistrer', drawer);
    await until(() => psql(`select location_source from listings where id = ${q(lid)}`) === 'pin_confirmed', 'position confirmée enregistrée');
    if (psql(`select place_id is null from listings where id = ${q(lid)}`) !== 't') throw new Error('carte : place_id inattendu');
    ok('carte : épingle posée sur la carte Wisal, confirmée, enregistrée (pin_confirmed)');
    await page.keyboard.press('Escape');
    done('carte');
  }

  const fatal = errors.filter((e) => !/ResizeObserver|hydrat/i.test(e));
  if (fatal.length) throw new Error(`erreurs JavaScript : ${fatal.join(' | ')}`);
} catch (e) {
  failed = true;
  console.error('✘', e.message);
  if (consoleLines.length) console.error('console :', consoleLines.slice(-8).join(' || '));
  if (errors.length) console.error('pageerror :', errors.slice(-5).join(' || '));
  await shot(`echec-${tag}`).catch(() => undefined);
} finally {
  await browser.close();
}
if (failed) process.exit(1);
console.log('E2E_ADMIN_CRUD_OK');
