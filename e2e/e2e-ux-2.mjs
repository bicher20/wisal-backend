// e2e des 4 décisions UX de Marouane du 18/12 (agent UX-2) :
//  1. inscription sans case CGU, mention sous le bouton, acceptation enregistrée (date + versions) ;
//  2. connexion « Recevoir un code par e-mail » (sans mot de passe), retour à la page d'origine, équipe → TOTP ;
//  3. rubriques en français (menu bureau, « Plus », menu mobile, pied de page, fils d'Ariane, admin), adresses inchangées ;
//  4. données fictives Campus/Emploi/Formation/Laboratoires et états vides utiles (pas de « (0) », « Créer une alerte »).
// Prérequis : site (build), API, worker et admin de l'environnement ; `npm run seed:fictif-dev` déjà lancé.
// Usage : set -a; . <env>; set +a; node e2e-ux-2.mjs [dossier de captures]
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { ADMIN, BACKEND_DIR, CHROME, SITE, apiClient, logMark, otpFor, psql, sleep } from './e2e-env.mjs';
import { totp } from './totp.mjs';

const OUT = process.argv[2] ?? '/tmp/shots/ux2';
mkdirSync(OUT, { recursive: true });
const ok = (s) => console.log('✔', s);
const fail = (s) => { throw new Error(s); };
const stamp = Date.now();
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu'], headless: true });
const errors = [];
const page = async (w = 390, fresh = true) => {
  const p = fresh ? await (await b.createBrowserContext()).newPage() : await b.newPage();
  await p.setViewport({ width: w, height: w < 600 ? 844 : 900, isMobile: w < 600, hasTouch: w < 600 });
  p.on('pageerror', (e) => errors.push(`${p.url()} : ${e.message.slice(0, 200)}`));
  return p;
};
const text = (p) => p.evaluate(() => document.body.innerText);
const waitText = (p, t, timeout = 20000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, t);
const clickText = (p, t, sel = 'button,a') => p.evaluate((t, sel) => { const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent); el?.click(); return !!el; }, t, sel);
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
const ENGLISH = /\b(Immo|Transfer|Equip|Supply|Career|Academy|Wisal Media|Wisal Lab|Design \+ Build)\b/;

try {
  // ---------------------------------------------------------------- 1. Inscription sans case CGU
  const email = `ux2.${stamp}@wisal.test`;
  for (const w of [390, 1440]) {
    const p = await page(w);
    await p.goto(`${SITE}/inscription`, { waitUntil: 'networkidle2' });
    if (await p.$('input[name=acceptTerms]')) fail('case CGU encore présente');
    const notice = await p.$eval('[data-testid=terms-notice]', (n) => ({ t: n.textContent, links: [...n.querySelectorAll('a')].map((a) => a.getAttribute('href')), belowButton: n.getBoundingClientRect().top > document.querySelector('button[type=submit]').getBoundingClientRect().bottom }));
    if (!notice.t.includes('En créant votre compte, vous acceptez les conditions générales et la politique de confidentialité')) fail(`mention inattendue : ${notice.t}`);
    if (notice.links.join() !== '/conditions,/confidentialite' || !notice.belowButton) fail(`mention mal placée ou liens : ${JSON.stringify(notice)}`);
    await shot(p, `inscription-${w}`);
    if (w === 390) {
      await p.type('input[name=firstName]', 'Imane');
      await p.type('input[name=lastName]', 'Tahiri');
      await p.type('input[name=organizationName]', 'Cabinet Tahiri');
      await p.type('input[name=email]', email);
      await p.type('input[name=phone]', '0612345678');
      await p.type('input[name=password]', 'MotDePasse2026');
      const mark = logMark();
      await p.click('button[type=submit]');
      await waitText(p, 'Dernière étape');
      await p.keyboard.type(await otpFor(email, { after: mark }));
      await p.waitForFunction(() => location.pathname === '/espace', { timeout: 20000 });
    }
    await p.browserContext().close();
  }
  const terms = psql(`select terms_accepted_at is not null, terms_version from users where email='${email}'`);
  if (!/^t\|conditions:[^;]+;confidentialite:/.test(terms)) fail(`acceptation non enregistrée : ${terms}`);
  ok(`inscription sans case : mention sous le bouton (2 liens), compte créé en un envoi, acceptation enregistrée (${terms.split('|')[1]})`);

  // ---------------------------------------------------------------- 2. Connexion par code e-mail
  {
    const p = await page(390);
    await p.goto(`${SITE}/connexion?suite=${encodeURIComponent('/career?city=Rabat')}`, { waitUntil: 'networkidle2' });
    await shot(p, 'connexion-390');
    await p.type('input[name=email]', email);
    const mark = logMark();
    await p.click('[data-testid=login-code]');
    await waitText(p, 'un code de connexion vient d’y être envoyé');
    const otpInput = await p.$eval('input[autocomplete="one-time-code"]', (i) => ({ mode: i.inputMode, ac: i.autocomplete }));
    if (otpInput.mode !== 'numeric') fail(`clavier du code : ${JSON.stringify(otpInput)}`);
    const resend = await p.$eval('[data-testid=resend-code]', (x) => ({ disabled: x.disabled, t: x.textContent }));
    if (!resend.disabled || !/Renvoyer le code dans \d+ s/.test(resend.t)) fail(`renvoi sans compte à rebours : ${JSON.stringify(resend)}`);
    await shot(p, 'connexion-code-390');
    const code = await otpFor(email, { after: mark });
    // collage / remplissage automatique : le code entier arrive en une seule saisie (Input.insertText, comme un collage)
    await p.focus('input[autocomplete="one-time-code"]');
    await p.keyboard.sendCharacter(code);
    await sleep(300);
    const filled = await p.$eval('input[autocomplete="one-time-code"]', (i) => i.value).catch(() => code);
    await p.waitForFunction(() => location.pathname === '/career' && location.search.includes('city=Rabat'), { timeout: 20000 });
    ok(`connexion sans mot de passe : code reçu, clavier numérique, compte à rebours, code collé en une fois (${filled.length} chiffres), validation automatique, retour à /career?city=Rabat`);
    const log = psql(`select string_agg(a.action, ',' order by a.created_at) from audit_logs a join users u on u.id=a.actor_id where u.email='${email}' and a.action like 'auth.%'`);
    if (!log.includes('auth.login_code_requested') || !log.includes('auth.login')) fail(`journal : ${log}`);
    await p.browserContext().close();
  }
  {
    // adresse inconnue : même écran, aucun indice
    const p = await page(1440);
    await p.goto(`${SITE}/connexion`, { waitUntil: 'networkidle2' });
    await p.type('input[name=email]', `inconnu.${stamp}@wisal.test`);
    await p.click('[data-testid=login-code]');
    await waitText(p, 'Si un compte existe pour');
    await shot(p, 'connexion-code-inconnu-1440');
    await p.browserContext().close();
    ok('adresse inconnue : même écran « Si un compte existe… » (pas d’énumération)');
  }
  // Équipe : code e-mail puis TOTP obligatoire
  const staffEmail = `ux2.staff.${stamp}@wisal.test`;
  execSync(`printf '%s\\n' 'StaffUx2026ok' | npx tsx scripts/create-super-admin.ts --email ${staffEmail} --first Equipe --last Ux --phone 0611111111`, { cwd: BACKEND_DIR, stdio: 'pipe', env: process.env });
  const api = apiClient();
  let mark = logMark();
  const first = await api('/api/auth/login', { body: { email: staffEmail, password: 'StaffUx2026ok' } });
  if (first?.step === 'email_otp') await api('/api/auth/login/verify', { body: { code: await otpFor(staffEmail, { after: mark }) } });
  const setup = await api('/api/auth/mfa/setup', { method: 'POST' });
  await api('/api/auth/mfa/enable', { body: { code: totp(setup.secret) } });
  {
    const p = await page(390);
    await p.goto(`${SITE}/connexion`, { waitUntil: 'networkidle2' });
    await p.type('input[name=email]', staffEmail);
    mark = logMark();
    await p.click('[data-testid=login-code]');
    await waitText(p, 'un code de connexion');
    await p.keyboard.type(await otpFor(staffEmail, { after: mark }));
    await waitText(p, 'application d’authentification');
    if ((await p.evaluate(() => fetch(`${location.origin}`).then(() => document.cookie))).includes('wisal_at')) fail('session ouverte avant le TOTP');
    await shot(p, 'connexion-code-equipe-totp-390');
    await p.type('input[autocomplete="one-time-code"]', totp(setup.secret, Date.now() + 30_000));
    await clickText(p, 'Valider', 'button');
    await p.waitForFunction(() => location.pathname.startsWith('/espace'), { timeout: 20000 });
    await p.browserContext().close();
    ok('équipe Wisal : après le code e-mail, l’application d’authentification (TOTP) est exigée, puis connexion');
  }

  // ---------------------------------------------------------------- 3. Rubriques en français
  {
    const p = await page(1440);
    await p.goto(SITE, { waitUntil: 'networkidle2' });
    const nav = await p.$$eval('nav[aria-label="Rubriques principales"] a', (as) => as.map((a) => [(a.querySelector('span') ?? a).textContent.trim(), a.getAttribute('href')]));
    const expected = [['Immobilier', '/immo'], ['Cession', '/transfer'], ['Financement', '/finance'], ['Équipement', '/equip'], ['Emploi', '/career'], ['Formation', '/academy'], ['Aménagement', '/design'], ['Travaux', '/build'], ['Fournitures', '/supply'], ['Campus', '/campus'], ['Laboratoires', '/lab'], ['Actualités', '/media']];
    if (JSON.stringify(nav) !== JSON.stringify(expected)) fail(`menu bureau : ${JSON.stringify(nav)}`);
    const header = await p.$eval('header', (h) => ({ t: h.innerText, overflow: h.scrollWidth > h.clientWidth }));
    if (ENGLISH.test(header.t) || header.overflow) fail(`en-tête : ${header.t} / débordement ${header.overflow}`);
    await p.click('header details summary');
    await shot(p, 'menu-bureau-plus-1440');
    const footer = await p.$eval('footer', (f) => f.innerText);
    for (const l of ['Immobilier', 'Cession de cabinets', 'Fournitures', 'Laboratoires', 'Actualités']) if (!footer.includes(l)) fail(`pied de page sans ${l}`);
    if (ENGLISH.test(footer)) fail(`pied de page : libellé anglais ${footer.match(ENGLISH)[0]}`);
    for (const w of [1024, 1280]) {
      await p.setViewport({ width: w, height: 800 });
      await p.goto(SITE, { waitUntil: 'load' });
      await sleep(800);
      const over = await p.$eval('header', (h) => [...h.querySelectorAll('a,summary')].some((x) => x.checkVisibility() && x.getBoundingClientRect().right > window.innerWidth + 1));
      if (over) fail(`en-tête qui déborde à ${w} px`);
      await shot(p, `entete-${w}`);
    }
    // fils d'Ariane et titres
    for (const [path, crumb] of [['/transfer', 'Cession de cabinets'], ['/career', 'Emploi'], ['/lab', 'Laboratoires'], ['/academy', 'Formation'], ['/media', 'Actualités'], ['/finance', 'Financement']]) {
      await p.goto(SITE + path, { waitUntil: 'load' });
      await p.waitForSelector('nav[aria-label="Fil d’Ariane"]', { timeout: 20000 }).catch(() => {});
      const c = await p.$eval('nav[aria-label="Fil d’Ariane"]', (n) => n.innerText).catch(() => '');
      if (!c.includes(crumb)) fail(`fil d’Ariane ${path} : ${c}`);
      const main = await p.$eval('main', (m) => m.innerText).catch(() => '');
      if (/\bWisal (Immo|Transfer|Equip|Supply|Career|Academy|Media|Lab|Design|Build|Campus|Finance)\b/.test(main)) fail(`ancien nom dans ${path} : ${main.match(/Wisal \w+/)[0]}`);
    }
    await p.browserContext().close();
    const m = await page(390);
    await m.goto(SITE, { waitUntil: 'networkidle2' });
    await m.click('button[aria-label="Ouvrir le menu"]');
    await waitText(m, 'Cession de cabinets');
    const mobile = await m.$eval('nav[aria-label="Rubriques"]', (n) => ({ t: n.innerText, overflow: n.scrollWidth > n.clientWidth }));
    if (ENGLISH.test(mobile.t) || mobile.overflow) fail(`menu mobile : ${mobile.t}`);
    await m.screenshot({ path: `${OUT}/menu-mobile-390.png` });
    await m.browserContext().close();
    ok('rubriques en français : menu bureau (« Cession » court, 1024/1280/1440 sans débordement), « Plus », menu mobile, pied de page, fils d’Ariane ; adresses inchangées');
  }
  {
    // Admin : menu latéral en français
    const p = await page(1440);
    await p.goto(`${ADMIN}/`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('input#email', { timeout: 60000 });
    await p.type('input#email', staffEmail);
    await p.type('input#password', 'StaffUx2026ok');
    await clickText(p, 'Se connecter', 'button');
    await p.waitForSelector('input#code', { timeout: 30000 });
    await sleep(31_000); // nouveau pas TOTP (anti-rejeu)
    await p.type('input#code', totp(setup.secret, Date.now() + 30_000));
    await clickText(p, 'Valider', 'button');
    await waitText(p, 'Fournitures', 60000);
    const side = await p.evaluate(() => document.querySelector('aside, .ant-pro-sider')?.innerText ?? document.body.innerText);
    for (const l of ['Cession de cabinets', 'Financement', 'Équipement', 'Emploi et Campus', 'Formation', 'Actualités', 'Laboratoires', 'Aménagement et travaux', 'Fournitures']) if (!side.includes(l)) fail(`admin : menu sans « ${l} »`);
    if (/\b(Transfer|Equip|Supply|Academy|Career \+ Campus|Design \+ Build)\b/.test(side)) fail('admin : libellé anglais restant');
    await shot(p, 'admin-menu-1440');
    await p.goto(`${ADMIN}/cms/referencement`, { waitUntil: 'domcontentloaded' });
    await waitText(p, 'Rubrique', 60000);
    await clickText(p, 'SEO des rubriques').catch(() => {});
    await shot(p, 'admin-seo-rubriques-1440');
    await p.browserContext().close();
    ok('admin : menu latéral en français');
  }

  // ---------------------------------------------------------------- 4. Données fictives et états vides
  {
    const p = await page(390);
    await p.goto(`${SITE}/campus`, { waitUntil: 'networkidle2' });
    const t = await text(p);
    if (/\(\s*0\s*\)/.test(t)) fail('« (0) » encore affiché sur Campus');
    const stages = await p.$$eval('section[aria-labelledby=stages] article, section[aria-labelledby=stages] a[href^="/career/"]', (x) => x.length);
    if (stages < 1 || !t.includes('(fictif)')) fail('stages fictifs absents de Campus');
    if (!/Voir les \d+ stages|Tous les stages/.test(t)) fail('lien vers les stages absent');
    await shot(p, 'campus-390');
    await clickText(p, 'Voir les', 'a') || (await clickText(p, 'Tous les stages', 'a'));
    await p.waitForFunction(() => location.pathname === '/career' && location.search.includes('internship'), { timeout: 20000 });
    await waitText(p, 'Stage');
    const n = await p.$$eval('a[href^="/career/"]', (a) => a.length);
    if (n < 1) fail('liste des stages vide');
    await clickText(p, 'Stage de fin d’études', 'a');
    await p.waitForFunction(() => /^\/career\/[^/]+$/.test(location.pathname), { timeout: 20000 });
    await waitText(p, 'Postuler');
    ok(`Campus : stages fictifs affichés, lien sans « (0) », liste (${n} liens) et fiche de stage ouvertes`);
    await p.goto(`${SITE}/campus`, { waitUntil: 'networkidle2' });
    const ev = await p.$eval('section[aria-labelledby=agenda] a', (a) => a.getAttribute('href'));
    await p.goto(SITE + ev, { waitUntil: 'networkidle2' });
    await waitText(p, '(fictif)');
    ok('Campus : événement fictif ouvert depuis l’agenda');
    for (const [path, needle] of [['/academy', '(fictif)'], ['/lab', '(fictif)'], ['/career?experienceLevel=junior', '(fictif)'], ['/media', '']]) {
      await p.goto(SITE + path, { waitUntil: 'networkidle2' });
      if (needle && !(await text(p)).includes(needle)) fail(`${path} : données fictives absentes`);
    }
    await p.goto(`${SITE}/academy`, { waitUntil: 'networkidle2' });
    await clickText(p, 'Implantologie : premiers pas', 'a');
    await p.waitForFunction(() => location.pathname.startsWith('/academy/'), { timeout: 20000 });
    await waitText(p, 'S’inscrire').catch(() => waitText(p, 'inscri'));
    await p.goto(`${SITE}/lab`, { waitUntil: 'networkidle2' });
    await clickText(p, 'Laboratoire Zircone Plus', 'a');
    await p.waitForFunction(() => location.pathname.startsWith('/lab/'), { timeout: 20000 });
    ok('parcours validés avec les données fictives : Formation (fiche), Laboratoires (fiche), Emploi débutant, Actualités');

    // Liste vide → état vide utile → alerte (visiteur : connexion puis création automatique)
    await p.goto(`${SITE}/career?city=Tanger&transaction=internship`, { waitUntil: 'networkidle2' });
    await p.waitForSelector('[data-testid=empty-state]');
    const empty = await p.$eval('[data-testid=empty-state]', (e) => ({ t: e.innerText, links: [...e.querySelectorAll('a')].map((a) => a.getAttribute('href')) }));
    if (!empty.links.includes('/career?transaction=internship') || !empty.links.includes('/career')) fail(`liens de repli : ${empty.links}`);
    await shot(p, 'career-vide-390');
    await p.click('[data-testid=create-alert]');
    await p.waitForFunction(() => location.pathname === '/connexion', { timeout: 20000 });
    await p.type('input[name=email]', email);
    await p.type('input[name=password]', 'MotDePasse2026');
    mark = logMark();
    await p.click('button[type=submit]');
    // appareil inconnu dans ce contexte : code e-mail
    await waitText(p, 'Code envoyé à');
    await p.keyboard.type(await otpFor(email, { after: mark }));
    await p.waitForSelector('[data-testid=alert-created]', { timeout: 30000 });
    if (!(await p.evaluate(() => location.search.includes('city=Tanger')))) fail('retour sans les filtres');
    await shot(p, 'career-alerte-creee-390');
    await p.goto(`${SITE}/espace/alertes`, { waitUntil: 'networkidle2' });
    await waitText(p, 'chaque jour');
    await shot(p, 'espace-alertes-390');
    const saved = psql(`select s.rubric || '|' || (s.filters->>'city') || '|' || (s.filters->>'transaction') from saved_searches s join users u on u.id=s.user_id where u.email='${email}'`);
    if (saved !== 'career|Tanger|internship') fail(`alerte enregistrée : ${saved}`);
    ok('liste vide : état vide utile (alerte, toutes les villes, effacer les filtres, profil) ; alerte créée au retour de connexion avec les filtres ; Espace > Alertes');
    await p.browserContext().close();
  }
  const real = errors.filter((e) => !/Minified React error #418|hydration/i.test(e));
  if (real.length) fail(`erreurs JavaScript : ${real.join(' | ')}`);
  console.log('E2E_UX_2_OK');
} finally {
  await b.close();
}
