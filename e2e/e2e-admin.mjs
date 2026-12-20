// Parcours de l'admin Wisal (dev) : compte équipe + TOTP, déplacer un lead, approuver une annonce, répondre au chat.
// Prérequis : API dev sur :4000 (worker actif, emails dans /tmp/worker.log), admin sur :3200, Postgres wisal_dev.
import { execFileSync } from 'node:child_process';
import { authenticator } from 'otplib';
import puppeteer from 'puppeteer-core';
import { API, ADMIN, DB as PGDB, BACKEND_DIR as BACKEND, CHROME, psql, otpFor, logMark, E2E_DIR } from './e2e-env.mjs';

// Paramétrable pour tester contre une branche de l'API (port, base et journal du worker dédiés)
const NOTIF = process.env.NOTIF === '1';
const stamp = Date.now();
const staffEmail = `e2e.admin.${stamp}@wisal.test`;
const ok = (m) => console.log('✔', m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
void PGDB;

// Chaque environnement a sa base Redis et son worker : le code est lu dans le journal de CE worker (WORKER_LOG).
const logSizes = logMark;
const codeFor = (email, after) => otpFor(email, { after, timeoutMs: 45000 });

/** Petit client HTTP avec cookies (pour préparer les données comme un vrai utilisateur). */
function client() {
  const jar = new Map();
  let csrf;
  const req = async (path, { method, body } = {}) => {
    method ??= body === undefined ? 'GET' : 'POST';
    if (method !== 'GET' && !csrf) csrf = (await req('/api/auth/csrf')).csrfToken;
    const headers = { Accept: 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 200)}`);
    return data;
  };
  return req;
}

// ---------------------------------------------------------------- Préparation des données
execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'super_admin'], { cwd: BACKEND, stdio: 'pipe' });
ok(`compte équipe créé (${staffEmail})`);

const slug = psql("select slug from listings where rubric='immo' and status='published' order by created_at limit 1");
const pub = await (await fetch(`${API}/api/immo/listings/${slug}`)).json();
const guest = client();
const guestName = `Visiteur E2E ${stamp}`;
const lead = await guest(`/api/immo/listings/${pub.id}/contact`, { body: { name: guestName, email: `guest.${stamp}@wisal.test`, phone: '0611223344', message: 'Bonjour, ce local est-il toujours disponible ? (test admin)' } });
ok(`lead sans compte créé (${lead.reference})`);

const pendingId = psql("select id from listings where rubric='immo' and status='published' order by created_at desc limit 1");
const pendingTitle = psql(`update listings set status='pending_review' where id='${pendingId}' returning title`).split('\n')[0];
ok(`annonce passée en modération (« ${pendingTitle} »)`);

const owner = client();
const ownerEmail = 'proprietaire.demo@wisal.test';
let logPos = logSizes();
const login = await owner('/api/auth/login', { body: { email: ownerEmail, password: 'Demo2026demo' } });
if (login?.step === 'email_otp') await owner('/api/auth/login/verify', { body: { code: await codeFor(ownerEmail, logPos) } });
// #62 : un compte qui doit (ré)accepter les conditions ne peut rien écrire avant de les accepter (comme dans le navigateur)
if ((await owner('/api/auth/me'))?.termsRequired) await owner('/api/auth/accept-terms', { method: 'POST' });
// Nettoyage des conversations laissées ouvertes par les exécutions précédentes (plafond de conversations ouvertes par utilisateur)
psql("update conversations set status='closed' where subject like 'Question E2E %' and status='open'");
const subject = `Question E2E ${stamp}`;
await owner('/api/chat', { body: { subject, body: 'Bonjour, comment mettre mon annonce à la une ?' } });
ok('conversation ouverte par un utilisateur');

// ---------------------------------------------------------------- Navigateur
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 600000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 950 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
page.setDefaultTimeout(120000);
page.setDefaultNavigationTimeout(240000);
const waitText = (t, ms = 120000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = async (sel, t) => {
  const done = await page.evaluate((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().includes(t) && x.offsetParent !== null);
    if (el) el.click();
    return !!el;
  }, sel, t);
  if (!done) throw new Error(`élément introuvable : ${sel} « ${t} »`);
};

await page.goto(`${ADMIN}/crm`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => location.pathname === '/connexion');
ok('accès protégé : redirection vers la connexion');
logPos = logSizes();
await page.waitForSelector('input#email');
await page.type('input#email', staffEmail);
await page.type('input#password', 'StaffAudit2026');
await clickText('button', 'Se connecter');
await waitText('Code reçu par email');
await page.type('input#code', await codeFor(staffEmail, logPos));
await clickText('button', 'Valider');
await page.waitForFunction(() => location.pathname === '/securite');
await waitText('Ou saisissez la clé');
const secret = await page.evaluate(() => document.querySelector('code')?.textContent?.trim());
await page.type('input#code', authenticator.generate(secret));
await clickText('button', 'Activer');
await waitText('Codes de secours');
await page.screenshot({ path: '/tmp/shots/admin-recovery.png' });
await clickText('button', 'J’ai noté mes codes');
await page.waitForFunction(() => location.pathname === '/crm');
ok('connexion + double authentification activée');

// Déplacer le lead dans le pipeline (glisser-déposer)
await waitText(guestName, 60000).catch(async (e) => {
  await page.screenshot({ path: '/tmp/shots/admin-pipeline-fail.png' });
  const dbg = await page.evaluate(async (api) => { const r = await fetch(api + '/api/admin/crm/leads?limit=5', { credentials: 'include' }); return r.status + ' ' + (await r.text()).slice(0, 600); }, API);
  console.log('DEBUG', dbg);
  throw e;
});
await page.screenshot({ path: '/tmp/shots/admin-pipeline.png' });
const target = await page.evaluate((name) => {
  const card = [...document.querySelectorAll('.kanban-col [role="button"]')].find((c) => c.textContent.includes(name));
  const cols = [...document.querySelectorAll('.kanban-col')];
  const from = cols.findIndex((c) => c.contains(card));
  const to = cols[from + 1];
  const a = card.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  return { ax: a.x + a.width / 2, ay: a.y + a.height - 14, bx: b.x + b.width / 2, by: b.y + 80, label: to.querySelector('strong, .ant-typography-strong, span')?.textContent };
}, guestName);
await page.mouse.move(target.ax, target.ay);
await page.mouse.down();
await sleep(200);
for (let i = 1; i <= 20; i++) {
  await page.mouse.move(target.ax + ((target.bx - target.ax) * i) / 20, target.ay + ((target.by - target.ay) * i) / 20);
  await sleep(40);
}
await sleep(300);
await page.mouse.up();
// Vérité en base (le message de confirmation peut disparaître avant d'être lu sur une machine chargée)
let stageNow = 'new';
for (let i = 0; i < 60 && stageNow === 'new'; i++) {
  await sleep(500);
  stageNow = psql(`select s.key from leads l join lead_stages s on s.id=l.stage_id where l.reference='${lead.reference}'`);
}
if (stageNow === 'new') {
  await page.screenshot({ path: '/tmp/shots/admin-drag-fail.png' });
  throw new Error('étape inchangée en base');
}
ok(`lead déplacé par glisser-déposer (étape « ${stageNow} »)`);

// Fiche du lead : ajouter une note
await page.goto(`${ADMIN}/crm/${lead.lead.id}`, { waitUntil: 'domcontentloaded' });
await waitText('Demandeur');
await page.type('input[placeholder^="Compte rendu"]', 'Appelé, visite prévue jeudi.');
await clickText('button', 'Ajouter');
await waitText('Visite prévue jeudi'.toLowerCase().replace('visite', 'visite')).catch(() => waitText('visite prévue jeudi'));
ok('note ajoutée à l’historique');

// Modération : approuver l'annonce
await page.goto(`${ADMIN}/moderation/annonces`, { waitUntil: 'domcontentloaded' });
await waitText(pendingTitle);
await clickText('a', pendingTitle);
await waitText('Approuver et publier');
await page.screenshot({ path: '/tmp/shots/admin-moderation.png' });
await clickText('button', 'Approuver et publier');
await waitText('Annonce publiée');
if (psql(`select status from listings where id='${pendingId}'`) !== 'published') throw new Error('annonce non publiée en base');
ok('annonce approuvée et publiée');

// Chat : répondre
await page.goto(`${ADMIN}/chat`, { waitUntil: 'domcontentloaded' });
await waitText(subject);
await clickText('.ant-list-item', subject);
await page.waitForSelector('textarea[aria-label="Réponse"]');
await page.type('textarea[aria-label="Réponse"]', 'Bonjour, depuis votre espace : Mes annonces → Mettre à la une.');
await page.keyboard.press('Enter');
await waitText('Mes annonces → Mettre à la une.');
const replies = psql(`select count(*) from messages m join conversations c on c.id=m.conversation_id where c.subject='${subject}' and m.from_staff`);
if (replies !== '1') throw new Error('réponse non enregistrée');
await page.screenshot({ path: '/tmp/shots/admin-chat.png' });
ok('réponse envoyée dans le chat');

// Tour rapide des écrans : aucun crash
for (const p of ['/', '/crm/liste', '/crm/configuration', '/moderation/signalements', '/moderation/a-la-une', '/verifications', '/transfer', '/finance', '/equip/produits', '/equip/categories', '/equip/import', '/cms/pages', '/cms/menus', '/cms/emails', '/credits', '/publicites', '/utilisateurs', '/equipe', '/notifications', '/audit', '/parametres']) {
  await page.goto(ADMIN + p, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.ant-pro-page-container, .ant-pro-layout-content main, main') && !document.querySelector('.ant-spin-fullscreen'), { timeout: 120000 }).catch(() => {});
  await sleep(800);
  const crashed = await page.evaluate(() => /Application error|Unhandled Runtime Error/.test(document.body.innerText));
  if (crashed) throw new Error(`écran en erreur : ${p}`);
}
await page.goto(`${ADMIN}/`, { waitUntil: 'domcontentloaded' });
await page.screenshot({ path: '/tmp/shots/admin-dashboard.png' });
ok('21 écrans ouverts sans erreur');

if (NOTIF) {
  // Notifications de l'équipe : avertissement, réglage d'une catégorie, email de test, journal
  await page.goto(`${ADMIN}/notifications?onglet=reglages`, { waitUntil: 'domcontentloaded' });
  await waitText('Nouveaux leads');
  await page.screenshot({ path: '/tmp/shots/admin-notif-reglages.png' });
  const recipient = `equipe.${stamp}@wisal.test`;
  const input = await page.$('[data-testid="recipients-new_lead"] input');
  if (!input) throw new Error('champ des destinataires introuvable');
  await input.type('pas-un-email');
  await page.keyboard.press('Enter');
  await clickText('[data-testid="card-new_lead"] button', 'Enregistrer');
  await waitText('Adresse invalide');
  await page.evaluate(() => {
    const tag = [...document.querySelectorAll('[data-testid="card-new_lead"] .ant-select-selection-item')].find((t) => t.textContent.includes('pas-un-email'));
    tag?.querySelector('.ant-select-selection-item-remove')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await input.type(recipient);
  await page.keyboard.press('Enter');
  await clickText('[data-testid="card-new_lead"] button', 'Enregistrer');
  await waitText('Réglage enregistré', 60000).catch(async (e) => {
    await page.screenshot({ path: '/tmp/shots/admin-notif-fail.png' });
    throw e;
  });
  const saved = psql("select value::text from settings where key='notifications.team'");
  if (!saved.includes(recipient)) throw new Error('destinataire non enregistré en base');
  ok('destinataire ajouté (adresse invalide refusée)');
  await page.waitForFunction(() => { const b = [...document.querySelectorAll('[data-testid="card-new_lead"] button')].find((x) => x.textContent.includes('Envoyer un email de test')); return b && !b.disabled; });
  await clickText('[data-testid="card-new_lead"] button', 'Envoyer un email de test');
  await waitText('Email de test envoyé');
  ok('email de test demandé');
  await page.goto(`${ADMIN}/notifications?onglet=journal`, { waitUntil: 'domcontentloaded' });
  await waitText(recipient);
  await page.screenshot({ path: '/tmp/shots/admin-notif-historique.png' });
  ok('envoi visible dans l’historique');
  await page.goto(`${ADMIN}/notifications`, { waitUntil: 'domcontentloaded' });
  await waitText(guestName);
  ok('le nouveau lead figure dans le centre de notifications');

  // À la une : mettre l'annonce approuvée en « Sélection Wisal »
  await page.goto(`${ADMIN}/moderation/a-la-une`, { waitUntil: 'domcontentloaded' });
  await waitText('Nouvelle mise en avant');
  await clickText('button', 'Nouvelle mise en avant');
  await waitText('Annonce');
  await page.type('.ant-modal [data-testid="promo-listing"] input, .ant-modal .ant-select-selection-search-input', pendingTitle.slice(0, 12));
  await sleep(1500);
  await clickText('.ant-select-item-option', pendingTitle.slice(0, 12));
  await clickText('.ant-modal button', 'Enregistrer');
  await waitText('Mise en avant enregistrée');
  const promo = psql(`select kind||'/'||status from listing_promotions where listing_id='${pendingId}' order by created_at desc limit 1`);
  if (!promo.startsWith('editorial/active')) throw new Error(`promotion inattendue : ${promo}`);
  await page.screenshot({ path: '/tmp/shots/admin-a-la-une.png' });
  ok('annonce mise « À la une » (Sélection Wisal)');
}
if (errors.length) throw new Error(`erreurs JavaScript : ${errors.join(' | ')}`);
await browser.close();
console.log('E2E_ADMIN_OK');
