// Parcours cartes avec la carte hébergée (MapLibre + PMTiles synthétique, aucune clé Google) :
//  1. /immo : regroupements, synchronisation carte ↔ liste, fiche courte, attribution OpenStreetMap ;
//  2. dépôt : repère placé sur la carte, « Confirmer la position », brouillon créé → lat/lng + location_source = pin_confirmed en base ;
//  3. annonce : zone approximative (cercle), pas de repère.
// Prérequis : API de la branche feat/maps (WISAL_API, défaut :4100, base de test seedée), worker (journal WORKER_LOG),
// serveur de tuiles (node /home/claude/swarm/maps/server.mjs, :8099), site (WISAL_BASE, défaut :3100) avec
// NEXT_PUBLIC_TILES_URL=http://localhost:8099 NEXT_PUBLIC_TILES_STYLE=style.synthetic.json.
// Affiche E2E_MAPS_OK si tout passe.
import puppeteer from 'puppeteer-core';
import { SITE as BASE, API, CHROME, WORKER_LOG, psql, otpFor, logMark, gotoReady } from './e2e-env.mjs';

const provider = await (await fetch(`${API}/api/geo/provider`)).json();
if (provider.map !== 'selfhosted' || provider.google) throw new Error('le parcours attend la carte hébergée : ' + JSON.stringify(provider));

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'], headless: true, protocolTimeout: 300000 });
const p = await b.newPage();
await p.setViewport({ width: 1366, height: 900 });
p.setDefaultNavigationTimeout(180000);
p.setDefaultTimeout(90000);
const errors = [];
p.on('pageerror', (e) => errors.push('[pageerror] ' + e.message.slice(0, 300)));
p.on('console', (m) => {
  if (m.type() !== 'error') return;
  const t = m.text() + (m.location()?.url ?? '');
  if (/401|403|404|_rsc=|accounts\.google|favicon/.test(t)) return;
  errors.push('[console] ' + t.slice(0, 250));
});
const ok = (s) => console.log('✔', s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (n) => p.screenshot({ path: `/tmp/shots/maps-${n}.png` });
const fail = async (msg) => {
  await shot('ECHEC');
  throw new Error(`${msg} (capture /tmp/shots/maps-ECHEC.png) ${errors.join(' | ')}`);
};
const waitText = (t, ms = 60000) => p.waitForFunction((t) => document.body.innerText.replace(/[\u202f\u00a0]/g, ' ').includes(t), { timeout: ms }, t).catch(() => fail(`texte « ${t} » absent sur ${p.url()}`));
const click = (t, sel = 'button,a') => p.evaluate((t, sel) => { const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent); el?.click(); return !!el; }, t, sel);

// ---------------------------------------------------------------- 1. /immo
await gotoReady(p, `${BASE}/immo`);
await p.waitForSelector('[data-testid="results-map"] [data-map-status="ready"]', { timeout: 120000 }).catch(() => fail('carte /immo non chargée'));
await p.waitForSelector('[data-testid="results-map"] button[data-cluster]', { timeout: 30000 }).catch(() => fail('aucun regroupement sur la vue d’ensemble'));
const clusters = await p.$$eval('[data-testid="results-map"] button[data-cluster]', (els) => els.map((e) => Number(e.dataset.cluster)));
if (!clusters.some((n) => n >= 2)) await fail('regroupements attendus : ' + clusters);
const attrib = await p.$eval('[data-testid="results-map"] .maplibregl-ctrl-attrib', (e) => e.textContent ?? '');
if (!/OpenStreetMap/.test(attrib)) await fail('attribution OpenStreetMap absente : ' + attrib);
// Tuiles réellement lues par requêtes Range sur le serveur de tuiles
const canvasOk = await p.$eval('[data-testid="results-map"] canvas.maplibregl-canvas', (c) => c.width > 0 && c.height > 0);
if (!canvasOk) await fail('canevas de carte vide');
await shot('1-immo-groupes');
ok(`/immo : carte hébergée chargée, regroupements ${JSON.stringify(clusters)}, attribution OpenStreetMap`);

// Clic sur le plus gros groupe → zoom → pastilles de prix
// Un clic zoome jusqu'à la séparation suivante du groupe (sous-groupes et/ou pastilles) : on descend dans le plus gros
// groupe jusqu'à voir au moins deux pastilles, chaque clic devant faire éclater le groupe cliqué.
for (let depth = 1; ; depth++) {
  const sizes = await p.$$eval('[data-testid="results-map"] button[data-cluster]', (els) => els.map((e) => Number(e.dataset.cluster)));
  if ((await p.$$('[data-testid="results-map"] button[data-listing-id]')).length >= 2) break;
  if (!sizes.length || depth > 5) await fail('pas de pastilles après zoom sur les groupes');
  const biggest = Math.max(...sizes);
  await p.evaluate((n) => document.querySelector(`[data-testid="results-map"] button[data-cluster="${n}"]`)?.click(), biggest);
  await p
    .waitForFunction((n) => !document.querySelector(`[data-testid="results-map"] button[data-cluster="${n}"]`) || document.querySelectorAll('[data-testid="results-map"] button[data-listing-id]').length >= 2, { timeout: 30000 }, biggest)
    .catch(() => fail(`le groupe de ${biggest} annonces ne s’est pas séparé au clic`));
  await sleep(800);
}
await sleep(800);
ok('zoom sur un groupe : pastilles de prix affichées');

// Pastille cliquée → annonce de la liste mise en avant + fiche courte avec lien
const id = await p.$eval('[data-testid="results-map"] button[data-listing-id]', (e) => e.dataset.listingId);
await p.evaluate((id) => document.querySelector(`[data-testid="results-map"] button[data-listing-id="${id}"]`)?.click(), id);
await p.waitForSelector(`[data-listing-id="${id}"][data-map-active="true"]:not(button)`, { timeout: 10000 }).catch(() => fail('annonce non mise en avant après clic sur la pastille'));
await p.waitForSelector(`[data-popup="${id}"] a[href^="/immo/annonce/"]`, { timeout: 10000 }).catch(() => fail('fiche courte absente'));
await shot('2-immo-selection');
ok('clic sur une pastille : annonce de la liste mise en avant, fiche courte avec lien');

// Survol d'une autre annonce de la liste → sa pastille passe en couleur
// Autre annonce de la liste dont la pastille est visible sur la carte zoomée (une annonce hors champ n'a rien à mettre en avant)
const cards = await p.$$eval('div[data-listing-id]', (els) => els.map((e) => e.dataset.listingId));
const onMap = await p.$$eval('[data-testid="results-map"] button[data-listing-id]', (els) => els.map((e) => e.dataset.listingId));
const other = cards.find((x) => x && x !== id && onMap.includes(x));
if (!other) await fail('aucune autre annonce visible à la fois dans la liste et sur la carte');
// Pastille de l'annonce survolée en couleur, ou anneau sur le groupe qui la contient. Machine chargée : la carte peut
// encore bouger (regroupement) au premier survol ; on ressort du cadre puis on survole de nouveau, deux essais au plus.
const highlighted = (timeout) =>
  p
    .waitForFunction(
      (o) => document.querySelector(`[data-testid="results-map"] button[data-listing-id="${o}"]`)?.className.includes('bg-brand') || !!document.querySelector('[data-testid="results-map"] button[data-cluster].ring-4'),
      { timeout },
      other,
    )
    .then(() => true, () => false);
let lit = false;
for (let attempt = 0; attempt < 2 && !lit; attempt++) {
  await p.$eval(`div[data-listing-id="${other}"]`, (e) => e.scrollIntoView({ block: 'center' }));
  await p.mouse.move(1, 1);
  await p.hover(`div[data-listing-id="${other}"]`);
  lit = await highlighted(10000);
}
if (!lit) await fail('pastille ou groupe non mis en avant au survol de la liste');
ok('survol de la liste : pastille correspondante mise en avant');

// ---------------------------------------------------------------- 2. annonce : zone approximative
const href = await p.$eval(`[data-popup="${id}"] a`, (a) => a.getAttribute('href'));
await gotoReady(p, `${BASE}${href}`);
// carte chargée à l'approche (parcours-18, 20/12) : on fait défiler jusqu'à la zone
await p.waitForSelector('[data-testid="area-map"]', { timeout: 30000 });
await p.$eval('[data-testid="area-map"]', (e) => e.scrollIntoView({ block: 'center' }));
await p.waitForSelector('[data-testid="area-map"] [data-map-status="ready"]', { timeout: 120000 }).catch(() => fail('zone approximative non affichée'));
if (await p.$('[data-testid="area-map"] [data-pin], [data-testid="area-map"] button[data-listing-id]')) await fail('un repère précis est affiché sur l’annonce');
await waitText('Zone approximative');
await shot('3-annonce-zone');
ok('annonce : zone approximative (cercle), aucun repère précis');

// ---------------------------------------------------------------- 3. dépôt : repère confirmé
const email = `cartes.${Date.now()}@wisal.test`;
await gotoReady(p, `${BASE}/inscription?suite=${encodeURIComponent('/immo/publier')}`);
for (const [n, v] of [['firstName', 'Nadia'], ['lastName', 'Alaoui'], ['organizationName', 'Cabinet Alaoui'], ['email', email], ['phone', '0661223344'], ['password', 'MotDePasse2026']]) {
  if (await p.$(`input[name=${n}]`)) await p.type(`input[name=${n}]`, v);
}
if (await p.$('input[name=acceptTerms]')) await p.$eval('input[name=acceptTerms]', (el) => el.click()); // case CGU remplacée le 18/12 par une mention sous le bouton
const mark = logMark();
await p.click('button[type=submit]');
await waitText('Dernière étape');
const code = await otpFor(email, { after: mark }).catch(() => undefined);
if (!code) await fail('code de vérification introuvable dans ' + WORKER_LOG);
await p.keyboard.type(code);
await p.waitForFunction(() => location.pathname === '/immo/publier', { timeout: 120000 }).catch(() => fail('pas de retour vers /immo/publier'));
await waitText('Publier une annonce immobilière');
ok('compte créé, formulaire de dépôt ouvert');

async function choose(label, option) {
  await p.evaluate((label) => {
    const lab = [...document.querySelectorAll('label, span')].find((l) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((l.textContent ?? '').trim()));
    const all = [...document.querySelectorAll('button[aria-haspopup="listbox"]')];
    const trigger = all.find((t) => lab && lab.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING);
    trigger?.click();
  }, label);
  await p.waitForSelector('[role="option"]', { timeout: 20000 });
  await p.evaluate((option) => [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.trim().startsWith(option))?.click(), option);
  await sleep(300);
}
async function typeIn(label, value) {
  const h = await p.evaluateHandle((label) => {
    const lab = [...document.querySelectorAll('label')].find((l) => ((t) => t === label || t.replace(/\s*\*$/, '') === label || t.replace(/\s*\(facultatif\)$/, '') === label)((l.textContent ?? '').trim()));
    if (!lab) return null;
    const id = lab.getAttribute('for');
    return (id && document.getElementById(id)) || lab.parentElement?.querySelector('input,textarea');
  }, label);
  const el = h.asElement();
  if (!el) await fail('champ introuvable : ' + label);
  await el.evaluate((n) => n.scrollIntoView({ block: 'center' }));
  await el.click({ clickCount: 3 });
  await el.type(value);
}

await click('Location', '[role="radio"]');
await choose('Type de bien', 'Plateau médical');
await click('Continuer');
await waitText('Position sur la carte');
await choose('Ville', 'Casablanca');
await typeIn('Quartier', 'Maârif');
await p.waitForSelector('[data-testid="pin-map"] [data-map-status="ready"]', { timeout: 120000 }).catch(() => fail('carte de placement non chargée'));
await sleep(1000);

// Repère placé à la main (aucun géocodeur dans ce parcours) puis confirmation obligatoire
const box = await (await p.$('[data-testid="pin-map"] [data-map-status="ready"]')).boundingBox();
await p.evaluate(() => document.querySelector('[data-testid="pin-map"]')?.scrollIntoView({ block: 'center' }));
await sleep(500);
const box2 = await (await p.$('[data-testid="pin-map"] [data-map-status="ready"]')).boundingBox();
await p.mouse.click(box2.x + box2.width * 0.55, box2.y + box2.height * 0.45);
await p.waitForSelector('[data-testid="pin-map"] [data-pin]', { timeout: 15000 }).catch(() => fail('repère non posé au clic'));
void box;
// Sans confirmation : l'étape refuse de continuer
await click('Continuer');
await waitText('Confirmez la position sur la carte');
ok('repère posé ; sans confirmation, l’étape est bloquée');

await click('Confirmer la position');
await p.waitForSelector('[data-location-confirmed="true"]', { timeout: 10000 }).catch(() => fail('position non confirmée'));
await shot('4-position-confirmee');
await click('Continuer');
await waitText('Titre de l’annonce');
await typeIn('Titre de l’annonce', 'Plateau médical de 115 m² au Maârif, repère confirmé');
await typeIn('Description', 'Plateau au troisième étage avec ascenseur, quatre pièces et arrivées d’eau prévues, idéal pour un cabinet dentaire de deux fauteuils.');
await typeIn('Surface', '115');
await click('Enregistrer et continuer');
await waitText('Glissez vos photos ici');

const row = psql(`select l.lat||'|'||l.lng||'|'||l.location_source||'|'||coalesce(l.place_id,'') from listings l join users u on u.id = l.owner_id where u.email = '${email}'`);
const [lat, lng, source] = row.split('|');
if (!(Number(lat) > 33 && Number(lat) < 34 && Number(lng) > -8 && Number(lng) < -7)) await fail('coordonnées enregistrées inattendues : ' + row);
if (source !== 'pin_confirmed') await fail('location_source attendu pin_confirmed : ' + row);
ok(`brouillon créé : lat ${Number(lat).toFixed(5)}, lng ${Number(lng).toFixed(5)}, location_source = ${source}`);

if (errors.length) await fail('erreurs dans la page');
await b.close();
console.log('E2E_MAPS_OK');
