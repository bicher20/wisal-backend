// Parcours Finance : simulateur → demande → dépôt d'un PDF → visible dans « Mes demandes ».
import puppeteer from 'puppeteer-core';
import { SITE as BASE, CHROME, otpFor, logMark, E2E_DIR, gotoReady } from './e2e-env.mjs';
const email = `finance.${Date.now()}@wisal.test`;
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true });
const p = await b.newPage();
const W = Number(process.env.W ?? 390);
await p.setViewport(W < 600 ? { width: W, height: 844, isMobile: true, hasTouch: true } : { width: W, height: 1000 });
const errors = [];
p.on('pageerror', (e) => errors.push('[pageerror] ' + e.message.slice(0, 300)));
// Les 404 sont analysés par URL (la console ne donne pas l'adresse) : seuls les préchargements de liens du pied de page
// vers des pages d'autres rubriques encore en construction (hors /finance) sont tolérés et signalés.
p.on('console', (m) => m.type() === 'error' && !/401|TUNNEL|403|tile|status of 404/.test(m.text()) && errors.push('[console] ' + m.text().slice(0, 300)));
const ignored404 = new Set();
p.on('response', (r) => {
  if (r.status() !== 404) return;
  const u = new URL(r.url());
  if (u.searchParams.has('_rsc') && !u.pathname.startsWith('/finance')) ignored404.add(u.pathname);
  else errors.push('[404] ' + r.url());
});
const ok = (s) => console.log('✔', s);
const waitText = (t, ms = 20000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const click = (t) => p.evaluate((t) => { const el = [...document.querySelectorAll('button,a,[role=option],[role=tab]')].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent); el?.click(); return !!el; }, t);
try {
  // 1. Simulateur : changer le montant au clavier, la mensualité se met à jour
  await gotoReady(p, `${BASE}/finance`);
  const before = await p.$eval('[data-testid=monthly]', (e) => e.textContent);
  const input = (await p.$$('input[inputmode]'))[0];
  await input.click({ clickCount: 3 });
  await input.type('800000');
  await p.keyboard.press('Tab');
  await p.waitForFunction((b) => document.querySelector('[data-testid=monthly]')?.textContent !== b, { timeout: 5000 }, before);
  ok(`simulateur réactif (${before} → ${await p.$eval('[data-testid=monthly]', (e) => e.textContent)})`);
  await click('Leasing');
  await waitText('Rachat en fin de contrat');
  ok('onglet leasing (valeur résiduelle affichée)');
  await click('Crédit bancaire');
  await click('Demander ce financement');
  await p.waitForFunction(() => location.pathname === '/finance/demande', { timeout: 10000 });
  if (!p.url().includes('montant=800000')) throw new Error('simulation non transmise : ' + p.url());
  await waitText('Votre simulation est conservée');
  ok('demande : simulation conservée, compte demandé');
  // 2. Inscription sur place (parcours-17, 20/12) : formulaire et code e-mail dans la page de demande, sans la quitter
  await p.waitForSelector('[data-testid=finance-inline-register] input[name=firstName]');
  for (const [n, v] of [['firstName', 'Imane'], ['lastName', 'Tahiri'], ['organizationName', 'Cabinet Tahiri'], ['email', email], ['phone', '0662223344'], ['password', 'MotDePasse2026']]) await p.type(`input[name=${n}]`, v);
  if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
  const mark = logMark();
  await p.click('button[type=submit]');
  await waitText('Dernière étape');
  const code = await otpFor(email, { after: mark });
  await p.keyboard.type(code);
  await p.waitForFunction(() => location.pathname === '/finance/demande' && location.search.includes('montant=800000'), { timeout: 20000 });
  await waitText('Que voulez-vous financer');
  ok('inscrit et revenu sur la demande');
  // 3. Étape projet
  const amount = await p.$eval('input[name=amount]', (e) => e.value);
  if (!/800/.test(amount.replace(/\s/g, ''))) throw new Error('montant non prérempli : ' + amount);
  // Listes déroulantes visibles, relues avant chaque clic ; le choix est cliqué parmi les options de la liste
  // (depuis le 18/12 la rubrique s'appelle aussi « Équipement » dans le menu : un clic sur le texte seul ouvrirait /equip)
  const openSelect = (i) => p.evaluate((i) => [...document.querySelectorAll('button[aria-haspopup="listbox"]')].filter((e) => e.offsetParent)[i].click(), i);
  const pickOption = async (t) => { if (!(await p.evaluate((t) => { const o = [...document.querySelectorAll('[role=option]')].find((x) => x.textContent?.trim().startsWith(t)); o?.click(); return !!o; }, t))) throw new Error('option introuvable : ' + t); };
  await openSelect(0); await new Promise((r) => setTimeout(r, 400)); await pickOption('Équipement'); await new Promise((r) => setTimeout(r, 300));
  await openSelect(1); await new Promise((r) => setTimeout(r, 400)); await pickOption('En cours d’installation'); await new Promise((r) => setTimeout(r, 300));
  await p.screenshot({ path: `/tmp/shots/fin-projet-${W}.png`, fullPage: true });
  await p.type('input[name=city]', 'Rabat');
  await click('Continuer vers les pièces');
  await waitText('Ajoutez vos pièces justificatives');
  await waitText('Prévisionnel d’activité');
  ok('demande créée, liste des pièces selon la situation');
  await p.screenshot({ path: `/tmp/shots/fin-docs-${W}.png`, fullPage: true });
  // 4. Dépôt d'un PDF
  const file = await p.$('input[type=file]');
  await file.uploadFile(`${E2E_DIR}/test-releve.pdf`);
  await waitText('Envoyé');
  ok('PDF déposé (progression puis « Envoyé »)');
  // fichier refusé côté navigateur
  await click('Envoyer mon dossier');
  await waitText('Dossier transmis');
  ok('dossier transmis');
  // 5. Visible dans « Mes demandes »
  await gotoReady(p, `${BASE}/espace/demandes`);
  await waitText('Demande de financement');
  ok('visible dans « Mes demandes »');
  if (errors.length) { console.log(errors.join('\n')); throw new Error('erreurs dans la console'); }
  if (ignored404.size) console.log('(liens hors Finance encore absents : ' + [...ignored404].join(', ') + ')');
  console.log('E2E_FINANCE_OK');
} catch (e) {
  console.log('ÉCHEC :', e.message);
  if (errors.length) console.log(errors.join('\n'));
  await p.screenshot({ path: '/tmp/shots/fin-fail.png', fullPage: true });
  process.exitCode = 1;
} finally {
  await b.close();
}
