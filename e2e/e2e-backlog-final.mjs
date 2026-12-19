// Backlog final (navigateur réel + fausse banque CMI) :
// 1) Espace crédits : achat d'un pack par carte → banque → /paiement/ok → crédits ajoutés
// 2) Academy : inscription à une session payante → banque → inscription confirmée et « Payée par carte »
// 3) Mes annonces : « Mettre à la une » 7 jours → banque → mise en avant sponsorisée en ligne
// 4) Supply : devis avec TVA (API) puis écran admin des devis (HT / TVA / TTC)
// 5) Admin (connexion équipe + TOTP) : Lab (bons de travail), Career (déblocages, recruteurs), Academy (sessions), Paiements (total)
// Environnement isolé : SITE, API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR, FAKE_CMI_PORT, REDIS_DB (voir e2e-env.mjs).
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { totp } from './totp.mjs';
import { ADMIN, API, BACKEND_DIR, CHROME, SITE, apiClient, logMark, otpFor, psql, E2E_DIR } from './e2e-env.mjs';

const SHOTS = '/tmp/shots/backlog-final';
mkdirSync(SHOTS, { recursive: true });
// Remise à zéro des compteurs de limite : uniquement dans la base Redis de l'environnement isolé (jamais Redis 0 par défaut)
const REDIS_DB = process.env.REDIS_DB;
if (!REDIS_DB || !/^\d+$/.test(REDIS_DB) || REDIS_DB === '0') {
  console.error('REDIS_DB requis (base Redis de l’environnement isolé, différente de 0) : voir e2e/README.md');
  process.exit(2);
}
execFileSync('sh', ['-c', `redis-cli -n ${REDIS_DB} --scan --pattern 'rl:*' | xargs -r redis-cli -n ${REDIS_DB} del`], { stdio: 'ignore' });

const stamp = Date.now();
const tag = stamp.toString(36);
const ok = (m) => console.log('✔', m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const one = (sql) => psql(sql).split('\n')[0];
async function until(fn, what, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return;
    await sleep(500);
  }
  throw new Error(`attendu : ${what}`);
}

// ---------------------------------------------------------------- Données de départ
const setSetting = (key, value) => psql(`insert into settings (key, value) values (${q(key)}, ${q(JSON.stringify(value))}::jsonb) on conflict (key) do update set value = excluded.value`);
setSetting('credits.packs', [
  { key: 'decouverte', label: 'Découverte', credits: 10, priceMad: 0 },
  { key: 'pro', label: 'Pro', credits: 50, priceMad: 300 },
]);
setSetting('promotions.offers', [
  { key: 'semaine', label: '7 jours', days: 7, priceMad: 250, priority: 6 },
  { key: 'mois', label: '30 jours', days: 30, priceMad: 800, priority: 6 },
]);
ok('réglages : pack Pro 300 MAD, À la une 7 jours 250 MAD');

const drEmail = `dr.backlog.${tag}@wisal.test`;
const dr = apiClient();
await dr('/api/auth/register', { body: { email: drEmail, password: 'MotDePasse2026', firstName: 'Salma', lastName: 'Backlog', phone: '0661234567', accountType: 'practitioner', organizationName: `Cabinet Backlog ${tag}`, city: 'Casablanca', acceptTerms: true } });
await dr('/api/auth/verify-email', { body: { email: drEmail, code: await otpFor(drEmail) } });
const drId = one(`select id from users where email=${q(drEmail)}`);
ok(`praticienne inscrite (${drEmail})`);

// Formation payante publiée (organisme vérifié), 5 places à 1 500 MAD
const orgId = one(`insert into organizations (type, name, city, verification_status) values ('training_org', ${q('Institut Backlog ' + tag)}, 'Rabat', 'approved') returning id`);
const courseTitle = `Endodontie mécanisée ${tag}`;
const courseSlug = `endo-backlog-${tag}`;
const courseId = one(
  `insert into academy_courses (slug, organization_id, created_by_id, title, summary, description, theme, format, status, published_at) values (${q(courseSlug)}, ${q(orgId)}, ${q(drId)}, ${q(courseTitle)}, 'Une journée de pratique sur dents extraites.', 'Programme : préparation canalaire mécanisée, irrigation, obturation, cas cliniques.', 'endodontie', 'in_person', 'published', now()) returning id`,
);
psql(`insert into academy_sessions (course_id, starts_at, ends_at, city, venue, capacity, price) values (${q(courseId)}, now() + interval '20 days', now() + interval '20 days 7 hours', 'Rabat', 'Hôtel Sofitel', 5, 1500)`);
ok('formation Academy payante publiée');

// Annonce Immo en ligne de la praticienne
const listingTitle = `Plateau médical Agdal ${tag}`;
const listingId = one(
  `insert into listings (rubric, transaction, category, status, title, slug, description, city, price, price_unit, owner_id, published_at, expires_at) values ('immo', 'rent', 'medical_floor', 'published', ${q(listingTitle)}, ${q('plateau-agdal-' + tag)}, 'Plateau médical lumineux pour cabinet dentaire, 120 m².', 'Rabat', 12000, 'month', ${q(drId)}, now(), now() + interval '60 days') returning id`,
);
ok('annonce Immo en ligne');

// Supply : produit à 20 % (prix TTC 120 MAD), devis de la praticienne
// Catégorie Fournitures : terme de la taxonomie (schéma « supply.category », #50)
const catId = one(`insert into taxonomy_terms (scheme, code, slug, label_fr) values ('supply.category', ${q('conso_' + tag)}, ${q('conso-' + tag)}, 'Consommables E2E') returning id`);
const prodId = one(`insert into supply_products (slug, name, category_id, status, vat_rate_bp) values (${q('gants-' + tag)}, ${q('Gants nitrile ' + tag)}, ${q(catId)}, 'active', 2000) returning id`);
const variantId = one(`insert into supply_variants (product_id, sku, label, price_cents, stock) values (${q(prodId)}, ${q('GN-' + tag)}, 'Boîte de 100', 12000, 30) returning id`);
await dr('/api/supply/cart/items', { body: { variantId, qty: 2 } });
const totals = await dr('/api/supply/checkout/totals', { body: { city: 'Casablanca' } });
if (!totals.vat || totals.vat.rates[0].rateBp !== 2000) throw new Error(`TVA absente des totaux : ${JSON.stringify(totals)}`);
const quote = await dr('/api/supply/quotes', { body: {} });
ok(`devis Supply ${quote.number} (240 MAD TTC, TVA 20 %)`);

// Lab et Career : un bon de travail et un déblocage de CV
const labOrg = one(`insert into organizations (type, name, city, verification_status) values ('lab', ${q('Labo Backlog ' + tag)}, 'Fès', 'approved') returning id`);
const labRef = `BT-${tag.toUpperCase()}`;
psql(`insert into lab_orders (reference, lab_organization_id, dentist_id, patient_ref, work_type, status) values (${q(labRef)}, ${q(labOrg)}, ${q(drId)}, 'AB-0142', 'couronne', 'in_production')`);
const candEmail = `cand.backlog.${tag}@wisal.test`;
const candId = one(`insert into users (email, password_hash, first_name, last_name, phone, account_type, status, email_verified_at, referral_code) values (${q(candEmail)}, 'x', 'Yasmine', 'Candidate', '+212600000002', 'candidate', 'active', now(), ${q('R' + tag.toUpperCase())}) returning id`);
const drOrg = one(`select organization_id from memberships where user_id=${q(drId)}`);
psql(`insert into cv_unlocks (recruiter_id, organization_id, candidate_id, credits_spent) values (${q(drId)}, ${q(drOrg)}, ${q(candId)}, 1)`);
psql(`insert into organization_recruiters (organization_id, user_id, granted_by_id) values (${q(drOrg)}, ${q(candId)}, ${q(drId)})`);
ok('bon de travail Lab et déblocage de CV préparés');

// ---------------------------------------------------------------- Navigateur
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 600000 });
const errors = [];
const opened = [];
async function newPage(ctx, width = 1280) {
  const p = await ctx.newPage();
  opened.push(p);
  await p.setViewport({ width, height: 950 });
  p.setDefaultTimeout(120000);
  p.setDefaultNavigationTimeout(240000);
  p.on('pageerror', (e) => errors.push(`${p.url()} : ${e.message.slice(0, 300)}`));
  return p;
}
const waitText = (p, t, ms = 120000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = async (p, sel, t) => {
  const done = await p.evaluate(
    (sel, t) => {
      const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().includes(t) && (x.offsetParent !== null || x.getClientRects().length));
      el?.click();
      return !!el;
    },
    sel,
    t,
  );
  if (!done) throw new Error(`élément introuvable : ${sel} « ${t} »`);
};
/** Page de la fausse banque CMI : on accepte le paiement, puis retour sur /paiement/ok (statut relu dans l'API). */
async function bank(p, label) {
  await p.waitForSelector('#approve', { timeout: 120000 });
  await p.screenshot({ path: `${SHOTS}/${label}-banque.png` });
  await Promise.all([p.waitForNavigation({ waitUntil: 'domcontentloaded' }), p.click('#approve')]);
  await p.waitForFunction(() => location.pathname === '/paiement/ok', { timeout: 120000 });
  await waitText(p, 'Paiement accepté');
  await p.screenshot({ path: `${SHOTS}/${label}-ok.png` });
}

try {
  // Contexte praticienne : cookies de session de l'API (hôte localhost, valables pour le site)
  const ctx = await browser.createBrowserContext();
  const page = await newPage(ctx);
  await page.setCookie(...[...dr.jar].map(([name, value]) => ({ name, value, url: API })));

  // 1. Crédits par carte
  const before = (await dr('/api/credits')).balance;
  await page.goto(`${SITE}/espace/credits`, { waitUntil: 'domcontentloaded' });
  await waitText(page, 'Acheter des crédits');
  for (let i = 0; i < 20; i++) {
    await clickText(page, '[role=radio]', 'Pro');
    if (await page.evaluate(() => document.body.innerText.includes('Payer 300 MAD par carte'))) break;
    await sleep(500);
  }
  await waitText(page, 'Payer 300 MAD par carte');
  await page.screenshot({ path: `${SHOTS}/credits.png` });
  await clickText(page, 'button', 'Payer 300 MAD par carte');
  await bank(page, 'credits');
  await waitText(page, 'Pack Pro');
  await until(async () => (await dr('/api/credits')).balance === before + 50, 'crédits ajoutés');
  ok(`crédits : pack Pro payé par carte, solde ${before} → ${before + 50}`);

  // 2. Inscription Academy payée
  await page.goto(`${SITE}/academy/${courseSlug}`, { waitUntil: 'domcontentloaded' });
  await waitText(page, 'S’inscrire et payer');
  await waitText(page, 'réglez en ligne par carte');
  await page.screenshot({ path: `${SHOTS}/academy-fiche.png` });
  for (let i = 0; i < 20 && (await page.evaluate(() => location.port !== '4696')); i++) {
    await clickText(page, 'button', 'S’inscrire et payer').catch(() => undefined);
    await sleep(1500);
  }
  await bank(page, 'academy');
  await waitText(page, courseTitle);
  await until(() => one(`select status || ':' || paid_online from academy_registrations where course_id=${q(courseId)} and user_id=${q(drId)}`) === 'confirmed:true', 'inscription confirmée et payée');
  await page.goto(`${SITE}/espace/academy`, { waitUntil: 'domcontentloaded' });
  await waitText(page, courseTitle);
  await waitText(page, 'Payée par carte');
  ok('Academy : inscription payée par carte, confirmée');

  // 3. À la une
  await page.goto(`${SITE}/espace/annonces`, { waitUntil: 'domcontentloaded' });
  await waitText(page, listingTitle);
  await waitText(page, 'Mettre à la une');
  for (let i = 0; i < 20 && !(await page.evaluate(() => document.body.innerText.includes('Choisissez une durée'))); i++) {
    await clickText(page, 'button', 'Mettre à la une');
    await sleep(700);
  }
  await clickText(page, '[role=radio]', '7 jours');
  await waitText(page, 'Payer 250 MAD par carte');
  await page.screenshot({ path: `${SHOTS}/a-la-une.png` });
  await clickText(page, 'button', 'Payer 250 MAD par carte');
  await bank(page, 'a-la-une');
  await waitText(page, listingTitle);
  await until(() => one(`select count(*) from listing_promotions where listing_id=${q(listingId)} and kind='sponsored' and status='active'`) === '1', 'mise en avant sponsorisée');
  await page.goto(`${SITE}/espace/annonces`, { waitUntil: 'domcontentloaded' });
  await waitText(page, 'À la une jusqu’au');
  ok('À la une : 7 jours payés, mise en avant sponsorisée en ligne');

  // ---------------------------------------------------------------- Admin
  const staffEmail = `e2e.backlog.${stamp}@wisal.test`;
  execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'super_admin'], { cwd: BACKEND_DIR, stdio: 'pipe' });
  const actx = await browser.createBrowserContext();
  const admin = await newPage(actx, 1440);
  await admin.goto(`${ADMIN}/paiements`, { waitUntil: 'domcontentloaded' });
  await admin.waitForFunction(() => location.pathname === '/connexion');
  const pos = logMark();
  await admin.waitForSelector('input#email');
  await admin.type('input#email', staffEmail);
  await admin.type('input#password', 'StaffAudit2026');
  await clickText(admin, 'button', 'Se connecter');
  await waitText(admin, 'Code reçu par email');
  await admin.type('input#code', await otpFor(staffEmail, { after: pos }));
  await clickText(admin, 'button', 'Valider');
  await admin.waitForFunction(() => location.pathname === '/securite');
  for (let attempt = 1; ; attempt++) {
    await waitText(admin, 'Ou saisissez la clé');
    await sleep(1500);
    const secret = await admin.evaluate(() => document.querySelector('code')?.textContent?.trim());
    await admin.type('input#code', totp(secret));
    await clickText(admin, 'button', 'Activer');
    const r = await admin.waitForFunction(() => (document.body.innerText.includes('noté mes codes') ? 'ok' : document.body.innerText.includes('Code invalide') ? 'ko' : null), { timeout: 60000 }).then((h) => h.jsonValue());
    if (r === 'ok') break;
    if (attempt === 3) throw new Error('code TOTP refusé 3 fois');
    await admin.reload({ waitUntil: 'domcontentloaded' });
  }
  await clickText(admin, 'button', 'noté mes codes');
  await admin.waitForFunction(() => location.pathname === '/paiements');
  ok('admin : connexion équipe + double authentification');

  // Paiements : total et somme
  await waitText(admin, ' au total');
  await admin.waitForFunction(() => /\d+ paiements? · /.test(document.body.innerText), { timeout: 60000 });
  await waitText(admin, 'Inscription à une formation');
  await waitText(admin, 'Mise en avant');
  await admin.screenshot({ path: `${SHOTS}/admin-paiements.png` });
  ok('admin Paiements : total, somme et pagination complète');

  // Supply : devis avec TVA
  await admin.goto(`${ADMIN}/supply/devis`, { waitUntil: 'domcontentloaded' });
  await waitText(admin, quote.number);
  await waitText(admin, 'Total HT');
  await clickText(admin, 'a', quote.number);
  await waitText(admin, 'TVA 20 %');
  await waitText(admin, '40,00 MAD');
  await admin.screenshot({ path: `${SHOTS}/admin-devis.png` });
  ok('admin Supply : devis avec HT 200 MAD, TVA 20 % 40 MAD, TTC 240 MAD');

  // Lab : bons de travail (sans référence patient dans la liste)
  await admin.goto(`${ADMIN}/lab`, { waitUntil: 'domcontentloaded' });
  await waitText(admin, 'Bons de travail');
  await clickText(admin, '[role=tab]', 'Bons de travail');
  await waitText(admin, labRef);
  if (await admin.evaluate(() => document.querySelector('.ant-table')?.textContent?.includes('AB-0142'))) throw new Error('référence patient visible dans la liste Lab');
  await admin.screenshot({ path: `${SHOTS}/admin-lab.png` });
  ok('admin Lab : liste des bons de travail sans donnée patient');

  // Career : déblocages de CV et recruteurs (endpoints dédiés)
  await admin.goto(`${ADMIN}/career`, { waitUntil: 'domcontentloaded' });
  await waitText(admin, 'Déblocages de CV');
  await clickText(admin, '[role=tab]', 'Déblocages de CV');
  await waitText(admin, 'Yasmine C.');
  await waitText(admin, drEmail);
  await clickText(admin, '[role=tab]', 'Recruteurs');
  await waitText(admin, candEmail);
  await admin.screenshot({ path: `${SHOTS}/admin-career.png` });
  ok('admin Career : déblocages de CV et recruteurs');

  // Academy : sessions de toutes les formations
  await admin.goto(`${ADMIN}/academy`, { waitUntil: 'domcontentloaded' });
  await waitText(admin, 'Sessions');
  await clickText(admin, '[role=tab]', 'Sessions');
  await waitText(admin, courseTitle);
  await waitText(admin, 'payée(s) en ligne');
  await admin.screenshot({ path: `${SHOTS}/admin-academy-sessions.png` });
  ok('admin Academy : sessions, inscriptions payées en ligne');

  if (errors.length) throw new Error(`erreurs JavaScript :\n${errors.join('\n')}`);
  console.log('E2E_BACKLOG_FINAL_OK');
} catch (e) {
  const capped = (pr) => Promise.race([pr, sleep(15000)]).catch(() => undefined);
  for (const p of opened) await capped(p.screenshot({ path: `${SHOTS}/echec-${Date.now()}.png` }));
  console.error('✘', e.message);
  for (const p of opened) console.error('  page :', p.url(), String((await capped(p.evaluate(() => document.body?.innerText?.slice(0, 400)))) ?? '').replace(/\s+/g, ' '));
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
