// E2E Career : le recruteur publie une offre → le candidat postule avec son CV → le recruteur débloque un profil de la CVthèque
// avec des crédits → change le statut de la candidature. Environnement : voir e2e-env.mjs.
import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';
import { SITE, CHROME, psql as sql, otpFor, logMark, gotoReady } from './e2e-env.mjs';

const stamp = Date.now();
const ok = (s) => console.log('✔', s);
const pdfPath = '/tmp/cv-e2e.pdf';
writeFileSync(pdfPath, '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true, protocolTimeout: 600_000 });
async function page(mobile = false) {
  const ctx = await b.createBrowserContext();
  const p = await ctx.newPage();
  p.setDefaultTimeout(180_000);
  p.setDefaultNavigationTimeout(300_000);
  await p.setViewport(mobile ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1366, height: 900 });
  p.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)));
  p.on('console', (m) => m.type() === 'error' && !/401|TUNNEL|403|404/.test(m.text()) && console.log('[console]', m.text().slice(0, 300)));
  return p;
}
const waitText = (p, t) => p.waitForFunction((t) => document.body.innerText.includes(t), {}, t);
const clickText = (p, t) => p.evaluate((t) => { const el = [...document.querySelectorAll('button,a,[role=option],[role=tab]')].find((x) => x.textContent?.trim().startsWith(t) && (x.offsetParent || x.getAttribute('role') === 'option')); if (!el) throw new Error('introuvable: ' + t); el.click(); }, t);

async function signup(p, email, accountType, extra = {}) {
  await gotoReady(p, `${SITE}/inscription`);
  if (accountType !== 'practitioner') {
    await p.click('button[aria-haspopup="listbox"]');
    await new Promise((r) => setTimeout(r, 500));
    await clickText(p, extra.typeLabel);
    await new Promise((r) => setTimeout(r, 300));
  }
  const fields = { firstName: extra.firstName, lastName: extra.lastName, email, phone: extra.phone, password: 'MotDePasse2026', ...(extra.org ? { organizationName: extra.org } : {}) };
  for (const [n, v] of Object.entries(fields)) await p.type(`input[name=${n}]`, v);
  if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
  const mark = logMark();
  await p.click('button[type=submit]');
  await waitText(p, 'Dernière étape');
  const code = await otpFor(email, { after: mark, timeoutMs: 120000 });
  await p.keyboard.type(code);
  await p.waitForFunction(() => !location.pathname.startsWith('/inscription'));
}

// 1. Recruteur : inscription, structure vérifiée (publication directe), publication de l'offre
const rec = await page();
const recEmail = `dr.e2e.${stamp}@wisal.test`;
await signup(rec, recEmail, 'practitioner', { firstName: 'Hind', lastName: 'Tazi', phone: '0661000001', org: `Cabinet Sourire ${stamp}` });
sql(`update organizations set verification_status='approved', verified_at=now() where name='Cabinet Sourire ${stamp}'`);
ok('recruteur inscrit (structure vérifiée)');
await gotoReady(rec, `${SITE}/espace/career/offres/nouvelle`);
await rec.waitForSelector('input[name=title]');
await rec.type('input[name=title]', `Assistante dentaire confirmée ${stamp}`);
async function pick(p, labelText, optionText) {
  const btn = await p.evaluateHandle((l) => { const lab = [...document.querySelectorAll('label, span')].find((x) => x.textContent?.trim() === l); const root = lab?.closest('[data-slot="select"], .select, div'); return root?.querySelector('button[aria-haspopup="listbox"]') ?? lab?.parentElement?.querySelector('button[aria-haspopup="listbox"]') ?? null; }, labelText);
  if (!btn.asElement()) throw new Error('select introuvable: ' + labelText);
  await btn.asElement().click(); // vrai clic (pointeur) : react-aria ignore les .click() programmatiques en mode tactile
  await p.waitForSelector('[role=option]', { visible: true, timeout: 15000 });
  const opt = await p.evaluateHandle((t) => [...document.querySelectorAll('[role=option]')].find((o) => o.textContent?.trim().startsWith(t)) ?? null, optionText);
  if (!opt.asElement()) throw new Error('option introuvable: ' + optionText);
  await opt.asElement().evaluate((o) => o.scrollIntoView({ block: 'center' }));
  await new Promise((r) => setTimeout(r, 300)); // laisser la liste se stabiliser avant de cliquer
  await opt.asElement().click();
  await p.waitForFunction(() => !document.querySelector('[role=listbox]'), { timeout: 15000 });
  const shown = await btn.asElement().evaluate((b) => b.textContent?.trim() ?? '');
  if (!shown.startsWith(optionText)) throw new Error(`« ${labelText} » : « ${shown} » sélectionné au lieu de « ${optionText} »`);
}
await pick(rec, 'Métier', 'Assistant(e) dentaire');
await pick(rec, 'Type de contrat', 'CDI');
await pick(rec, 'Expérience demandée', 'Confirmé(e)');
await pick(rec, 'Ville', 'Casablanca');
await rec.type('textarea[name=description]', 'Cabinet moderne à Maârif recherche une assistante dentaire : accueil des patients, aide au fauteuil, stérilisation, gestion des rendez-vous. Poste stable.');
await rec.type('input[name=price]', '5000');
await clickText(rec, 'Publier l’offre');
await rec.waitForFunction(() => /\/espace\/career\/offres\/[0-9a-f-]{36}/.test(location.pathname));
await waitText(rec, 'En ligne');
const jobId = rec.url().split('/').pop();
const slug = sql(`select slug from listings where id='${jobId}'`);
ok(`offre publiée (${slug})`);
await rec.screenshot({ path: '/tmp/shots/career-recruteur-offre.png' });

// 2. Candidate (mobile) : inscription, profil + CV (visible dans la CVthèque), candidature depuis l'offre publique
const can = await page(true);
const canEmail = `salma.e2e.${stamp}@wisal.test`;
await signup(can, canEmail, 'candidate', { typeLabel: 'Candidat à un emploi', firstName: 'Salma', lastName: 'Alaoui', phone: '0670000002' });
await gotoReady(can, `${SITE}/espace/career/profil`);
await can.waitForSelector('input[name=headline]');
await can.type('input[name=headline]', 'Assistante dentaire, 5 ans en omnipratique');
await pick(can, 'Métier', 'Assistant(e) dentaire');
await pick(can, 'Niveau d’expérience', 'Confirmé(e)');
await pick(can, 'Ville', 'Casablanca');
await can.screenshot({ path: '/tmp/shots/career-profil-avant.png' });
const radioBox = await can.evaluateHandle(() => document.querySelector('input[name=visibility][value=searchable]')?.closest('label') ?? [...document.querySelectorAll('label,div')].find((e) => e.textContent?.trim().startsWith('Visible dans la CVthèque')));
await radioBox.asElement().click();
await can.waitForFunction(() => document.querySelector('input[name=visibility][value=searchable]')?.checked, { timeout: 15000 });
await clickText(can, 'Enregistrer mon profil');
await waitText(can, 'Profil enregistré');
const cvInput = await can.waitForSelector('input[type=file]');
await cvInput.uploadFile(pdfPath);
await waitText(can, 'CV enregistré');
ok('profil candidat + CV enregistrés (CVthèque)');
await can.screenshot({ path: '/tmp/shots/career-profil-mobile.png', fullPage: true });

// Une 2e candidate visible dans la CVthèque, qui ne postule pas (pour le déblocage payant)
const can2 = await page();
const can2Email = `nora.e2e.${stamp}@wisal.test`;
await signup(can2, can2Email, 'candidate', { typeLabel: 'Candidat à un emploi', firstName: 'Nora', lastName: 'Idrissi', phone: '0670000003' });
const can2Id = sql(`select id from users where email='${can2Email}'`);
sql(`insert into candidate_profiles (user_id, headline, profession, experience_level, years_experience, city, visibility) values ('${can2Id}', 'Assistante dentaire bilingue ${stamp}', 'dental_assistant', 'junior', 1, 'Casablanca', 'searchable')`);
ok('deuxième profil dans la CVthèque');

await gotoReady(can, `${SITE}/career/${slug}`);
await waitText(can, 'Postuler à cette offre');
await can.screenshot({ path: '/tmp/shots/career-offre-mobile.png' });
await clickText(can, 'Envoyer ma candidature');
await waitText(can, 'Candidature envoyée');
ok('candidature envoyée avec le CV du profil');

// 3. Recruteur : candidature reçue → statut ; CVthèque → déblocage avec crédits
await gotoReady(rec, `${SITE}/espace/career/offres/${jobId}`);
await waitText(rec, 'Salma Alaoui');
await clickText(rec, 'Salma Alaoui');
await rec.waitForFunction(() => location.pathname.includes('/candidatures-recues/'));
await waitText(rec, canEmail);
await clickText(rec, 'Entretien');
await waitText(rec, 'Candidature mise à jour');
ok('statut « Entretien » appliqué');
await rec.screenshot({ path: '/tmp/shots/career-candidature-recue.png' });

const before = Number(sql(`select coalesce(sum(amount),0) from credit_transactions t join users u on u.id=t.user_id where u.email='${recEmail}'`));
await gotoReady(rec, `${SITE}/espace/career/cvtheque`);
await waitText(rec, `Assistante dentaire bilingue ${stamp}`);
await rec.evaluate((h) => { const card = [...document.querySelectorAll('li')].find((li) => li.textContent?.includes(h)); [...card.querySelectorAll('button')].find((x) => x.textContent?.includes('débloquer'))?.click(); }, `Assistante dentaire bilingue ${stamp}`);
await waitText(rec, 'Débloquer ce profil');
await rec.screenshot({ path: '/tmp/shots/career-cvtheque-modal.png' });
await clickText(rec, 'Débloquer (');
await waitText(rec, can2Email);
const after = Number(sql(`select coalesce(sum(amount),0) from credit_transactions t join users u on u.id=t.user_id where u.email='${recEmail}'`));
if (before - after !== 1) throw new Error(`débit attendu 1, obtenu ${before - after}`);
ok(`profil débloqué : coordonnées visibles, 1 crédit débité (${before} → ${after})`);

// 4. La candidate voit le nouveau statut
await gotoReady(can, `${SITE}/espace/career/candidatures`);
await waitText(can, 'Entretien');
ok('la candidate voit « Entretien » dans ses candidatures');
await can.screenshot({ path: '/tmp/shots/career-candidatures-mobile.png' });
await b.close();
console.log('E2E_CAREER_OK');
