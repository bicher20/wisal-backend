// e2e JURIDIQUE-CONTACT (21/12/2026) : pages légales FR/AR définitives (sans bandeau ni repère), identité (RC,
// directeur), ligne ICE absente puis présente après réglage, bouton WhatsApp flottant (lien wa.me + message
// contextuel), mentions « virement sur demande » + WhatsApp sur crédits, panier et formation, acceptation des CGU v1.
// Usage : SITE=… API=… DB=… WORKER_LOG=… REDIS_DB=… REVALIDATE_TOKEN=… node e2e-juridique.mjs
import puppeteer from 'puppeteer-core';
import { API, CHROME, SITE, SHOTS, apiClient, gotoReady, logMark, otpFor, psql, sleep } from './e2e-env.mjs';

let fail = 0;
const check = (ok, msg, extra = '') => {
  console.log(ok ? '✔' : '✘', msg, ok ? '' : extra);
  if (!ok) fail++;
};
const revalidate = async (tags) => {
  const r = await fetch(`${SITE}/api/revalidate`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.REVALIDATE_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ tags }) });
  if (!r.ok) throw new Error(`revalidation ${r.status}`);
};
const setIce = async (ice) => {
  // Équivalent de l'enregistrement dans l'admin (testé côté API) : réglage puis revalidation demandée par l'API
  psql(`delete from settings where key = 'company.identity'`);
  if (ice) {
    const identity = { name: 'ALL MEDICAL', legalForm: { fr: 'société à responsabilité limitée à associé unique (SARL AU)', ar: 'شركة ذات مسؤولية محدودة ذات شريك وحيد' }, capitalMad: 100000, rcNumber: '39985', rcCity: { fr: 'Meknès', ar: 'مكناس' }, rcCourt: { fr: 'Tribunal de première instance de Meknès', ar: 'المحكمة الابتدائية بمكناس' }, address: { fr: 'Rue 13 n° C4, Hay Moulay Ismail RCD, Meknès, Maroc', ar: 'زنقة 13 رقم C4، حي مولاي إسماعيل RCD، مكناس، المغرب' }, publicationDirector: { fr: 'M. Mouhsine Chbiki, gérant', ar: 'السيد محسن شبيكي، المسير' }, ice, taxId: '' };
    psql(`insert into settings (key, value) values ('company.identity', '${JSON.stringify(identity).replace(/'/g, "''")}'::jsonb)`);
  }
  await revalidate(['site-info', 'cms-legal']);
};

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], headless: true, protocolTimeout: 300000 });
const p = await b.newPage();
p.setDefaultTimeout(90000);
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
const text = () => p.evaluate(() => document.body.innerText);

// ------------------------------------------------------------------ Pages légales
await setIce('');
const SLUGS = ['mentions-legales', 'confidentialite', 'conditions', 'cookies', 'cgv'];
for (const vp of [{ width: 390, height: 844, isMobile: true }, { width: 1440, height: 1000 }]) {
  await p.setViewport(vp);
  for (const s of SLUGS) {
    for (const ar of [false, true]) {
      const url = `${SITE}${ar ? '/ar' : ''}/${s}`;
      const res = await gotoReady(p, url);
      await p.waitForSelector('article h1', { timeout: 60000 }).catch(() => {});
      const t = await text();
      const robots = await p.evaluate(() => document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '');
      const tag = `${vp.width}px ${url}`;
      check([200, 304].includes(res.status()) && /Version \d+|الصيغة \d+/.test(t) && !/noindex/.test(robots), `${tag} publiée, versionnée, indexable`);
      check(!/provisoire|Projet préliminaire|نسخة مؤقتة|مشروع أولي|COMPLÉTER|À VALIDER|SI APPLICABLE|يُستكمل|\{\{/.test(t), `${tag} sans bandeau ni repère`);
      if (s === 'mentions-legales' && vp.width === 1440) {
        if (!ar) {
          check(t.includes('Meknès, n° 39985 (Tribunal de première instance de Meknès)') && t.includes('M. Mouhsine Chbiki, gérant') && t.includes('+212 6 61 94 31 27'), `${tag} : RC, directeur, téléphone affichés`);
          check(!/\(ICE\)|\(IF\)/.test(t), `${tag} : lignes ICE et IF absentes tant qu’elles sont vides`);
        } else check(t.includes('39985') && t.includes('السيد محسن شبيكي'), `${tag} : RC et directeur en arabe`);
        await p.screenshot({ path: `${SHOTS}/juridique-mentions-${ar ? 'ar' : 'fr'}.png`, fullPage: false });
      }
    }
  }
}
// ICE renseigné → ligne affichée (FR et AR), puis retiré
await setIce('001234567000089');
await gotoReady(p, `${SITE}/mentions-legales`);
await p.waitForSelector('article h1');
check((await text()).includes('(ICE) : 001234567000089'), 'ICE renseigné : ligne affichée dans les mentions légales');
await gotoReady(p, `${SITE}/ar/mentions-legales`);
await p.waitForSelector('article h1');
check((await text()).includes('001234567000089'), 'ICE renseigné : ligne affichée en arabe');
await setIce('');

// ------------------------------------------------------------------ Bouton WhatsApp flottant
await p.setViewport({ width: 390, height: 844, isMobile: true });
const listing = psql(`select slug from listings where rubric = 'immo' and status = 'published' order by created_at desc limit 1`);
await gotoReady(p, `${SITE}/immo/annonce/${listing}`);
await p.waitForSelector('[data-e2e="whatsapp-flottant"]', { timeout: 60000 }).catch(() => {});
const fab = await p.evaluate(() => {
  const a = document.querySelector('[data-e2e="whatsapp-flottant"]');
  if (!a) return null;
  const r = a.getBoundingClientRect();
  const bar = document.querySelector('[data-bottom-bar="mobile"]')?.getBoundingClientRect();
  return { label: a.getAttribute('aria-label'), href: a.getAttribute('href'), right: window.innerWidth - r.right, bottom: window.innerHeight - r.bottom, overlapsBar: bar ? r.bottom > bar.top && bar.height > 0 && getComputedStyle(document.querySelector('[data-bottom-bar="mobile"]')).display !== 'none' : false, h1: document.querySelector('main h1')?.textContent?.trim() };
});
check(!!fab && fab.label === 'Écrire à l’équipe Wisal sur WhatsApp', 'bouton flottant visible et nommé (accessibilité)', JSON.stringify(fab));
check(!!fab && /^https:\/\/wa\.me\/212661943127\?text=/.test(fab.href) && fab.right < 40, 'lien wa.me vers +212 6 61 94 31 27, en bas à droite', JSON.stringify(fab));
check(!!fab && !fab.overlapsBar, 'au-dessus de la barre de contact mobile (pas de chevauchement)', JSON.stringify(fab));
await p.screenshot({ path: `${SHOTS}/juridique-whatsapp-annonce-390.png` });
// Message contextuel calculé au clic (nouvel onglet intercepté)
const hrefAtClick = await p.evaluate(() => {
  const a = document.querySelector('[data-e2e="whatsapp-flottant"]');
  a.addEventListener('click', (e) => e.preventDefault(), { once: true });
  a.click();
  return a.getAttribute('href');
});
const msg = new URL(hrefAtClick).searchParams.get('text') ?? '';
check(msg.includes(`« ${fab?.h1} »`) && msg.includes(`/immo/annonce/${listing}`), 'message prérempli : titre et lien de l’annonce', msg);
await gotoReady(p, `${SITE}/connexion`);
await sleep(1500);
check(!(await p.$('[data-e2e="whatsapp-flottant"]')), 'bouton absent des pages exclues (/connexion)');
await p.setViewport({ width: 1440, height: 1000 });
await gotoReady(p, `${SITE}/`);
await p.waitForSelector('[data-e2e="whatsapp-flottant"]', { timeout: 60000 }).catch(() => {});
const home = await p.evaluate(() => ({ fab: !!document.querySelector('[data-e2e="whatsapp-flottant"]'), cookies: document.cookie, footer: document.querySelector('[data-e2e="contact-pied"]')?.textContent ?? '' }));
check(home.fab && home.footer.includes('+212 6 61 94 31 27') && home.footer.includes('contact@wisal.ma') && home.footer.includes('7 j/7'), 'accueil : bouton flottant et contact dans le pied de page (téléphone, e-mail, 7 j/7)', JSON.stringify(home));
const thirdParty = await p.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((u) => /whatsapp|wa\.me|facebook/.test(u)));
check(thirdParty.length === 0, 'aucun script ou ressource WhatsApp chargé (simple lien)', thirdParty.join(' '));
await p.screenshot({ path: `${SHOTS}/juridique-accueil-1440.png` });

// ------------------------------------------------------------------ Mentions de paiement
const course = psql(`select c.slug from academy_courses c join academy_sessions s on s.course_id = c.id where c.status = 'published' and s.price > 0 and s.starts_at > now() order by s.starts_at limit 1`);
await gotoReady(p, `${SITE}/academy/${course}`);
await p.waitForSelector('[data-e2e="aide-paiement"]', { timeout: 60000 }).catch(() => {});
const acad = await p.evaluate(() => ({ t: document.querySelector('[data-e2e="aide-paiement"]')?.textContent ?? '', wa: document.querySelector('[data-e2e="whatsapp-paiement"]')?.getAttribute('href') ?? '' }));
check(/uniquement sur demande/.test(acad.t) && /wa\.me\/212661943127/.test(acad.wa) && decodeURIComponent(acad.wa).includes('la formation «'), 'formation payante : virement sur demande + WhatsApp (message cite la formation)', JSON.stringify(acad).slice(0, 300));

// Compte client (inscription + code) pour le panier et les crédits
const email = `juridique.${Date.now()}@wisal.test`;
const api = apiClient(API);
const mark = logMark();
await api('/api/auth/register', { body: { email, password: 'MotDePasse2026', firstName: 'Salma', lastName: 'Juridique', phone: '0612345678', accountType: 'practitioner', organizationName: 'Cabinet Juridique', city: 'Meknès', acceptTerms: true } });
await api('/api/auth/verify-email', { body: { email, code: await otpFor(email, { after: mark }) } });
const host = new URL(SITE).hostname;
await p.setCookie(...[...api.jar].map(([name, value]) => ({ name, value, domain: host, path: name === 'wisal_rt' || name === 'wisal_dev' ? '/api/auth' : '/' })));
check(psql(`select terms_version from users where email = '${email}'`).startsWith('cgu:v1;'), 'inscription : CGU v1 acceptées et enregistrées');

await gotoReady(p, `${SITE}/espace/credits`);
await p.waitForSelector('[data-e2e="aide-paiement"]', { timeout: 60000 }).catch(() => {});
await p.evaluate(() => document.querySelector('[role="radio"]')?.click());
await sleep(500);
const cred = await p.evaluate(() => ({ t: document.querySelector('[data-e2e="aide-paiement"]')?.textContent ?? '', wa: document.querySelector('[data-e2e="whatsapp-paiement"]')?.getAttribute('href') ?? '' }));
check(/uniquement sur demande/.test(cred.t) && cred.t.includes('contact@wisal.ma') && decodeURIComponent(cred.wa).includes('le pack'), 'crédits : virement sur demande, e-mail, WhatsApp citant le pack choisi', JSON.stringify(cred).slice(0, 300));
await p.screenshot({ path: `${SHOTS}/juridique-credits-1440.png` });

// Panier : ajout d'un produit puis page panier
const product = JSON.parse(psql(`select json_build_object('slug', p.slug, 'variant', v.id) from supply_products p join supply_variants v on v.product_id = p.id where p.status = 'active' and v.active and v.stock > 0 limit 1`));
await p.evaluate(async (apiBase, variantId) => {
  const csrf = document.cookie.split('; ').find((c) => c.startsWith('wisal_csrf='))?.split('=')[1];
  await fetch(`${apiBase}/api/supply/cart/items`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': decodeURIComponent(csrf ?? '') }, body: JSON.stringify({ variantId, qty: 1 }) });
}, API, product.variant);
await gotoReady(p, `${SITE}/supply/panier`);
await p.waitForSelector('[data-e2e="aide-paiement"]', { timeout: 60000 }).catch(() => {});
const cart = await p.evaluate(() => ({ t: document.querySelector('[data-e2e="aide-paiement"]')?.textContent ?? '', wa: document.querySelector('[data-e2e="whatsapp-paiement"]')?.getAttribute('href') ?? '' }));
check(/uniquement sur demande/.test(cart.t) && decodeURIComponent(cart.wa).includes('ma commande de fournitures'), 'panier : virement sur demande + WhatsApp citant la commande', JSON.stringify(cart).slice(0, 300));
await p.screenshot({ path: `${SHOTS}/juridique-panier-1440.png` });

// ------------------------------------------------------------------ CGU v1 : un compte « provisoire » doit accepter
psql(`update users set terms_version = 'cgu:1;conditions:v1;confidentialite:v1' where email = '${email}'`);
await gotoReady(p, `${SITE}/espace`);
await p.waitForFunction(() => location.pathname.startsWith('/conditions/accepter'), { timeout: 60000 }).catch(() => {});
check(new URL(p.url()).pathname.startsWith('/conditions/accepter'), 'compte ayant accepté la version provisoire : acceptation de la v1 demandée', p.url());

check(errors.length === 0, `aucune erreur de page${errors.length ? ' : ' + errors.slice(0, 3).join(' | ') : ''}`);
await b.close();
console.log(fail ? `E2E_JURIDIQUE_FAILED ${fail}` : 'E2E_JURIDIQUE_OK');
process.exit(fail ? 1 : 0);
