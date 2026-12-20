// Parcours admin des nouvelles rubriques (navigateur réel) : connexion équipe + TOTP → approuver une formation Academy,
// modérer une offre Career, vérifier un laboratoire, transmettre un projet Design, créer un produit Supply et confirmer
// une commande à la livraison, créer un quartier (GeoJSON collé) ; puis tour des écrans sans erreur JavaScript.
// Variables : API_URL (API d'intégration), ADMIN_URL (admin pointé sur cette API), PGDB (base de cette API), BACKEND_DIR (clone de l'API).
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { totp } from './totp.mjs';
import { API, ADMIN, BACKEND_DIR as BACKEND, CHROME, psql, otpFor, logMark, E2E_DIR } from './e2e-env.mjs';
const SHOTS = '/tmp/shots/admin-rubriques';
mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now();
const tag = stamp.toString(36);
const staffEmail = `e2e.rubriques.${stamp}@wisal.test`;
const ok = (m) => console.log('✔', m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

// Chaque environnement a sa base Redis et son worker : le code est lu dans le journal de CE worker (WORKER_LOG).
const logSizes = logMark;
const codeFor = (email, after) => otpFor(email, { after, timeoutMs: 45000 });
async function until(fn, what, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await sleep(500);
  }
  throw new Error(`en base : ${what}`);
}

/** Client HTTP avec cookies et jeton CSRF (visiteur). */
function client(extra = {}) {
  const jar = new Map();
  let csrf;
  const req = async (path, { method, body } = {}) => {
    method ??= body === undefined ? 'GET' : 'POST';
    if (method !== 'GET' && !csrf) csrf = (await req('/api/auth/csrf')).csrfToken;
    const headers = { Accept: 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...extra };
    if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  return req;
}

// ---------------------------------------------------------------- Données de départ
execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'super_admin'], { cwd: BACKEND, stdio: 'pipe' });
const staffId = psql(`select id from users where email=${q(staffEmail)}`);
ok(`compte équipe super admin créé (${staffEmail})`);

const courseTitle = `Implantologie guidée E2E ${tag}`;
const courseId = psql(
  `insert into academy_courses (slug, created_by_id, title, summary, description, theme, format, status, submitted_at) values (${q('implanto-e2e-' + tag)}, ${q(staffId)}, ${q(courseTitle)}, 'Deux jours de pratique sur modèles.', 'Programme détaillé : planification, guides chirurgicaux, mise en charge immédiate.', 'implantologie', 'in_person', 'pending_review', now()) returning id`,
).split('\n')[0];
ok('formation Academy soumise');

const jobTitle = `Assistant(e) dentaire E2E ${tag}`;
const jobId = psql(
  `insert into listings (rubric, transaction, category, title, slug, description, city, owner_id, status) values ('career', 'offre', 'assistant', ${q(jobTitle)}, ${q('assistant-e2e-' + tag)}, 'Cabinet à Rabat recherche assistant(e) dentaire, CDI, expérience 2 ans.', 'Rabat', ${q(staffId)}, 'pending_review') returning id`,
).split('\n')[0];
ok('offre d’emploi Career en attente de modération');

const labName = `Laboratoire Atlas E2E ${tag}`;
const labId = psql(`insert into organizations (type, name, city) values ('lab', ${q(labName)}, 'Fès') returning id`).split('\n')[0];
ok('laboratoire inscrit (à vérifier)');

const proName = `Atelier Archi Dentaire E2E ${tag}`;
const proOrg = psql(`insert into organizations (type, name, city, verification_status) values ('agency', ${q(proName)}, 'Casablanca', 'approved') returning id`).split('\n')[0];
const proId = psql(
  `insert into pro_profiles (organization_id, slug, rubrics, headline, status, cities, published_at) values (${q(proOrg)}, ${q('archi-e2e-' + tag)}, '{design}', 'Conception de cabinets dentaires clés en main', 'published', '{Casablanca}', now()) returning id`,
).split('\n')[0];
const guest = client();
const project = await guest('/api/projects', {
  body: { rubric: 'design', details: { surfaceM2: 120, chairs: 3, timeline: 'asap', premises: 'found_elsewhere' }, city: 'Casablanca', name: `Dr Test ${tag}`, email: `dr.${tag}@wisal.test`, phone: '0611223344', message: 'Aménagement d’un cabinet de 3 fauteuils (test admin).' },
});
ok(`brief Design reçu (${project.reference})`);

// ---------------------------------------------------------------- Navigateur
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 600000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 950 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
const consoleErrors = new Set();
page.on('console', (m) => m.type() === 'error' && consoleErrors.add(`${new URL(page.url()).pathname} : ${m.text().slice(0, 220)}`));
page.setDefaultTimeout(120000);
page.setDefaultNavigationTimeout(240000);
const waitText = (t, ms = 120000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = async (sel, t, scope) => {
  const done = await page.evaluate(
    (sel, t, scope) => {
      const root = scope ? [...document.querySelectorAll(scope)].filter((x) => x.offsetParent !== null).at(-1) : document;
      const el = [...(root ?? document).querySelectorAll(sel)].find((x) => x.textContent?.trim().includes(t) && x.offsetParent !== null);
      if (el) el.click();
      return !!el;
    },
    sel,
    t,
    scope,
  );
  if (!done) throw new Error(`élément introuvable : ${sel} « ${t} »`);
};
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png` });
const go = async (p, text) => {
  await page.goto(ADMIN + p, { waitUntil: 'domcontentloaded' });
  if (text) await waitText(text);
};
/** Saisie dans un champ du formulaire ouvert (modale ou tiroir), repéré par son libellé visible. */
const fieldFor = async (label) => {
  const handle = await page.waitForFunction(
    (label) => {
      const items = [...document.querySelectorAll('.ant-modal .ant-form-item, .ant-drawer-open .ant-form-item')].filter((x) => x.offsetParent !== null);
      const item = items.find((x) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((x.querySelector('label')?.textContent ?? '').trim()));
      return item?.querySelector('input, textarea') ?? null;
    },
    { timeout: 30000 },
    label,
  );
  return handle.asElement();
};
const typeIn = async (label, value) => {
  const el = await fieldFor(label);
  await el.click({ clickCount: 3 });
  await el.type(String(value));
};

try {
  await go('/academy');
  await page.waitForFunction(() => location.pathname === '/connexion');
  let pos = logSizes();
  await page.waitForSelector('input#email');
  await page.type('input#email', staffEmail);
  await page.type('input#password', 'StaffAudit2026');
  await clickText('button', 'Se connecter');
  await waitText('Code reçu par email');
  await page.type('input#code', await codeFor(staffEmail, pos));
  await clickText('button', 'Valider');
  await page.waitForFunction(() => location.pathname === '/securite');
  // Une seule préparation TOTP par affichage (backlog #30 corrigé) : la clé affichée doit être acceptée du premier coup,
  // y compris en développement (React StrictMode).
  await waitText('Ou saisissez la clé');
  const secret = await page.evaluate(() => document.querySelector('code')?.textContent?.trim());
  await page.type('input#code', totp(secret));
  await clickText('button', 'Activer');
  const r = await page.waitForFunction(() => (document.body.innerText.includes('noté mes codes') ? 'ok' : document.body.innerText.includes('Code invalide') ? 'ko' : null), { timeout: 60000 }).then((h) => h.jsonValue());
  if (r !== 'ok') throw new Error('code TOTP refusé : la clé affichée n’est pas celle attendue par l’API');
  await waitText('noté mes codes');
  await clickText('button', 'noté mes codes');
  await page.waitForFunction(() => location.pathname === '/academy');
  ok('connexion équipe + double authentification (TOTP)');

  // 1. Academy : approuver la formation
  await waitText(courseTitle);
  await clickText('a', courseTitle);
  await waitText('Approuver et publier');
  await shot('academy');
  await clickText('button', 'Approuver et publier');
  await waitText('Formation publiée');
  await until(() => psql(`select status from academy_courses where id=${q(courseId)}`) === 'published', 'formation publiée');
  ok('Academy : formation approuvée et publiée');

  // 2. Career : modérer l'offre d'emploi
  await go('/career', 'Offres d’emploi');
  await waitText(jobTitle);
  await clickText('a', jobTitle);
  await waitText('Approuver et publier');
  await shot('career');
  await clickText('button', 'Approuver et publier');
  await waitText('Annonce publiée');
  await until(() => psql(`select status from listings where id=${q(jobId)}`) === 'published', 'offre publiée');
  ok('Career : offre d’emploi approuvée');

  // 3. Lab : vérifier le laboratoire
  await go('/lab', labName);
  await page.evaluate((name) => {
    const row = [...document.querySelectorAll('tr')].find((r) => r.textContent.includes(name));
    [...row.querySelectorAll('button')].find((b) => b.textContent.includes('Vérifier')).click();
  }, labName);
  await waitText('Décision enregistrée');
  await until(() => psql(`select verification_status from organizations where id=${q(labId)}`) === 'approved', 'laboratoire vérifié');
  await shot('lab');
  ok('Lab : laboratoire vérifié');

  // 4. Design + Build : transmettre le brief au professionnel
  await go('/design-build', project.reference);
  await clickText('a', project.reference);
  await waitText('Transmettre à 0 professionnel');
  await waitText(proName);
  await page.evaluate((name) => {
    const row = [...document.querySelectorAll('.ant-drawer-open tr')].find((r) => r.textContent.includes(name));
    row.querySelector('input[type="checkbox"]').click();
  }, proName);
  await waitText('Transmettre à 1 professionnel');
  await shot('design-forward');
  await clickText('button', 'Transmettre à 1 professionnel');
  await waitText('Demande transmise à 1 professionnel');
  await until(() => psql(`select count(*) from project_forwards f join project_requests r on r.id=f.request_id join leads l on l.id=r.lead_id where l.reference=${q(project.reference)} and f.profile_id=${q(proId)}`) === '1', 'transmission enregistrée');
  ok('Design + Build : projet transmis au professionnel choisi');

  // 5. Supply : créer un produit puis confirmer une commande à la livraison
  const productName = `Gants nitrile E2E ${tag}`;
  const sku = `GANT-${tag}`.toUpperCase().slice(0, 40);
  await go('/supply/produits', 'Nouveau produit');
  await clickText('button', 'Nouveau produit');
  await typeIn('Nom', productName);
  await typeIn('Marque', 'Wisal Pro');
  await (await fieldFor('Statut')).click();
  await page.waitForSelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option');
  await clickText('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', 'En vente');
  await typeIn('Référence (SKU)', sku);
  await typeIn('Libellé', 'Boîte de 100');
  await typeIn('Prix TTC (MAD)', '89.90');
  await typeIn('Stock', '40');
  await shot('supply-new-product');
  await clickText('.ant-modal button', 'Enregistrer');
  await waitText('Produit créé');
  await until(() => psql(`select p.status||':'||v.price_cents||':'||v.stock from supply_products p join supply_variants v on v.product_id=p.id where p.name=${q(productName)}`) === 'active:8990:40', 'produit en vente à 89,90 MAD, stock 40');
  ok('Supply : produit créé (en vente, 89,90 MAD, stock 40)');

  const variantId = psql(`select v.id from supply_variants v join supply_products p on p.id=v.product_id where p.name=${q(productName)}`);
  const cartHeaders = {};
  const shopper = client(cartHeaders);
  const cart = await shopper('/api/supply/cart/items', { body: { variantId, qty: 2 } });
  if (cart.cartToken) cartHeaders['X-Cart-Token'] = cart.cartToken; // jeton de panier visiteur attribué par l'API
  const order = await shopper('/api/supply/checkout', {
    body: { firstName: 'Salma', lastName: `Test${tag}`, email: `salma.${tag}@wisal.test`, phone: '0612345678', address: '12 rue des Orangers', city: 'Meknès', paymentMethod: 'cod', acceptTerms: true },
  });
  const code = order.code ?? order.order?.code;
  if (!code) throw new Error(`commande sans code : ${JSON.stringify(order).slice(0, 200)}`);
  ok(`commande à la livraison passée par un visiteur (${code})`);
  await go('/supply/commandes', code);
  await clickText('a', code);
  await waitText('Confirmer la commande');
  await shot('supply-order');
  await clickText('button', 'Confirmer la commande');
  await until(() => psql(`select status from supply_orders where code=${q(code)}`) === 'confirmed', 'commande confirmée');
  await waitText('Marquer expédiée');
  ok('Supply : commande COD confirmée');

  // 6. Quartiers : créer un quartier en collant un GeoJSON
  const hoodName = `Quartier E2E ${tag}`;
  const city = `Ville E2E ${tag}`;
  const x = -5 - (stamp % 1000) / 100000;
  const y = 33 + (stamp % 997) / 100000;
  const d = 0.004;
  const geo = { type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]].map(([a, b]) => [Number(a.toFixed(6)), Number(b.toFixed(6))])] };
  await go('/quartiers', 'Nouveau quartier');
  await clickText('button', 'Nouveau quartier');
  await typeIn('Ville', city);
  await typeIn('Nom (français)', hoodName);
  const area = '.ant-drawer-open textarea[placeholder^="{"]';
  await page.waitForSelector(area);
  await page.$eval(area, (el) => el.focus());
  await page.keyboard.sendCharacter(JSON.stringify(geo));
  await waitText('5 points');
  await page.waitForSelector('.ant-drawer-open svg path');
  await shot('quartier');
  await clickText('.ant-drawer-open button', 'Enregistrer');
  await waitText('Quartier créé');
  await until(() => psql(`select count(*) from neighborhoods where name_fr=${q(hoodName)} and city=${q(city)}`) === '1', 'quartier créé');
  ok('Quartiers : quartier créé avec aperçu du contour');

  // Tour des nouveaux écrans : aucun plantage
  for (const p of ['/career', '/academy', '/media', '/lab', '/design-build', '/supply/commandes', '/supply/produits', '/supply/categories', '/supply/promotions', '/supply/avis', '/supply/reglages', '/paiements', '/quartiers', '/moderation/annonces']) {
    await go(p);
    await page.waitForFunction(() => document.querySelector('.ant-pro-page-container') && !document.querySelector('.ant-spin-fullscreen'), { timeout: 120000 });
    await sleep(800);
    const crash = await page.evaluate(() => /Application error|Unhandled Runtime Error/.test(document.body.innerText));
    if (crash) throw new Error(`écran en erreur : ${p}`);
    await shot(`tour${p.replaceAll('/', '_')}`);
  }
  ok('tour des 14 écrans sans erreur');
  if (errors.length) throw new Error(`erreurs JavaScript : ${errors.join(' | ')}`);
  ok('aucune erreur JavaScript dans la page');
  if (consoleErrors.size) console.log('ℹ erreurs console (non bloquantes) :\n  ' + [...consoleErrors].join('\n  '));
  console.log('E2E_ADMIN_RUBRIQUES_OK');
} catch (e) {
  await shot('echec').catch(() => {});
  console.error('✘', e.message);
  if (errors.length) console.error('erreurs page :', errors.join(' | '));
  process.exitCode = 1;
} finally {
  await browser.close();
}
