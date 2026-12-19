// E2E RELIQUATS-4, admin (#61) : l'épingle posée non confirmée d'une fiche annonce n'est plus perdue.
//  - brouillon local retrouvé à la réouverture de la fiche (même après rechargement de la page), à reconfirmer ;
//  - avertissement avant de fermer la fiche (« Rester sur la fiche » / « Fermer quand même ») ;
//  - confirmer puis enregistrer : position enregistrée, brouillon effacé à la réouverture.
// La carte n'a pas de tuiles dans l'environnement de test : l'épingle non confirmée est posée comme le ferait un clic
// (brouillon local de la fiche), puis tout le reste passe par l'interface. Jeton final : E2E_RELIQUATS_4_ADMIN_OK.
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { ADMIN, BACKEND_DIR, CHROME, E2E_DIR, logMark, otpFor, psql, sleep } from './e2e-env.mjs';
import { totp } from './totp.mjs';

const stamp = Date.now();
const ok = (s) => console.log('✔', s);
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const staffEmail = `e2e.reliq4.admin.${stamp}@wisal.test`;
execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'super_admin'], { cwd: BACKEND_DIR, stdio: 'pipe' });

// Annonce Immo d'un client (insertion directe : on teste l'admin)
const ownerId = psql(`insert into users (email, password_hash, first_name, last_name, phone, account_type, status, email_verified_at, referral_code) values (${q(`proprio.admin.${stamp}@wisal.test`)}, 'x', 'Proprio', 'Admin', '+212600000002', 'owner', 'active', now(), ${q(`RA${String(stamp).slice(-10)}`)}) returning id`).split('\n')[0];
const title = `Local épingle ${stamp}`;
const listingId = psql(
  `insert into listings (rubric, transaction, category, title, slug, description, city, owner_id, status, price, price_unit, surface_m2) values ('immo', 'rent', 'bare_premises', ${q(title)}, ${q(`local-epingle-${stamp}`)}, 'Local nu de 90 m² en rez-de-chaussée, vitrine, arrivées d’eau possibles.', 'Casablanca', ${q(ownerId)}, 'draft', 9000, 'month', 90) returning id`,
).split('\n')[0];

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 600000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 950 });
page.setDefaultTimeout(120000);
page.setDefaultNavigationTimeout(240000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));

const waitText = (t, timeout = 60000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, t);
const clickText = (sel, t, scope = 'body') =>
  page.evaluate(
    (sel, t, scope) => {
      const el = [...document.querySelectorAll(`${scope} ${sel}`)].find((b) => b.textContent?.includes(t) && b.offsetParent);
      el?.click();
      return !!el;
    },
    sel,
    t,
    scope,
  );
const drawerOpen = () => page.evaluate(() => !!document.querySelector('.ant-drawer-open [data-testid=location-picker]'));
async function openListing() {
  await page.waitForFunction((t) => [...document.querySelectorAll('tr')].some((r) => r.textContent?.includes(t)), { timeout: 120000 }, title);
  await page.evaluate((t) => [...document.querySelectorAll('tr')].find((r) => r.textContent?.includes(t))?.querySelector('a')?.click(), title);
  await page.waitForSelector('.ant-drawer-open [data-testid=location-picker]', { timeout: 120000 });
}

try {
  // Connexion équipe (code par e-mail puis activation de la double authentification)
  await page.goto(`${ADMIN}/immo`, { waitUntil: 'domcontentloaded' });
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
  await page.waitForFunction(() => location.pathname !== '/securite', { timeout: 120000 });
  if (!page.url().includes('/immo')) await page.goto(`${ADMIN}/immo`, { waitUntil: 'domcontentloaded' });
  ok('connexion équipe + double authentification');

  // Épingle posée mais pas confirmée sur la fiche, puis la page est rechargée (cas du ticket #61)
  await page.evaluate((id) => localStorage.setItem(`wisal-admin:epingle:listing:${id}`, JSON.stringify({ lat: 33.589886, lng: -7.603869, placeId: null, at: Date.now() })), listingId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openListing();
  await page.waitForSelector('.ant-drawer-open [data-testid=pin-draft-restored]');
  const pending = await page.$eval('.ant-drawer-open [data-testid=pin-pending]', (e) => e.textContent ?? '');
  if (!pending.includes('33.58989')) throw new Error(`épingle non retrouvée : ${pending}`);
  ok('#61 épingle non confirmée retrouvée après rechargement (brouillon local), signalée « à confirmer »');

  // Fermer la fiche : avertissement ; « Rester » garde la fiche ouverte
  await page.click('.ant-drawer-open .ant-drawer-close');
  await waitText('Épingle non confirmée');
  await clickText('.ant-modal button', 'Rester sur la fiche');
  await sleep(600);
  if (!(await drawerOpen())) throw new Error('la fiche s’est fermée malgré « Rester »');
  await page.click('.ant-drawer-open .ant-drawer-close');
  await waitText('Épingle non confirmée');
  await clickText('.ant-modal button', 'Fermer quand même');
  await page.waitForFunction(() => !document.querySelector('.ant-drawer-open'), { timeout: 30000 });
  ok('#61 avertissement avant de fermer la fiche (rester / fermer quand même)');

  // Réouverture : toujours là ; confirmer puis enregistrer → position enregistrée, brouillon effacé
  await openListing();
  await page.waitForSelector('.ant-drawer-open [data-testid=pin-draft-restored]');
  await page.evaluate(() => document.querySelector('.ant-drawer-open [data-testid=pin-confirm]').click());
  await page.waitForSelector('.ant-drawer-open [data-testid=pin-confirmed]');
  await clickText('button', 'Enregistrer', '.ant-drawer-open');
  for (let i = 0; i < 60 && psql(`select lat is not null from listings where id=${q(listingId)}`) !== 't'; i++) await sleep(500);
  const saved = psql(`select round(lat::numeric, 5) || ',' || round(lng::numeric, 5) from listings where id=${q(listingId)}`);
  if (saved !== '33.58989,-7.60387') {
    await page.screenshot({ path: `/tmp/shots/reliq4-admin-${stamp}.png` });
    const why = await page.evaluate(() => [...document.querySelectorAll('.ant-form-item-explain-error, .ant-message-notice')].map((e) => e.textContent).join(' | '));
    throw new Error(`position enregistrée inattendue : « ${saved} » (${why})`);
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openListing();
  await page.waitForSelector('.ant-drawer-open [data-testid=pin-confirmed]');
  if (await page.$('.ant-drawer-open [data-testid=pin-draft-restored]')) throw new Error('brouillon proposé alors que la position est enregistrée');
  if (await page.evaluate((id) => localStorage.getItem(`wisal-admin:epingle:listing:${id}`), listingId)) throw new Error('brouillon local non effacé');
  ok('#61 confirmée puis enregistrée : position en base, brouillon effacé à la réouverture');

  // #51 Référencement > Pages catégories : liste, seuil d'indexation enregistré (puis remis)
  await page.goto(`${ADMIN}/cms/referencement`, { waitUntil: 'domcontentloaded' });
  await waitText('Pages catégories');
  await clickText('[role=tab]', 'Pages catégories');
  await waitText('/career/metier/');
  const before = psql("select coalesce((select value::text from settings where key='seo.categoryMinItems'), '3')");
  await page.waitForSelector('input[data-testid=category-min-items], [data-testid=category-min-items] input');
  await page.click('input[data-testid=category-min-items], [data-testid=category-min-items] input', { clickCount: 3 });
  await page.keyboard.type('5');
  await sleep(300);
  await page.evaluate(() => document.querySelector('[data-testid=category-min-items]').closest('form').querySelector('button[type=submit]').click());
  for (let i = 0; i < 40 && psql("select value::text from settings where key='seo.categoryMinItems'") !== '5'; i++) await sleep(500);
  if (psql("select value::text from settings where key='seo.categoryMinItems'") !== '5') throw new Error('seuil non enregistré');
  psql(`update settings set value='${before}'::jsonb where key='seo.categoryMinItems'`);
  ok('#51 Référencement > Pages catégories : adresses, contenus, indexation ; seuil réglable enregistré');

  // #59 Paramètres : version des conditions à faire accepter
  await page.goto(`${ADMIN}/parametres`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => [...document.querySelectorAll('[role=tab]')].length > 0, { timeout: 120000 });
  const found = await page.evaluate(() => {
    for (const t of document.querySelectorAll('[role=tab]')) {
      (t).click();
      if (document.body.innerText.includes('Version à faire accepter')) return true;
    }
    return document.body.innerText.includes('Version à faire accepter');
  });
  if (!found) {
    for (const name of ['Annonces', 'Annonces et structures']) {
      await clickText('[role=tab]', name);
      await sleep(500);
    }
    await waitText('Version à faire accepter', 30000);
  }
  ok('#59 Paramètres : « Version à faire accepter » des conditions d’utilisation');

  if (errors.length) throw new Error(`erreurs JavaScript : ${errors.join(' | ')}`);
  console.log('E2E_RELIQUATS_4_ADMIN_OK');
} finally {
  await browser.close();
}
