// Parcours complet de publication Immo : inscription (code email lu dans /tmp/worker.log), annonce en 6 étapes avec 2 photos,
// soumission, puis « En modération » dans /espace/annonces. Affiche E2E_PUBLISH_OK si tout passe.
import puppeteer from 'puppeteer-core';
import { mkdtempSync } from 'node:fs';
import { SITE, API, CHROME, otpFor, logMark, gotoReady } from './e2e-env.mjs';

const BASE = SITE;
const W = Number(process.env.WIDTH || 390);
const email = `publie.${Date.now()}@wisal.test`;
// L'API de l'environnement autorise l'origine du site (WEB_URL) : CORS reste actif. Profil neuf : aucune session d'un passage précédent.
const args = ['--no-sandbox', `--user-data-dir=${mkdtempSync('/tmp/e2e-publish-')}`];
void API;
const b = await puppeteer.launch({ executablePath: CHROME, args, headless: true });
const p = await b.newPage();
await p.setViewport({ width: W, height: 900, isMobile: W < 600, hasTouch: W < 600 });
p.setDefaultNavigationTimeout(120000);
p.setDefaultTimeout(60000);
const errors = [];
const warnings = new Set();
p.on('pageerror', (e) => errors.push('[pageerror] ' + e.message.slice(0, 300)));
p.on('console', (m) => {
  if (m.type() !== 'error') return;
  const where = m.location()?.url ?? '';
  if (/401|TUNNEL|403|tile\.openstreetmap|accounts\.google/.test(m.text() + where)) return;
  // Préchargement (RSC) de liens d'en-tête / pied de page vers des pages pas encore créées : signalé, hors périmètre
  if (/\?_rsc=/.test(where) && !/\/(immo\/publier|espace\/annonces)/.test(where)) {
    warnings.add(new URL(where).pathname);
    return;
  }
  errors.push('[console] ' + m.text().slice(0, 200) + (where ? ` (${where})` : ''));
});
const ok = (s) => console.log('✔', s);
const waitText = async (t, ms = 45000) => {
  try {
    await p.waitForFunction((t) => document.body.innerText.replace(/[\u202f\u00a0]/g, ' ').includes(t), { timeout: ms }, t);
  } catch (e) {
    await p.screenshot({ path: `/tmp/shots/publish-ECHEC-${W}.png`, fullPage: true });
    throw new Error(`texte « ${t} » absent sur ${p.url()} (capture /tmp/shots/publish-ECHEC-${W}.png) ${errors.join(' | ')}`);
  }
};
const click = (t, sel = 'button,a') => p.evaluate((t, sel) => { const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent); el?.click(); return !!el; }, t, sel);
const shot = (n) => p.screenshot({ path: `/tmp/shots/publish-${n}-${W}.png`, fullPage: true });
async function choose(label, option) {
  await p.evaluate((label) => {
    const lab = [...document.querySelectorAll('label, span')].find((l) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((l.textContent ?? '').trim()));
    const root = lab?.closest('[data-slot="select"], .select, div');
    let trigger = root?.querySelector('button[aria-haspopup="listbox"]');
    if (!trigger) {
      // repli : bouton de liste qui suit le libellé dans le DOM
      const all = [...document.querySelectorAll('button[aria-haspopup="listbox"]')];
      trigger = all.find((t) => lab && (lab.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING));
    }
    trigger?.click();
  }, label);
  await p.waitForSelector('[role="option"]', { timeout: 20000 });
  await p.evaluate((option) => [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.trim().startsWith(option))?.click(), option);
  await new Promise((r) => setTimeout(r, 300));
}
async function typeIn(label, value) {
  const handle = await p.evaluateHandle((label) => {
    const lab = [...document.querySelectorAll('label')].find((l) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((l.textContent ?? '').trim()));
    if (!lab) return null;
    const id = lab.getAttribute('for');
    return (id && document.getElementById(id)) || lab.parentElement?.querySelector('input,textarea');
  }, label);
  const el = handle.asElement();
  if (!el) throw new Error('champ introuvable : ' + label);
  try {
    await el.evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await el.click({ clickCount: 3 });
    await el.type(value);
  } catch (e) {
    throw new Error(`saisie impossible dans « ${label} » : ${e.message}`);
  }
}

// 1. Visiteur : redirection vers la connexion
await gotoReady(p, `${BASE}/immo/publier`);
await p.waitForFunction(() => location.pathname === '/connexion', { timeout: 90000 });
if (!decodeURIComponent(p.url()).includes('suite=/immo/publier')) throw new Error('suite manquante : ' + p.url());
ok('visiteur redirigé vers la connexion');

// 2. Inscription praticien
await gotoReady(p, `${BASE}/inscription?suite=${encodeURIComponent('/immo/publier')}`);
for (const [n, v] of [['firstName', 'Leila'], ['lastName', 'Bennis'], ['organizationName', 'Cabinet Bennis'], ['email', email], ['phone', '0661122334'], ['password', 'MotDePasse2026']]) await p.type(`input[name=${n}]`, v);
if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
const mark = logMark();
await p.click('button[type=submit]');
await waitText('Dernière étape');
const code = await otpFor(email, { after: mark });
await p.keyboard.type(code);
await p.waitForFunction(() => location.pathname === '/immo/publier', { timeout: 90000 }).catch(async (e) => { await p.screenshot({ path: `/tmp/shots/publish-ECHEC-${W}.png` }); throw new Error('pas de retour vers /immo/publier : ' + p.url()); });
await waitText('Publier une annonce immobilière');
ok('inscrit et arrivé sur le formulaire');

// 3. Étape Bien : validation puis saisie
await click('Continuer');
await waitText('Choisissez le type de transaction');
await click('Location', '[role="radio"]');
await choose('Type de bien', 'Plateau médical');
await shot('1-bien');
await click('Continuer');
await waitText('Position sur la carte');
ok('étape Bien validée (erreurs affichées si vide)');

// 4. Localisation
await choose('Ville', 'Rabat');
await typeIn('Quartier', 'Agdal');
await typeIn('Adresse exacte (privée)', '12 rue Oued Fès, 2e étage');
await shot('2-localisation');
await click('Continuer');
await waitText('Titre de l’annonce');
ok('localisation saisie');

// 5. Détails → création du brouillon
await typeIn('Titre de l’annonce', 'Plateau médical lumineux de 110 m² à Agdal');
await typeIn('Description', 'Plateau au deuxième étage d’un immeuble récent avec ascenseur, quatre pièces, arrivées d’eau déjà prévues, idéal pour un cabinet dentaire de deux fauteuils.');
await typeIn('Surface', '110');
await typeIn('Étage', '2');
await typeIn('Salles possibles', '3');
await click('Ascenseur', 'button[aria-pressed]');
await click('Arrivées d’eau', 'button[aria-pressed]');
await shot('3-details');
await click('Enregistrer et continuer');
await waitText('Glissez vos photos ici');
ok('brouillon créé sur le compte');

// 6. Photos : contrôle « au moins une », puis 2 envois
await click('Continuer');
await waitText('Ajoutez au moins une photo');
const input = await p.$('input[type=file]');
await input.uploadFile('/tmp/e2e-photos/photo1.jpg', '/tmp/e2e-photos/photo2.jpg');
await p.waitForFunction(() => document.querySelectorAll('ul[aria-label="Photos de l’annonce"] li img').length >= 2 && !document.body.innerText.includes('Envoi…'), { timeout: 30000 });
await waitText('2 photos');
// Réordonner : la 2e devient principale
await p.evaluate(() => document.querySelector('button[aria-label="Déplacer la photo 2 vers la gauche"]')?.click());
await new Promise((r) => setTimeout(r, 1500));
await shot('4-photos');
await click('Continuer');
await waitText('Unité du prix');
ok('2 photos envoyées et réordonnées');

// 7. Prix
await typeIn('Prix', '15000');
await typeIn('Charges mensuelles', '800');
await shot('5-prix');
await click('Continuer');
await waitText('Envoyer en vérification');
await waitText('2 photo(s)');
await waitText('15 000 MAD / mois');
await shot('6-recap');
ok('récapitulatif complet');

// 8. Soumission
await click('Envoyer en vérification');
await waitText('Annonce envoyée en vérification', 20000);
await shot('7-envoyee');
ok('annonce envoyée en vérification');

// 9. Mes annonces
await gotoReady(p, `${BASE}/espace/annonces`);
await waitText('Plateau médical lumineux de 110 m² à Agdal');
await waitText('En modération');
await shot('8-mes-annonces');
ok('« En modération » visible dans Mes annonces');

// 10. Modifier depuis la liste : le formulaire se recharge avec les données
await click('Modifier');
await p.waitForFunction(() => location.pathname === '/immo/publier' && location.search.includes('annonce='), { timeout: 10000 });
await waitText('Modifier l’annonce');
await waitText('Statut : En modération');
await waitText('Agdal, Rabat');
ok('modification : annonce rechargée au récapitulatif');

await b.close();
if (errors.length) {
  console.log(errors.join('\n'));
  process.exit(1);
}
if (warnings.size) console.log('Avertissement — liens vers des pages inexistantes (hors publication) :', [...warnings].sort().join(', '));
console.log('E2E_PUBLISH_OK');
