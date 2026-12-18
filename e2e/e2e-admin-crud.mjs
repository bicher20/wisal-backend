// Parcours ADMIN-CRUD (navigateur réel) : un membre de l'équipe (super admin, TOTP) gère chaque rubrique de A à Z
// sans code — crée un contenu au nom d'un utilisateur ou d'un organisme, le modifie (photo comprise), le publie,
// le voit sur le site, le retire, le met à la corbeille, le restaure, et vérifie l'historique (journal avant/après).
// Puis : actions groupées, export CSV, suppression définitive depuis la Corbeille.
// Résultat par rubrique dans $E2E_STATE/admin-crud-result.json (lu par les gates) ; jeton E2E_ADMIN_CRUD_OK en fin.
// Usage : set -a; . ./e2e.env; set +a; node e2e-admin-crud.mjs [immo transfer career academy corbeille]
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
ok('comptes clients (praticien + organisme de formation)');

const sharpPkg = createRequire(path.join(BACKEND, 'package.json'))('sharp');
const photo = path.join(SHOTS, `photo-${tag}.jpg`);
await sharpPkg({ create: { width: 1200, height: 800, channels: 3, background: { r: 120, g: 160, b: 200 } } }).jpeg().toFile(photo);

// ------------------------------------------------------------------ Navigateur
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, timeout: 180000, protocolTimeout: 600000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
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
        const it = items.find((x) => x.querySelector('label')?.textContent?.trim() === label);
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
  if (tabName) await clickText('.ant-tabs-tab', tabName);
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
  if (tabName) await clickText('.ant-tabs-tab', tabName);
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
    await clickText('.ant-tabs-tab', 'Fiches (modifier)');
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
    await clickText('button', 'Exporter (CSV)');
    await until(() => readdirSync(DL).some((f) => f.endsWith('.csv')), 'fichier CSV téléchargé', 60);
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
