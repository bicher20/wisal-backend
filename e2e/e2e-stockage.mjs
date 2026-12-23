// E2E stockage léger : vrai site, vraie API, vrai worker, vrai disque.
//  1. Candidat (navigateur) : la limite du CV réglée dans l'admin est affichée et appliquée ; un CV PDF avec grande photo
//     est envoyé, stocké optimisé (plus léger, texte lisible).
//  2. Cédant (client HTTP avec cookies, comme le navigateur) : photo d'annonce avec position GPS → WebP sans GPS, 1600 px ;
//     document de data room envoyé deux fois → un seul fichier sur le disque ; téléchargement par lien signé, PDF lisible.
//  3. Équipe (navigateur admin + double authentification) : Paramètres → Stockage (espace par rubrique, réglage de la
//     limite du CV, répercutée sur le site).
// Environnement : variables de e2e-env.mjs (SITE, API, ADMIN_URL, DB, WORKER_LOG, BACKEND_DIR) + STORAGE_ROOT (racine des fichiers de l'API).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { authenticator } from 'otplib';
import puppeteer from 'puppeteer-core';
import { ADMIN, API, BACKEND_DIR, CHROME, E2E_DIR, SITE, gotoReady, logMark, otpFor, psql } from './e2e-env.mjs';

const ROOT = process.env.STORAGE_ROOT;
if (!ROOT) throw new Error('STORAGE_ROOT manquant (racine des fichiers de l’API testée)');
const req = createRequire(path.join(BACKEND_DIR, 'package.json'));
const sharp = req('sharp');
const PDFKit = req('pdfkit');
const stamp = Date.now();
const ok = (m) => console.log('✔', m);
const fail = (m) => {
  console.log('✘', m);
  process.exit(1);
};
const check = (cond, m) => (cond ? ok(m) : fail(m));

// ---------------------------------------------------------------- Fichiers de test (photo d'appareil avec GPS, CV PDF)
const W = 3000;
const H = 2000;
const noise = await sharp({ create: { width: W, height: H, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).blur(1.2).raw().toBuffer();
const photo = await sharp(noise, { raw: { width: W, height: H, channels: 3 } })
  .jpeg({ quality: 92 })
  .withExif({ IFD0: { Make: 'TelephoneE2E' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '33/1 35/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '7/1 37/1 0/1' } })
  .toBuffer();
const cvPdf = await new Promise((resolve) => {
  const d = new PDFKit({ size: 'A4' });
  const c = [];
  d.on('data', (x) => c.push(x));
  d.on('end', () => resolve(Buffer.concat(c)));
  d.fontSize(20).text(`Curriculum vitae Salma E2E ${stamp}`);
  for (let i = 0; i < 30; i++) d.fontSize(10).text(`Experience ${i} : soins conservateurs, prothese, Casablanca.`);
  d.image(photo, 400, 40, { width: 120 });
  d.end();
});
const CV = `/tmp/e2e-stockage-cv-${stamp}.pdf`;
const BIG = `/tmp/e2e-stockage-gros-${stamp}.pdf`;
writeFileSync(CV, cvPdf);
writeFileSync(BIG, Buffer.concat([cvPdf, Buffer.alloc(6 * 1024 * 1024, 32)]));
const pdftext = (file) => execFileSync('pdftotext', [file, '-']).toString();

// ---------------------------------------------------------------- Client HTTP avec cookies (comme le navigateur)
function client() {
  const jar = new Map();
  let csrf;
  const call = async (p, { method, body, form, raw } = {}) => {
    method ??= body === undefined && form === undefined ? 'GET' : 'POST';
    if (method !== 'GET' && !csrf) csrf = (await call('/api/auth/csrf')).csrfToken;
    const headers = { Accept: 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(API + p, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    if (raw) return { status: res.status, buf: Buffer.from(await res.arrayBuffer()) };
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  call.jar = jar;
  return call;
}
async function register(call, email, over = {}) {
  const mark = logMark();
  await call('/api/auth/register', { body: { email, password: 'MotDePasse2026', firstName: 'Karim', lastName: 'Cédant', phone: '0661000009', accountType: 'practitioner', organizationName: `Cabinet E2E ${stamp}`, city: 'Rabat', acceptTerms: true, ...over } });
  await call('/api/auth/verify-email', { body: { email, code: await otpFor(email, { after: mark, timeoutMs: 60000 }) } });
}

// ======================================================================= 2. Photo et data room (cédant)
const seller = client();
const sellerEmail = `cedant.stockage.${stamp}@wisal.test`;
await register(seller, sellerEmail);
const listing = await seller('/api/transfer/my-listings', {
  body: { transaction: 'full_sale', category: 'general', title: `Cabinet à céder E2E ${stamp}`, description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.', city: 'Rabat', district: 'Agdal', price: 1200000, details: { revenueRange: '1m_2m', chairs: 2, staffCount: 2, yearsActive: 18, premises: 'lease', reason: 'retirement', priceVisible: false } },
});
const fd = new FormData();
fd.append('photos', new Blob([photo], { type: 'image/jpeg' }), 'IMG_2026.jpg');
await seller(`/api/transfer/my-listings/${listing.id}/photos`, { form: fd });
const key = psql(`select storage_key from listing_photos where listing_id='${listing.id}'`);
const lg = readFileSync(path.join(ROOT, 'public', `${key}-lg.webp`));
const sm = readFileSync(path.join(ROOT, 'public', `${key}-sm.webp`));
const meta = await sharp(lg).metadata();
check(meta.format === 'webp' && Math.max(meta.width, meta.height) === 1600, `photo : WebP ${meta.width}×${meta.height} (envoyée ${W}×${H})`);
// Métadonnées lues dans la structure du fichier : « GPS » peut apparaître par hasard dans des données compressées (A11-17)
check(!meta.exif && !meta.xmp && !meta.icc, 'photo : position GPS et appareil retirés');
check(lg.length + sm.length < photo.length, `photo : ${Math.round(photo.length / 1024)} Ko envoyés → ${Math.round((lg.length + sm.length) / 1024)} Ko stockés (grande + vignette), original non gardé`);

for (const name of ['Bilan 2025.pdf', 'Bilan 2025 (copie).pdf']) {
  const f = new FormData();
  f.append('file', new Blob([cvPdf], { type: 'application/pdf' }), name);
  await seller(`/api/transfer/my-listings/${listing.id}/documents`, { form: f });
}
const rows = psql(`select storage_key || '|' || original_bytes || '|' || stored_bytes from documents where context_type='data_room' and context_id='${listing.id}'`).split('\n');
const keys = new Set(rows.map((r) => r.split('|')[0]));
check(rows.length === 2 && keys.size === 1, 'data room : même document envoyé 2 fois → 2 documents, 1 seul fichier sur le disque');
const [dk, orig, stored] = rows[0].split('|');
const onDisk = statSync(path.join(ROOT, 'private', dk)).size;
check(Number(stored) < Number(orig) && onDisk === Number(stored), `data room : PDF optimisé ${Math.round(orig / 1024)} Ko → ${Math.round(stored / 1024)} Ko`);
const docs = await seller(`/api/transfer/listings/${listing.id}/documents`);
const link = await seller(`/api/transfer/documents/${docs.items[0].id}/link`);
const dl = await seller(link.url, { raw: true });
const DL = `/tmp/e2e-stockage-dl-${stamp}.pdf`;
writeFileSync(DL, dl.buf);
check(dl.status === 200 && pdftext(DL).includes(`Curriculum vitae Salma E2E ${stamp}`), 'data room : téléchargement par lien signé, PDF lisible (texte extractible)');

// ======================================================================= 1. CV (navigateur, site)
const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 600000 });
const errors = [];
const newPage = async () => {
  const p = await (await browser.createBrowserContext()).newPage();
  p.setDefaultTimeout(120000);
  p.setDefaultNavigationTimeout(240000);
  await p.setViewport({ width: 1366, height: 900 });
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
  return p;
};
const waitText = (p, t, timeout = 120000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, t);
const clickText = (p, sel, t) => p.evaluate((sel, t) => {
  const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().includes(t) && x.offsetParent !== null);
  if (!el) throw new Error('introuvable : ' + t);
  el.click();
}, sel, t);

// Candidat : compte créé par l'API (comme l'inscription), puis connexion dans le navigateur
const candEmail = `salma.stockage.${stamp}@wisal.test`;
const cand = client();
await register(cand, candEmail, { accountType: 'candidate', organizationName: undefined, firstName: 'Salma', lastName: 'E2E' });
await cand('/api/career/profile', { method: 'PUT', body: { headline: 'Assistante dentaire, 5 ans en omnipratique', profession: 'dental_assistant', experienceLevel: 'experienced', yearsExperience: 5, city: 'Casablanca', contractTypes: ['cdi'], skills: [], visibility: 'searchable' } });
const page = await newPage();
// Session ouverte par l'inscription (cookies httpOnly de l'API, partagés par localhost) : comme après « Créer mon compte »
await page.setCookie(...[...cand.jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/' })));
let mark;
await gotoReady(page, `${SITE}/espace/career/profil`);
await waitText(page, 'PDF ou Word (.docx), 5 Mo maximum');
ok('profil candidat : limite du CV affichée (5 Mo, réglage de l’admin)');
let input = await page.waitForSelector('input[type=file]');
await input.uploadFile(BIG);
await waitText(page, 'Fichier trop lourd (5 Mo maximum).');
check(psql(`select count(*) from documents d join users u on u.id=d.uploaded_by_id where u.email='${candEmail}'`) === '0', 'CV de 6,4 Mo refusé avant l’envoi, message clair, rien stocké');
input = await page.waitForSelector('input[type=file]');
await input.uploadFile(CV);
await waitText(page, 'CV enregistré');
const [cvKey, cvOrig, cvStored] = psql(`select storage_key || '|' || original_bytes || '|' || stored_bytes from documents d join users u on u.id=d.uploaded_by_id where u.email='${candEmail}'`).split('|');
check(Number(cvStored) < Number(cvOrig) && statSync(path.join(ROOT, 'private', cvKey)).size === Number(cvStored), `CV enregistré optimisé : ${Math.round(cvOrig / 1024)} Ko → ${Math.round(cvStored / 1024)} Ko`);
check(pdftext(path.join(ROOT, 'private', cvKey)).includes(`Curriculum vitae Salma E2E ${stamp}`), 'CV stocké lisible (texte extractible)');
await page.screenshot({ path: '/tmp/shots/stockage-cv.png', fullPage: true });

// ======================================================================= 3. Équipe : Paramètres → Stockage
const staffEmail = `e2e.stockage.${stamp}@wisal.test`;
execFileSync('npx', ['tsx', `${E2E_DIR}/make-staff-at.mts`, staffEmail, 'super_admin'], { cwd: BACKEND_DIR, stdio: 'pipe' });
const adm = await newPage();
await adm.setViewport({ width: 1440, height: 950 });
await adm.goto(`${ADMIN}/connexion`, { waitUntil: 'domcontentloaded' });
await adm.waitForSelector('input#email');
await adm.type('input#email', staffEmail);
await adm.type('input#password', 'StaffAudit2026');
mark = logMark();
await clickText(adm, 'button', 'Se connecter');
await waitText(adm, 'Code reçu par email');
await adm.type('input#code', await otpFor(staffEmail, { after: mark, timeoutMs: 60000 }));
await clickText(adm, 'button', 'Valider');
await adm.waitForFunction(() => location.pathname === '/securite');
await waitText(adm, 'Ou saisissez la clé');
const secret = await adm.evaluate(() => document.querySelector('code')?.textContent?.trim());
await adm.type('input#code', authenticator.generate(secret));
await clickText(adm, 'button', 'Activer');
// « Codes de secours » est aussi le nom de la 3e étape : on attend le bouton de l'étape elle-même
await adm.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('J’ai noté mes codes')));
await clickText(adm, 'button', 'J’ai noté mes codes');
await adm.waitForFunction(() => location.pathname !== '/securite');
ok('équipe : connexion + double authentification');
await adm.goto(`${ADMIN}/parametres`, { waitUntil: 'domcontentloaded' });
await waitText(adm, 'CRM et délais').catch(async (e) => {
  await adm.screenshot({ path: '/tmp/shots/stockage-admin-echec.png' });
  console.log('page admin :', (await adm.evaluate(() => location.pathname + ' ' + document.body.innerText.slice(0, 400))).replace(/\n/g, ' '));
  throw e;
});
await clickText(adm, '[role=tab]', 'Stockage');
await waitText(adm, 'Espace occupé');
await waitText(adm, 'Data room des cessions');
await waitText(adm, 'CV des profils candidats');
ok('Paramètres → Stockage : espace occupé par rubrique');
// Champs ProForm chargés à la demande : attendre la fin du chargement (sinon la mise en page bouge sous le clic)
await adm.waitForFunction(() => !document.querySelector('[data-pro-field-loading]'));
// Limite du CV abaissée à 4 Mo dans l'admin → annoncée par le site
const box = await adm.evaluate(() => {
  const label = [...document.querySelectorAll('label')].find((l) => l.textContent?.trim() === 'CV');
  let el = label;
  while (el && !el.querySelector('input')) el = el.parentElement;
  const input = el?.querySelector('input');
  if (!input) throw new Error('champ CV introuvable');
  input.scrollIntoView({ block: 'center' });
  const r = input.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await adm.mouse.click(box.x, box.y, { count: 3 });
await adm.keyboard.press('End');
for (let i = 0; i < 4; i++) await adm.keyboard.press('Backspace');
await adm.keyboard.type('4');
await adm.evaluate(() => {
  const card = [...document.querySelectorAll('.ant-card')].find((c) => c.textContent?.includes('Tailles maximales des envois'));
  [...card.querySelectorAll('button')].find((b) => b.textContent?.includes('Enregistrer')).click();
});
await waitText(adm, 'Paramètres enregistrés');
await adm.screenshot({ path: '/tmp/shots/stockage-admin.png', fullPage: true });
const limits = await (await fetch(`${API}/api/uploads/limits`)).json();
check(limits.cvMb === 4, 'réglage enregistré : limite du CV à 4 Mo (API publique)');
const page2 = await newPage();
await page2.setCookie(...(await page.cookies()));
await gotoReady(page2, `${SITE}/espace/career/profil`);
await waitText(page2, 'PDF ou Word (.docx), 4 Mo maximum');
ok('site : nouvelle limite affichée au candidat');
// Remise à la valeur par défaut
psql(`delete from settings where key='storage.limits'`);

if (errors.length) fail(`erreurs JavaScript : ${errors.join(' | ')}`);
await browser.close();
console.log('E2E-STOCKAGE-OK');
