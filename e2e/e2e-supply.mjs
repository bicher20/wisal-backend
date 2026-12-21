// Parcours Supply + paiement CMI (fausse banque) :
// 1) catalogue → fiche → déclinaison + quantité → panier (tiroir) → commande sans compte, paiement à la livraison, code promo → commande visible
// 2) suivi sans compte (numéro + email ; mauvais email refusé)
// 3) carte bancaire acceptée : banque → rappel signé → /paiement/ok (statut lu dans l'API) → commande payée
// 4) carte refusée : /paiement/echec → nouvel essai depuis la commande
// Prérequis : API de l'environnement (données de seed-supply.mts, CMI_GATEWAY_URL vers la fausse banque),
// site, node fake-cmi.mjs sur FAKE_CMI_PORT. Environnement : voir e2e-env.mjs ; REDIS_DB = base Redis de l'API.
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { SITE, BACKEND_DIR, CHROME, FAKE_CMI_PORT, E2E_DIR } from './e2e-env.mjs';

// Les limites de débit (commandes / consultations par IP) sont remises à zéro dans la base Redis de l'environnement :
// le test passe plusieurs commandes depuis la même IP.
const REDIS_DB = process.env.REDIS_DB ?? '0';
execFileSync('sh', ['-c', `redis-cli -n ${REDIS_DB} --scan --pattern 'rl:supply-*' | xargs -r redis-cli -n ${REDIS_DB} del`], { stdio: 'ignore' });
const BASE = SITE;
const BANK = `:${FAKE_CMI_PORT}`;
const W = Number(process.env.E2E_WIDTH ?? 390);
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true });
const errors = [];
const ok = (s) => console.log('✔', s);

async function newPage(ctx) {
  const p = await (ctx ?? b).newPage();
  await p.setViewport({ width: W, height: 900, isMobile: W < 600, hasTouch: W < 600 });
  p.setDefaultNavigationTimeout(90000); // machine partagée chargée : 30 s par défaut est trop court
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
  p.on('console', (m) => m.type() === 'error' && !/401|404|403|accounts\.google|Failed to load resource/.test(m.text()) && errors.push(m.text().slice(0, 300)));
  return p;
}
const waitText = (p, t, ms = 40000) => p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
// Clic sur l'élément visible dont le texte commence par t ; le contenu arrive en flux : on attend son apparition (20 s max).
const clickText = async (p, t, sel = 'button,a,[role=radio],[role=option]') => {
  for (let i = 0; i < 40; i++) {
    if (await clickOnce(p, t, sel)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
const clickOnce = (p, t, sel) =>
  p.evaluate(
    (t, sel) => {
      const el = [...document.querySelectorAll(sel)].find((x) => x.textContent?.trim().startsWith(t) && (x.offsetParent || x.getClientRects().length));
      el?.click();
      return !!el;
    },
    t,
    sel,
  );
const must = async (v, msg) => {
  if (!(await v)) throw new Error(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Build de production : les liens préchargés peuvent empêcher « networkidle2 » ; chargement puis hydratation React.
const go = async (p, url) => {
  await p.goto(url, { waitUntil: 'load' });
  await p.waitForFunction(() => [...document.querySelectorAll('a,button,input')].some((b) => Object.keys(b).some((k) => k.startsWith('__react'))), { timeout: 60000 });
};

async function addToCart(p, slug, variant) {
  await go(p, `${BASE}/supply/${slug}`);
  await waitText(p, 'Ajouter au panier');
  if (variant) await must(clickText(p, variant, '[role=radio]'), `déclinaison ${variant} absente`);
  await sleep(300);
  await must(clickText(p, 'Ajouter au panier', 'button'), 'bouton panier absent');
  await waitText(p, 'Commander');
}

async function fillCheckout(p, { email, method, promo }) {
  await go(p, `${BASE}/supply/panier`);
  await waitText(p, 'Récapitulatif');
  // Panier relu depuis le navigateur puis formulaire hydraté : laisse la mise en page se stabiliser avant de cliquer
  await sleep(800);
  const type = async (name, v) => {
    await p.click(`input[name="${name}"]`, { clickCount: 3 });
    await p.type(`input[name="${name}"]`, v);
  };
  await type('firstName', 'Salma');
  await type('lastName', 'Bennani');
  await type('email', email);
  await type('phone', '0612345678');
  await type('address', '12 rue des Orangers, Maarif');
  // Ville : liste déroulante HeroUI
  await p.evaluate(() => [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('Choisir la ville'))?.click());
  await p.waitForSelector('[role=option]', { timeout: 10000 });
  await must(clickText(p, 'Casablanca', '[role=option]'), 'ville Casablanca absente');
  await waitText(p, '30,00 MAD');
  if (promo) {
    await p.type('input[autocomplete="off"].uppercase, aside input', promo);
    await must(clickText(p, 'Appliquer', 'button'), 'bouton Appliquer absent');
    await waitText(p, `Remise ${promo}`);
  }
  if (method === 'cmi') {
    const card = await p.evaluateHandle(() => [...document.querySelectorAll('label')].find((x) => x.textContent?.startsWith('Carte bancaire')));
    await card.asElement().click({ offset: { x: 20, y: 20 } });
    await waitText(p, 'Payer par carte');
  }
  const terms = await p.evaluateHandle(() => [...document.querySelectorAll('label')].find((x) => x.textContent?.includes('conditions générales de vente')));
  await terms.asElement().click({ offset: { x: 8, y: 10 } });
  await p.waitForFunction(() => [...document.querySelectorAll('input[type=checkbox]')].some((i) => i.checked), { timeout: 5000 });
  await sleep(300);
}

try {
  // ---------------------------------------------------------------- 1. COD sans compte
  const ctx = await b.createBrowserContext();
  const p = await newPage(ctx);
  await go(p, `${BASE}/supply`);
  await waitText(p, 'Consommables dentaires');
  // par l'adresse : les catalogues d'exemple et fictif ont aussi une catégorie « Hygiène et protection »
  await must(clickText(p, 'Hygiène et protection', 'a[href$="categorie=hygiene"]'), 'puce catégorie absente');
  await p.waitForFunction(() => location.search.includes('categorie=hygiene'), { timeout: 30000 });
  await waitText(p, 'Gants d’examen nitrile');
  ok('catalogue filtré par catégorie');
  await must(clickText(p, 'Gants d’examen nitrile', 'a'), 'lien produit absent');
  await p.waitForFunction(() => location.pathname === '/supply/gants-nitrile-non-poudres', { timeout: 30000 });
  await waitText(p, 'Prix par quantité');
  await must(p.$('script[type="application/ld+json"]'), 'JSON-LD absent');
  await must(clickText(p, 'Taille M', '[role=radio]'), 'déclinaison absente');
  for (let i = 0; i < 9; i++) await p.click('button[aria-label="Augmenter la quantité"]');
  await waitText(p, '59,00 MAD');
  ok('fiche : déclinaison, prix dégressif appliqué à 10 unités');
  await must(clickText(p, 'Ajouter au panier', 'button'), 'bouton panier absent');
  await waitText(p, 'Panier (10)');
  await waitText(p, '590,00 MAD');
  ok('ajouté au panier (tiroir ouvert, 10 × 59,00)');
  await clickText(p, 'Commander', 'a');
  await p.waitForFunction(() => location.pathname === '/supply/panier', { timeout: 30000 });
  const guestEmail = `e2e.supply.${Date.now()}@exemple.ma`;
  await fillCheckout(p, { email: guestEmail, method: 'cod', promo: 'BIENVENUE10' });
  // 590 − 59 (10 %) + 30 livraison = 561
  await waitText(p, '561,00 MAD');
  ok('totaux calculés par l’API : remise 10 %, livraison Casablanca 30 MAD');
  await must(clickText(p, 'Valider la commande', 'button'), 'bouton valider absent');
  await p.waitForFunction(() => /^\/supply\/commande\/S-[A-Z0-9]{10}$/.test(location.pathname), { timeout: 40000 });
  await waitText(p, 'enregistrée');
  await waitText(p, 'Gants d’examen nitrile');
  const code = await p.evaluate(() => location.pathname.split('/').pop());
  ok(`commande ${code} passée sans compte, paiement à la livraison, confirmation visible`);

  // ---------------------------------------------------------------- 2. Suivi sans compte
  const ctx2 = await b.createBrowserContext();
  const p2 = await newPage(ctx2);
  await go(p2, `${BASE}/supply/suivi`);
  await p2.type('input[name="code"]', code);
  await p2.type('input[name="email"]', 'autre@exemple.ma');
  await clickText(p2, 'Voir la commande', 'button');
  await waitText(p2, 'Commande introuvable');
  ok('mauvais email : commande refusée');
  await p2.click('input[name="email"]', { clickCount: 3 });
  await p2.type('input[name="email"]', guestEmail);
  await clickText(p2, 'Voir la commande', 'button');
  await p2.waitForFunction((c) => location.pathname.endsWith(c), { timeout: 30000 }, code);
  await waitText(p2, '561,00 MAD');
  ok('suivi par numéro + email');

  // ---------------------------------------------------------------- 3. Carte acceptée
  await addToCart(p, 'composite-nano-hybride-4g', 'Teinte A2');
  await fillCheckout(p, { email: guestEmail, method: 'cmi' });
  await must(clickText(p, 'Payer par carte', 'button'), 'bouton payer absent');
  await p.waitForFunction((bank) => location.host.endsWith(bank), { timeout: 40000 }, BANK);
  await waitText(p, 'Paiement de test');
  ok('redirigé vers la banque avec un formulaire signé');
  await p.click('#approve');
  await p.waitForFunction(() => location.pathname === '/paiement/ok', { timeout: 40000 });
  await waitText(p, 'Paiement accepté');
  ok('retour /paiement/ok : statut « payé » lu dans l’API');
  await must(clickText(p, 'Voir la commande', 'a'), 'lien commande absent');
  await waitText(p, 'Payée');
  await waitText(p, 'Confirmée');
  ok('commande carte : payée et confirmée');

  // ---------------------------------------------------------------- 4. Carte refusée puis nouvel essai
  await addToCart(p, 'masques-chirurgicaux-iir');
  await fillCheckout(p, { email: guestEmail, method: 'cmi' });
  await clickText(p, 'Payer par carte', 'button');
  await p.waitForFunction((bank) => location.host.endsWith(bank), { timeout: 40000 }, BANK);
  await p.click('#decline');
  await p.waitForFunction(() => location.pathname === '/paiement/echec', { timeout: 40000 });
  await waitText(p, 'Paiement non abouti');
  ok('retour /paiement/echec : refus lu dans l’API');
  await must(clickText(p, 'Réessayer depuis la commande', 'a'), 'lien nouvel essai absent');
  await waitText(p, 'Réessayer le paiement');
  await clickText(p, 'Réessayer le paiement', 'button');
  await p.waitForFunction((bank) => location.host.endsWith(bank), { timeout: 40000 }, BANK);
  await p.click('#approve');
  await p.waitForFunction(() => location.pathname === '/paiement/ok', { timeout: 40000 });
  await waitText(p, 'Paiement accepté');
  ok('nouvel essai après refus : paiement accepté');

  // ---------------------------------------------------------------- 5. Panier visiteur fusionné à la connexion, liste d'envies, espace « Commandes »
  const clientEmail = `e2e.client.${Date.now()}@exemple.ma`;
  const otp = execFileSync('npx', ['tsx', `${E2E_DIR}/make-supply-client.mts`, clientEmail], { cwd: BACKEND_DIR }).toString().trim().split('\n').pop();
  const ctx3 = await b.createBrowserContext();
  const p3 = await newPage(ctx3);
  await addToCart(p3, 'pointes-papier-200');
  await go(p3, `${BASE}/connexion?suite=${encodeURIComponent('/supply/pointes-papier-200')}`);
  await p3.type('input[name=email]', clientEmail);
  await p3.type('input[name=password]', 'MotDePasse2026');
  await p3.click('button[type=submit]');
  await waitText(p3, 'Code à 6 chiffres');
  await sleep(500);
  await p3.keyboard.type(otp);
  await p3.waitForFunction(() => location.pathname === '/supply/pointes-papier-200', { timeout: 40000 });
  await waitText(p3, 'Ajouter à ma liste d’envies');
  await p3.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /Panier\s*1?\s*\(1 article\)/.test(b.textContent ?? '')), { timeout: 30000 });
  ok('connexion : panier visiteur fusionné dans le compte');
  await must(clickText(p3, 'Ajouter à ma liste d’envies', 'button'), 'bouton liste d’envies absent');
  await waitText(p3, 'Dans ma liste d’envies');
  await go(p3, `${BASE}/espace/commandes`);
  await waitText(p3, 'Liste d’envies');
  await waitText(p3, 'Pointes papier stériles');
  await waitText(p3, 'Aucune commande');
  ok('espace « Commandes » : liste d’envies, aucune commande');

  if (errors.length) throw new Error(`erreurs navigateur :\n${errors.join('\n')}`);
  console.log('E2E SUPPLY OK');
} catch (e) {
  console.error('✘', e.message);
  for (const [i, pg] of (await b.pages()).entries()) await pg.screenshot({ path: `/tmp/e2e-supply-fail-${i}.png`, fullPage: true }).catch(() => {});
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await b.close();
}
