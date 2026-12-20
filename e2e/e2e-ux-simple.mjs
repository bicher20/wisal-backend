// e2e des simplifications UX du 18/12 (agent UX-SIMPLE) : inscription (correction d'email, mot de passe affichable,
// « Modifier l'adresse » depuis l'écran du code), retour à la page après « Se connecter », actions rapides de l'espace,
// laboratoire habituel présélectionné, cibles tactiles ≥ 44 px sur mobile.
import puppeteer from 'puppeteer-core';
import { SITE, CHROME, SHOTS, apiClient, otpFor, logMark, psql, sleep, gotoReady } from './e2e-env.mjs';

const ok = (s) => console.log('✔', s);
const fail = (s) => { throw new Error(s); };
const stamp = Date.now();
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu'], headless: true });
const errors = [];
const page = async (w = 390, fresh = false) => {
  const p = fresh ? await (await b.createBrowserContext()).newPage() : await b.newPage();
  await p.setViewport({ width: w, height: 844, isMobile: w < 600, hasTouch: w < 600 });
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  return p;
};
const text = (p) => p.evaluate(() => document.body.innerText);
const waitText = (p, t, timeout = 15000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, t);
const clickText = (p, t, sel = 'button,a') => p.evaluate((t, sel) => { const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent); el?.click(); return !!el; }, t, sel);

try {
  // 1. Inscription : correction d'email proposée, mot de passe affichable
  const p = await page();
  await gotoReady(p, `${SITE}/inscription`);
  await p.type('input[name=firstName]', 'Salma');
  await p.type('input[name=lastName]', 'Idrissi');
  await p.type('input[name=organizationName]', 'Cabinet Idrissi');
  const email = `ux.e2e.${stamp}@gmial.com`;
  await p.type('input[name=email]', email);
  await p.click('input[name=phone]');
  await waitText(p, 'Vouliez-vous dire');
  if (!(await text(p)).includes(`ux.e2e.${stamp}@gmail.com`)) fail('suggestion gmail.com absente');
  await clickText(p, 'Corriger', 'button');
  await sleep(200);
  const corrected = await p.$eval('input[name=email]', (e) => e.value);
  if (corrected !== `ux.e2e.${stamp}@gmail.com`) fail(`email non corrigé : ${corrected}`);
  ok('faute de frappe dans l’email détectée et corrigée en un toucher (gmial.com → gmail.com)');
  // remet un domaine de test pour recevoir le code dans le journal du worker
  const real = `ux.e2e.${stamp}@wisal.test`;
  await p.click('input[name=email]', { clickCount: 3 });
  await p.type('input[name=email]', real);
  await p.type('input[name=phone]', '0612345678');
  await p.type('input[name=password]', 'MotDePasse2026');
  if ((await p.$eval('input[name=password]', (e) => e.type)) !== 'password') fail('mot de passe visible par défaut');
  await p.click('button[aria-label="Afficher le mot de passe"]');
  if ((await p.$eval('input[name=password]', (e) => e.type)) !== 'text') fail('bouton Afficher sans effet');
  await p.click('button[aria-label="Masquer le mot de passe"]');
  ok('mot de passe affichable puis masqué');
  // cibles tactiles du formulaire (mobile)
  const heights = await p.evaluate(() => ({
    submit: document.querySelector('button[type=submit]').getBoundingClientRect().height,
    toggle: document.querySelector('button[aria-pressed]').getBoundingClientRect().height,
    footer: Math.min(...[...document.querySelectorAll('footer li a')].map((a) => a.getBoundingClientRect().height)),
    footerLinks: document.querySelectorAll('footer li a').length,
  }));
  if (heights.submit < 44 || heights.toggle < 44 || heights.footer < 44) fail(`cibles < 44 px : ${JSON.stringify(heights)}`);
  if (heights.footerLinks < 21) fail(`pied de page incomplet (${heights.footerLinks} liens)`);
  ok(`cibles tactiles ≥ 44 px (bouton ${heights.submit}, afficher ${heights.toggle}, pied de page ${heights.footer}) ; 12 rubriques dans le pied de page`);
  if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
  const mark = logMark();
  await p.click('button[type=submit]');
  await waitText(p, 'Dernière étape');
  await clickText(p, 'Modifier l’adresse', 'button');
  await p.waitForSelector('input[name=firstName]');
  const kept = await p.evaluate(() => ['firstName', 'organizationName', 'email', 'phone'].map((n) => document.querySelector(`input[name=${n}]`)?.value));
  if ((await p.$eval('input[name=password]', (e) => e.value)) !== 'MotDePasse2026') fail('mot de passe perdu');
  if (kept[0] !== 'Salma' || kept[1] !== 'Cabinet Idrissi' || kept[2] !== real || kept[3] !== '0612345678') fail(`saisie perdue : ${kept}`);
  ok('« Modifier l’adresse » ramène au formulaire déjà rempli');
  if (await p.$('input[name=acceptTerms]')) { if (!(await p.$eval('input[name=acceptTerms]', (el) => el.checked))) fail('case CGU décochée au retour'); }
  else if (!(await p.$('[data-testid=terms-notice] a[href="/conditions"]'))) fail('mention CGU absente sous le bouton');
  await p.click('button[type=submit]');
  await waitText(p, 'Dernière étape');
  await p.keyboard.type(await otpFor(real, { after: mark }));
  await p.waitForFunction(() => location.pathname === '/espace', { timeout: 20000 });
  await waitText(p, 'Que voulez-vous faire');
  const first = await p.evaluate(() => document.querySelector('[aria-labelledby=actions-rapides] li a')?.getAttribute('href'));
  if (first !== '/immo') fail(`action principale praticien inattendue : ${first}`);
  await p.screenshot({ path: `${SHOTS}/ux-espace-praticien-390.png`, fullPage: true });
  ok('inscrit, espace avec « Que voulez-vous faire ? » (praticien)');

  // 2. Laboratoire habituel présélectionné : un premier bon via l'API, puis nouveau bon
  const labId = psql("select organization_id from lab_profiles p join organizations o on o.id=p.organization_id where p.published and o.verified_at is not null order by p.created_at limit 1");
  if (!labId) fail('aucun laboratoire vérifié publié dans la base');
  const c = apiClient();
  const m2 = logMark();
  const login = await c('/api/auth/login', { body: { email: real, password: 'MotDePasse2026' } });
  if (login?.step === 'email_otp') await c('/api/auth/login/verify', { body: { code: await otpFor(real, { after: m2 }) } });
  await c('/api/lab/orders', { body: { labOrganizationId: labId, patientRef: 'UX-01', workType: 'couronne', teeth: [11], material: null, shadeSystem: null, shade: null, dueDate: null, notes: '' } });
  await gotoReady(p, `${SITE}/espace/lab/nouveau`);
  await waitText(p, 'votre dernier laboratoire');
  ok('nouveau bon : laboratoire habituel présélectionné');
  if (await p.evaluate(() => [...document.querySelectorAll('button')].some((x) => x.textContent?.trim() === 'Rechercher'))) fail('bouton « Rechercher » encore présent');
  ok('recherche de laboratoire au fil de la frappe (plus de bouton « Rechercher »)');
  await p.close();

  // 3. « Se connecter » depuis une page : retour à cette page
  const v = await page(1440, true); // visiteur : contexte sans cookies
  const slug = psql("select slug from supply_products where status='active' limit 1");
  await gotoReady(v, `${SITE}/supply/${slug}`);
  await v.waitForFunction(() => [...document.querySelectorAll('header a')].some((a) => a.textContent?.trim() === 'Se connecter' && a.offsetParent), { timeout: 15000 });
  await clickText(v, 'Se connecter', 'header a');
  await v.waitForFunction(() => location.pathname === '/connexion', { timeout: 15000 });
  const suite = new URL(v.url()).searchParams.get('suite');
  if (suite !== `/supply/${slug}`) fail(`suite attendue /supply/${slug}, reçue ${suite}`);
  ok('« Se connecter » de l’en-tête : retour prévu à la fiche consultée');
  // email repris sur « Mot de passe oublié » (formulaire rendu dans le navigateur : on attend le champ)
  await v.waitForSelector('input[name=email]', { timeout: 15000 });
  await v.type('input[name=email]', 'karim@wisal.test');
  await clickText(v, 'Mot de passe oublié', 'a');
  await v.waitForFunction(() => location.pathname === '/mot-de-passe-oublie', { timeout: 15000 });
  await v.waitForFunction(() => document.querySelector('input[name=email]')?.value === 'karim@wisal.test', { timeout: 10000 });
  ok('« Mot de passe oublié » reprend l’email saisi');
  await v.close();
  if (errors.length) fail('erreurs navigateur : ' + errors.join(' | '));
  console.log('E2E_UX_SIMPLE_OK');
} finally {
  await b.close();
}
