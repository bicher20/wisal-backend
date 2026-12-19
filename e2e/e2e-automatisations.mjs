// Parcours de l'écran « Automatisations » (agent AUTOMATISATIONS, #55) et des préférences de notification du site :
// connexion équipe + TOTP, liste des règles, couper/réactiver une règle, modifier un délai, aperçu e-mail + cloche,
// onglets Newsletter et Garde-fous ; côté site : /espace/notifications (catégorie × canal), renouvellement en un clic.
// Environnement : API=http://localhost:6110 ADMIN_URL=http://localhost:6290 SITE=http://localhost:6200 DB=wisal_autom
//                 WORKER_LOG=/tmp/autom-svc/worker.log BACKEND_DIR=/home/claude/swarm/autom/wisal-backend REDIS_DB=4
import { execFileSync } from 'node:child_process';
import { authenticator } from 'otplib';
import puppeteer from 'puppeteer-core';
import { API, ADMIN, SITE, BACKEND_DIR as BACKEND, CHROME, psql, otpFor, logMark, E2E_DIR, apiClient, gotoReady } from './e2e-env.mjs';

const stamp = Date.now();
const staffEmail = `e2e.autom.${stamp}@wisal.test`;
const userEmail = `e2e.autom.user.${stamp}@exemple.ma`;
const SHOTS = process.env.SHOTS ?? '/tmp/shots';
const ok = (m) => console.log('✔', m);
execFileSync('sh', ['-c', `set -a; . ./.env; set +a; eval "$(npx tsx scripts/authz-sync.ts 2>/dev/null | grep '^export')"; npx tsx ${E2E_DIR}/make-staff-at.mts ${staffEmail} super_admin`], { cwd: BACKEND, stdio: 'pipe' });
ok(`compte équipe créé (${staffEmail})`);
psql("delete from automation_rules where key='cart_abandoned'"); // point de départ : réglages par défaut

const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 600000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 950 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
page.setDefaultTimeout(180000);
page.setDefaultNavigationTimeout(300000);
const waitText = (t, ms = 180000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const clickText = async (sel, t) => {
  const done = await page.evaluate(
    (sel, t) => {
      const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().includes(t) && x.offsetParent !== null);
      if (el) el.click();
      return !!el;
    },
    sel,
    t,
  );
  if (!done) throw new Error(`élément introuvable : ${sel} « ${t} »`);
};
const rule = (k) => psql(`select coalesce((select enabled::text || '|' || params::text from automation_rules where key='${k}'), 'défaut')`);

try {
  // ---------------------------------------------------------------- Admin
  await page.goto(`${ADMIN}/automatisations`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => location.pathname === '/connexion');
  const pos = logMark();
  await page.waitForSelector('input#email');
  await page.type('input#email', staffEmail);
  await page.type('input#password', 'StaffAudit2026');
  await clickText('button', 'Se connecter');
  await waitText('Code reçu par email');
  await page.type('input#code', await otpFor(staffEmail, { after: pos, timeoutMs: 60000 }));
  await clickText('button', 'Valider');
  await page.waitForFunction(() => location.pathname === '/securite');
  await waitText('Ou saisissez la clé');
  const secret = await page.evaluate(() => document.querySelector('code')?.textContent?.trim());
  await page.type('input#code', authenticator.generate(secret));
  await clickText('button', 'Activer');
  await waitText('noté mes codes');
  await clickText('button', 'noté mes codes');
  ok('connexion équipe + double authentification');

  await page.goto(`${ADMIN}/automatisations`, { waitUntil: 'domcontentloaded' });
  await waitText('Lead non traité');
  for (const t of ['Valeur business', 'Engagement', 'Qualité et modération', 'Exploitation', 'Panier Fournitures abandonné', 'Contrôle des sauvegardes', 'E-mail en mode Pro']) await waitText(t);
  await page.screenshot({ path: `${SHOTS}/automatisations-liste.png`, fullPage: true });
  ok('liste des automatisations (4 groupes, statistiques, e-mail engagement en attente du mode Pro)');

  // Couper puis réactiver une règle depuis la liste
  await page.click('[data-testid="toggle-cart_abandoned"]');
  await waitText('Automatisation coupée');
  if (!rule('cart_abandoned').startsWith('false')) throw new Error(`règle non coupée : ${rule('cart_abandoned')}`);
  await page.click('[data-testid="toggle-cart_abandoned"]');
  await waitText('Automatisation activée');
  if (!rule('cart_abandoned').startsWith('true')) throw new Error('règle non réactivée');
  ok('couper / réactiver une règle');

  // Modifier un délai dans le panneau de réglages
  await page.click('[data-testid="open-cart_abandoned"]');
  const hours = '[data-testid="param-hours"] input';
  await page.waitForSelector(hours);
  await waitText('Converti si');
  await page.waitForFunction((s) => document.querySelector(s)?.value === '24', { timeout: 20000 }, hours).catch(async (e) => {
    console.log('DBG', await page.evaluate(() => [...document.querySelectorAll('[data-testid="rule-form"] input')].map((i) => `${i.id}=${i.value}`).join(' ; ')));
    throw e;
  });
  await page.$eval(hours, (el) => {
    el.focus();
    el.select();
  });
  await page.keyboard.press('Backspace');
  await page.type(hours, '48');
  await page.evaluate(() => document.querySelector('[data-testid="rule-save"]').click());
  await waitText('Automatisation enregistrée');
  if (!rule('cart_abandoned').includes('"hours": 48')) throw new Error(`délai non enregistré : ${rule('cart_abandoned')}`);
  ok('délai modifié (48 h) et enregistré');

  // Aperçu : e-mail dans le gabarit commun + cloche
  // Le formulaire est rechargé avec les valeurs enregistrées : attendre la nouvelle valeur avant de cliquer
  await page.waitForFunction((s) => document.querySelector(s)?.value === '48', {}, hours);
  await page.evaluate(() => document.querySelector('[data-testid="rule-preview"]').click());
  await page.waitForSelector('[data-testid="preview-email"] iframe');
  await page.waitForSelector('[data-testid="preview-bell"]');
  await waitText('Votre panier vous attend');
  await page.screenshot({ path: `${SHOTS}/automatisations-apercu.png` });
  ok('aperçu e-mail + cloche');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[data-testid="preview-email"]'));
  await page.screenshot({ path: `${SHOTS}/automatisations-reglages.png` });
  await page.keyboard.press('Escape');

  // Retour au délai par défaut (API) pour laisser l'environnement propre
  psql("delete from automation_rules where key='cart_abandoned'");

  // Réactivation : délai modifié, texte de la seconde tentative modifié et prévisualisé
  psql("delete from automation_rules where key='reactivation'; delete from email_templates where key='auto_reactivation_relance'");
  await page.goto(`${ADMIN}/automatisations?regle=reactivation`, { waitUntil: 'domcontentloaded' });
  const first = '[data-testid="param-firstMonths"] input';
  await page.waitForSelector(first);
  await page.waitForFunction((s) => document.querySelector(s)?.value === '6', {}, first);
  await page.$eval(first, (el) => {
    el.focus();
    el.select();
  });
  await page.keyboard.press('Backspace');
  await page.type(first, '5');
  await page.waitForSelector('[data-testid="extra-relance"] input');
  await page.$eval('[data-testid="extra-relance"] input', (el) => {
    el.focus();
    el.select();
  });
  await page.keyboard.press('Backspace');
  await page.type('[data-testid="extra-relance"] input', '{{firstName}}, on vous attend sur Wisal.ma');
  await page.evaluate(() => document.querySelector('[data-testid="rule-save"]').click());
  await waitText('Automatisation enregistrée');
  if (!rule('reactivation').includes('"firstMonths": 5')) throw new Error(`délai de réactivation non enregistré : ${rule('reactivation')}`);
  if (!psql("select subject from email_templates where key='auto_reactivation_relance'").includes('on vous attend')) throw new Error('texte de la relance non enregistré');
  await page.waitForFunction((s) => document.querySelector(s)?.value === '5', {}, first);
  await page.evaluate(() => document.querySelector('[data-testid="preview-relance"]').click());
  await page.waitForSelector('[data-testid="preview-email"] iframe');
  await waitText('Salma, on vous attend sur Wisal.ma');
  await page.screenshot({ path: `${SHOTS}/automatisations-reactivation.png` });
  ok('réactivation : délai (5 mois) et texte de la seconde tentative modifiés, aperçu');
  psql("delete from automation_rules where key='reactivation'; delete from email_templates where key='auto_reactivation_relance'");
  await page.keyboard.press('Escape');
  await page.goto(`${ADMIN}/automatisations`, { waitUntil: 'domcontentloaded' });
  await waitText('Lead non traité');

  await clickText('[role="tab"]', 'Newsletter');
  await waitText('jamais envoyé sans validation');
  await clickText('[role="tab"]', 'Garde-fous et réglages');
  await waitText('Relances au plus par utilisateur et par semaine');
  await waitText('Accueil J+3 et J+7');
  await page.screenshot({ path: `${SHOTS}/automatisations-garde-fous.png`, fullPage: true });
  ok('onglets Newsletter et Garde-fous');

  // Modération : colonne « Pré-tri »
  await page.goto(`${ADMIN}/moderation/annonces`, { waitUntil: 'domcontentloaded' });
  await waitText('Pré-tri');
  ok('file de modération : colonne Pré-tri');

  // ---------------------------------------------------------------- Site : préférences et renouvellement
  const user = apiClient(API);
  const mark = logMark();
  await user('/api/auth/register', { body: { email: userEmail, password: 'MotDePasse2026', firstName: 'Salma', lastName: 'Test', phone: '06 12 34 56 78', accountType: 'owner', city: 'Rabat', acceptTerms: true } });
  await user('/api/auth/verify-email', { body: { email: userEmail, code: await otpFor(userEmail, { after: mark }) } });
  const site = await browser.newPage();
  await site.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  site.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
  site.setDefaultTimeout(180000);
  site.setDefaultNavigationTimeout(300000);
  await site.setCookie(...[...user.jar].map(([name, value]) => ({ name, value, url: API })));
  await gotoReady(site, `${SITE}/espace/notifications`);
  await site.waitForSelector('[data-testid="pref-commandes"]');
  const sw = await site.$('[data-testid="pref-commandes"] td:nth-of-type(1) label');
  if (!sw) throw new Error('interrupteur e-mail introuvable');
  await sw.click();
  await site.waitForFunction(() => document.body.innerText.includes('Préférence enregistrée'));
  const pref = psql(`select p.email::text || '|' || p.in_app::text from notification_preferences p join users u on u.id=p.user_id where u.email='${userEmail}' and category='commandes'`);
  if (pref !== 'false|true') throw new Error(`préférence non enregistrée : ${pref}`);
  await site.screenshot({ path: `${SHOTS}/espace-notifications-mobile.png`, fullPage: true });
  ok('préférences de notification (mobile) : e-mail « Panier et paiements » coupé, cloche gardée');

  const uid = psql(`select id from users where email='${userEmail}'`);
  const lid = psql(`insert into listings (rubric, transaction, category, title, slug, description, city, owner_id, status, published_at, expires_at) values ('immo','location','local','Local e2e automatisations','local-e2e-autom-${stamp}','Local pour cabinet, test e2e du renouvellement en un clic.','Rabat','${uid}','published', now() - interval '58 days', now() + interval '2 days') returning id`).split('\n')[0];
  await gotoReady(site, `${SITE}/espace/annonces?renouveler=${lid}`);
  await site.waitForSelector('[data-testid="renew-banner"]');
  await site.evaluate(() => [...document.querySelectorAll('[data-testid="renew-banner"] button')].find((b) => b.textContent?.includes('Renouveler'))?.click());
  await site.waitForFunction(() => document.body.innerText.includes('Annonce renouvelée'));
  const days = Number(psql(`select extract(day from expires_at - now())::int from listings where id='${lid}'`));
  if (!(days > 30)) throw new Error(`annonce non renouvelée (${days} jours)`);
  ok(`renouvellement en un clic depuis le lien du rappel (${days} jours restants)`);

  // Lien des e-mails de réactivation : adresse pré-remplie, « Recevoir mon code » en un clic
  const anon = await browser.newPage();
  await anon.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  anon.setDefaultTimeout(180000);
  const m2 = logMark();
  await gotoReady(anon, `${SITE}/connexion?methode=code&email=${encodeURIComponent(userEmail)}`);
  await anon.waitForSelector('[data-testid="quick-code"] button');
  await anon.screenshot({ path: `${SHOTS}/connexion-code-un-clic.png` });
  await anon.click('[data-testid="quick-code"] button');
  await anon.waitForFunction(() => document.body.innerText.includes('code de connexion vient d’y être envoyé'));
  await anon.type('input[autocomplete="one-time-code"], input#code', await otpFor(userEmail, { after: m2 }));
  await anon.waitForFunction(() => location.pathname.startsWith('/espace'), { timeout: 120000 }).catch(async () => {
    await anon.evaluate(() => [...document.querySelectorAll('button')].find((b) => /Valider|Se connecter|Continuer/.test(b.textContent ?? ''))?.click());
    await anon.waitForFunction(() => location.pathname.startsWith('/espace'));
  });
  ok('connexion par code en un clic depuis le lien de réactivation');

  if (errors.length) throw new Error(`erreurs JavaScript : ${errors.join(' | ')}`);
  console.log('E2E_AUTOMATISATIONS_OK');
} catch (e) {
  await page.screenshot({ path: `${SHOTS}/automatisations-echec.png`, fullPage: true }).catch(() => {});
  console.error('ÉCHEC', e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
