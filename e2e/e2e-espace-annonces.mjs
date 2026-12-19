#!/usr/bin/env node
/**
 * E2E « espace annonceur » (19/12/2026) sur mobile 390 px :
 * - Mes annonces de cession et Mes reventes d'équipement : liste, statut et motif de refus, modifier, retirer,
 *   supprimer (autorisé sans lien ; refusé et expliqué avec une demande de dossier), republier, état vide ;
 * - fiche « Exemple » en noindex et absente du plan du site ; aucun débordement horizontal ; captures.
 * Les annonces sont créées par l'API (comme les formulaires) ; la modération est simulée en base.
 * Jeton final : E2E_ESPACE_ANNONCES_OK. Environnement : e2e-env.mjs (SITE, API, DB, WORKER_LOG, REDIS_DB), CAPTURES.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { API, CHROME, SITE, apiClient, gotoReady, logMark, otpFor, psql, sleep } from './e2e-env.mjs';

const CAPTURES = process.env.CAPTURES ?? '/tmp/espace-captures';
mkdirSync(CAPTURES, { recursive: true });
const stamp = Date.now();
const ok = (s) => console.log(`  ✔ ${s}`);
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function until(fn, msg, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* réessayer */
    }
    if (Date.now() > end) throw new Error(`Délai dépassé : ${msg}`);
    await sleep(400);
  }
}
const q = (s) => s.replace(/'/g, "''");

async function account(accountType, label, org) {
  const c = apiClient(API);
  const email = `e2e.espace.${label}.${stamp}@example.ma`;
  const mark = logMark();
  await c('/api/auth/register', { body: { email, password: 'MotDePasse2026', firstName: 'Test', lastName: label, phone: '0612345678', accountType, ...(org ? { organizationName: `${org} ${stamp}`, city: 'Casablanca' } : {}), acceptTerms: true } });
  await c('/api/auth/verify-email', { body: { email, code: await otpFor(email, { after: mark }) } });
  return Object.assign(c, { email });
}
const jpeg = (r = 200) => sharp({ create: { width: 900, height: 600, channels: 3, background: { r, g: 180, b: 160 } } }).jpeg().toBuffer();
async function photo(c, url) {
  const form = new FormData();
  form.append('photos', new Blob([await jpeg(Math.floor(Math.random() * 200))], { type: 'image/jpeg' }), 'p.jpg');
  return c(url, { form });
}
// L'outbox (droits OpenFGA) est appliquée par le worker : on attend qu'elle soit vide
const outboxDrained = () => until(() => psql(`select count(*) from outbox where status = 'pending'`) === '0', 'outbox vidée', 60000);

const sale = (over = {}) => ({
  transaction: 'full_sale',
  category: 'general',
  title: `Cabinet d’omnipratique à céder ${over.n ?? ''}`.trim(),
  description: 'Cabinet installé depuis 18 ans, deux fauteuils, assistante formée, bail commercial récent. Accompagnement possible.',
  city: 'Rabat',
  price: 1_200_000,
  details: { revenueRange: '1m_2m', chairs: 2, yearsActive: 18, priceVisible: false },
});

async function main() {
  console.log(`E2E espace annonceur — site ${SITE}, API ${API}`);
  const dr = await account('practitioner', 'praticien', 'Cabinet Espace');
  const buyer = await account('buyer', 'repreneur');

  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const login = async (c) => {
      const client = await page.createCDPSession();
      await client.send('Network.clearBrowserCookies');
      await page.setCookie(...[...c.jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/' })));
    };
    const shot = (name) => page.screenshot({ path: path.join(CAPTURES, `${name}.png`), fullPage: true });
    const noOverflow = async (where) => {
      const w = await page.evaluate(() => document.documentElement.scrollWidth);
      if (w > 391) {
        const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > 392 && !e.closest('nav')).slice(0, 6).map((e) => `${e.tagName}.${String(e.className).slice(0, 60)}`));
        await shot(`debordement-${where.replace(/\W+/g, '-')}`);
        throw new Error(`${where} : débordement horizontal (${w} px) : ${wide.join(' | ')}`);
      }
    };
    const card = (id) => page.$(`li[data-ad="${id}"]`);
    /** Clique le bouton (ou lien) dont le texte est exactement `text`, dans `scope` (sélecteur). */
    const click = async (scope, text) => {
      const h = await until(async () => {
        const els = await page.$$(`${scope} button, ${scope} a`);
        for (const el of els) if ((await el.evaluate((e) => e.textContent?.trim())) === text) return el;
        return null;
      }, `bouton « ${text} » dans ${scope}`);
      await h.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      // Un message (toast) peut recouvrir un instant la barre d'actions collante : on attend qu'il libère le bouton
      await until(
        () =>
          h.evaluate((e) => {
            const r = e.getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !!top && (top === e || e.contains(top));
          }),
        `bouton « ${text} » non recouvert`,
        15000,
      );
      await h.click();
    };
    const statusOf = (table, id) => psql(`select status from ${table} where id = '${id}'`);

    // ------------------------------------------------------------ États vides (mobile)
    await login(dr);
    await gotoReady(page, `${SITE}/espace/reventes`);
    await until(() => page.evaluate(() => document.body.innerText.includes('Aucun matériel en vente')), 'état vide des reventes');
    assert(await page.$('a[href="/espace/reventes/nouvelle"]'), 'état vide sans bouton « Vendre du matériel »');
    await noOverflow('reventes vide');
    await shot('01-reventes-vide-390');
    await gotoReady(page, `${SITE}/espace/cessions`);
    await until(() => page.evaluate(() => document.body.innerText.includes('Aucune annonce de cession')), 'état vide des cessions');
    assert(await page.$('a[href="/transfer/ceder"]'), 'état vide sans « Céder mon cabinet »');
    await shot('02-cessions-vide-390');
    // Menu de l'espace : entrées présentes pour un praticien
    const nav = await page.$$eval('nav[aria-label="Mon espace"] a', (as) => as.map((a) => a.getAttribute('href')));
    assert(nav.includes('/espace/cessions') && nav.includes('/espace/reventes'), `menu sans les nouvelles entrées : ${nav}`);
    ok('états vides utiles (texte + action) et menu');

    // ------------------------------------------------------------ Cessions : données
    const mk = async (n) => {
      const l = await dr('/api/transfer/my-listings', { body: sale({ n }) });
      await photo(dr, `/api/transfer/my-listings/${l.id}/photos`);
      return l;
    };
    const A = await mk('(à corriger)');
    await dr(`/api/transfer/my-listings/${A.id}/submit`, { method: 'POST' });
    psql(`update listings set status = 'rejected', rejection_reason = 'Retirez le nom du cabinet de la description.' where id = '${A.id}'`);
    const B = await mk('(avec demande)');
    await dr(`/api/transfer/my-listings/${B.id}/submit`, { method: 'POST' });
    psql(`update listings set status = 'published', published_at = now(), expires_at = now() + interval '60 days' where id = '${B.id}'`);
    await buyer(`/api/transfer/listings/${B.id}/access`, { body: { message: 'Chirurgien-dentiste, 8 ans d’expérience, projet d’installation à Rabat.', acceptNda: true, ndaVersion: (await buyer('/api/transfer/nda')).version } });
    const C = await mk('(brouillon à supprimer)');
    await outboxDrained();

    await gotoReady(page, `${SITE}/espace/cessions`);
    await until(() => card(C.id), 'cartes des cessions');
    const motif = await page.$eval(`li[data-ad="${A.id}"] [data-testid="motif"]`, (e) => e.textContent);
    assert(motif.includes('Retirez le nom du cabinet'), `motif de refus absent : ${motif}`);
    assert((await page.$eval(`li[data-ad="${B.id}"]`, (e) => e.textContent)).includes('Prix communiqué sur demande'), 'prix masqué non indiqué');
    await noOverflow('liste des cessions');
    await shot('03-cessions-liste-390');
    ok('liste des cessions : statuts, motif de refus, prix masqué');

    // Demandes d'accès au dossier : la demande pré-qualifiée par l'équipe Wisal apparaît, le cédant ouvre le dossier
    psql(`update access_requests set status = 'prequalified' where listing_id = '${B.id}'`);
    await gotoReady(page, `${SITE}/espace/cessions?annonce=${A.id}`);
    await until(() => page.$(`li[data-ad="${A.id}"][data-highlight]`), 'annonce visée par ?annonce= mise en évidence');
    await until(() => page.$('a[href="/espace/cessions/demandes"]'), 'lien vers les demandes d’accès');
    assert((await page.$eval('a[href="/espace/cessions/demandes"]', (e) => e.textContent)).includes('1 à traiter'), 'compteur « à traiter » absent');
    await shot('03b-cessions-annonce-visee-390');
    const reqId = psql(`select id from access_requests where listing_id = '${B.id}'`);
    // Lien de la notification « Un repreneur qualifié demande votre dossier »
    await gotoReady(page, `${SITE}/espace/cessions/demandes?annonce=${B.id}`);
    await until(() => page.$(`li[data-request="${reqId}"]`), 'demande d’accès affichée');
    assert((await page.$eval(`li[data-request="${reqId}"]`, (e) => e.textContent)).includes('projet d’installation à Rabat'), 'message du repreneur absent');
    await noOverflow('demandes d’accès');
    await shot('03c-demandes-acces-390');
    await click(`li[data-request="${reqId}"]`, 'Ouvrir le dossier');
    await until(() => psql(`select status from access_requests where id = '${reqId}'`) === 'approved', 'dossier ouvert au repreneur');
    await until(async () => (await page.$eval(`li[data-request="${reqId}"]`, (e) => e.dataset.status)) === 'approved', 'statut « Dossier ouvert » affiché');
    await shot('03d-demande-acceptee-390');
    ok('demandes d’accès au dossier : lien depuis la liste, filtre par annonce, ouverture du dossier');

    await gotoReady(page, `${SITE}/espace/cessions`);
    await until(() => card(B.id), 'carte B');
    // Suppression refusée (demande de dossier) : explication + retrait proposé
    await click(`li[data-ad="${B.id}"]`, 'Supprimer');
    const why = await until(() => page.$eval(`li[data-ad="${B.id}"] [data-testid="suppression-impossible"]`, (e) => e.textContent), 'explication de la suppression impossible');
    assert(why.includes('demandes d’accès au dossier') && why.includes('retirer'), `explication incomplète : ${why}`);
    await shot('04-cession-suppression-impossible-390');
    await click(`li[data-ad="${B.id}"]`, 'Retirer');
    await until(() => statusOf('listings', B.id) === 'archived', 'cession retirée');
    ok('suppression refusée car liée (demande de dossier), message clair, retrait en un clic');

    // Republier
    await until(async () => (await page.$eval(`li[data-ad="${B.id}"]`, (e) => e.dataset.status)) === 'archived', 'carte archivée');
    await click(`li[data-ad="${B.id}"]`, 'Republier');
    await until(() => statusOf('listings', B.id) === 'pending_review', 'cession republiée (en vérification)');
    ok('republier : retour en vérification');

    // Suppression autorisée (aucun lien) : confirmation en une étape
    await click(`li[data-ad="${C.id}"]`, 'Supprimer');
    await shot('05-cession-confirmer-suppression-390');
    await click(`li[data-ad="${C.id}"]`, 'Supprimer définitivement');
    await until(() => psql(`select count(*) from listings where id = '${C.id}'`) === '0', 'cession supprimée en base');
    await until(async () => !(await card(C.id)), 'carte supprimée de la liste');
    assert(psql(`select count(*) from audit_logs where action = 'listing.deleted' and target_id = '${C.id}'`) === '1', 'audit de suppression absent');
    ok('suppression définitive autorisée : base, liste, audit');

    // Modifier (annonce refusée) puis renvoyer en vérification
    await click(`li[data-ad="${A.id}"]`, 'Corriger');
    await until(() => page.$('input[name="title"]'), 'formulaire de modification');
    await sleep(500);
    const title = await page.$('input[name="title"]');
    await title.click({ clickCount: 3 });
    await title.type('Cabinet d’omnipratique à céder, centre de Rabat');
    await noOverflow('modification de cession');
    await shot('06-cession-modifier-390');
    await click('form', 'Envoyer en vérification');
    await until(() => statusOf('listings', A.id) === 'pending_review', 'cession corrigée renvoyée en vérification');
    assert(psql(`select title from listings where id = '${A.id}'`) === 'Cabinet d’omnipratique à céder, centre de Rabat', 'titre non enregistré');
    ok('modifier une cession refusée puis la renvoyer');

    // ------------------------------------------------------------ Reventes
    const cat = psql(`select id from equip_categories where slug = 'sterilisation-autoclaves'`);
    const resale = (name) => ({ categoryId: cat, name, description: 'Autoclave entretenu chaque année, carnet de maintenance disponible, cause changement de cabinet.', condition: 'used', basePrice: 22000, yearOfPurchase: 2021 });
    const R1 = await dr('/api/equip/my-resales', { body: resale('Autoclave classe B 18 L') });
    await photo(dr, `/api/equip/my-resales/${R1.id}/photos`);
    await photo(dr, `/api/equip/my-resales/${R1.id}/photos`);
    await dr(`/api/equip/my-resales/${R1.id}/submit`, { method: 'POST' });
    psql(`update products set status = 'rejected', rejection_reason = 'Ajoutez une photo de la plaque signalétique.' where id = '${R1.id}'`);
    const R2 = await dr('/api/equip/my-resales', { body: resale('Thermodésinfecteur à supprimer') });
    await outboxDrained();

    await gotoReady(page, `${SITE}/espace/reventes`);
    await until(() => card(R2.id), 'cartes des reventes');
    assert((await page.$eval(`li[data-ad="${R1.id}"] [data-testid="motif"]`, (e) => e.textContent)).includes('plaque signalétique'), 'motif de refus de la revente absent');
    await noOverflow('liste des reventes');
    await shot('07-reventes-liste-390');
    ok('liste des reventes : statut et motif de refus');

    await click(`li[data-ad="${R2.id}"]`, 'Supprimer');
    await click(`li[data-ad="${R2.id}"]`, 'Supprimer définitivement');
    await until(() => psql(`select count(*) from products where id = '${R2.id}'`) === '0', 'revente supprimée');
    ok('revente supprimée définitivement');

    await click(`li[data-ad="${R1.id}"]`, 'Corriger');
    await until(() => page.$('input[name="basePrice"]'), 'formulaire de revente');
    await sleep(500);
    const price = await page.$('input[name="basePrice"]');
    await price.click({ clickCount: 3 });
    await price.type('19500');
    await noOverflow('modification de revente');
    await shot('08-revente-modifier-390');
    await click('form', 'Envoyer en vérification');
    await until(() => statusOf('products', R1.id) === 'pending_review', 'revente renvoyée en vérification');
    assert(psql(`select base_price from products where id = '${R1.id}'`) === '19500', 'prix non enregistré');
    ok('modifier une revente refusée puis la renvoyer');

    await gotoReady(page, `${SITE}/espace/reventes`);
    await until(() => card(R1.id), 'carte R1');
    await click(`li[data-ad="${R1.id}"]`, 'Retirer');
    await click(`li[data-ad="${R1.id}"] [role="group"]`, 'Retirer');
    await until(() => statusOf('products', R1.id) === 'archived', 'revente retirée');
    await until(async () => (await page.$eval(`li[data-ad="${R1.id}"]`, (e) => e.dataset.status)) === 'archived', 'carte revente archivée');
    await shot('09-revente-retiree-390');
    await click(`li[data-ad="${R1.id}"]`, 'Republier');
    await until(() => statusOf('products', R1.id) === 'pending_review', 'revente republiée');
    ok('retirer puis republier une revente');

    // Nouvelle revente depuis l'espace (formulaire) : brouillon créé puis photos
    await gotoReady(page, `${SITE}/espace/reventes/nouvelle`);
    await noOverflow('nouvelle revente');
    await shot('10-revente-nouvelle-390');
    ok('formulaire « Vendre du matériel » accessible sur mobile');

    // ------------------------------------------------------------ ?promouvoir= (rappel de fin de mise en avant)
    // Formules payantes (les prix par défaut sont à 0 : vente en ligne désactivée) — base de test uniquement
    if (psql(`select count(*) from settings where key = 'promotions.offers'`) === '0') {
      psql(`insert into settings (key, value) values ('promotions.offers', '[{"key":"semaine","label":"7 jours","days":7,"priceMad":149,"priority":5},{"key":"mois","label":"30 jours","days":30,"priceMad":449,"priority":5}]'::jsonb)`);
    }
    const I = await dr('/api/immo/my-listings', { body: { transaction: 'rent', category: 'medical_floor', title: 'Plateau médical de 120 m² à louer', description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.', city: 'Casablanca', price: 18000, priceUnit: 'month', surfaceM2: 120, details: {} } });
    psql(`update listings set status = 'published', published_at = now(), expires_at = now() + interval '60 days' where id = '${I.id}'`);
    await gotoReady(page, `${SITE}/espace/annonces?promouvoir=${I.id}`);
    await until(() => page.$(`li[data-ad="${I.id}"][data-highlight]`), 'annonce visée par ?promouvoir= mise en évidence');
    await until(() => page.$(`li[data-ad="${I.id}"] [role="radiogroup"]`), 'choix de formule « À la une » ouvert');
    await noOverflow('promouvoir');
    await shot('12-promouvoir-390');
    ok('?promouvoir= : annonce mise en évidence, choix de formule ouvert');

    // ------------------------------------------------------------ Exemples : noindex et plan du site
    const ex = psql(`select slug from listings where rubric = 'immo' and is_example and status = 'published' and expires_at > now() limit 1`);
    const real = psql(`select slug from listings where rubric = 'immo' and not is_example and status = 'published' and expires_at > now() limit 1`);
    assert(ex, 'aucune annonce Immo d’exemple publiée (seed:demo)');
    const robots = async (url) => {
      const html = await (await fetch(url)).text();
      return html.match(/<meta name="robots" content="([^"]+)"/)?.[1] ?? null;
    };
    const exRobots = await robots(`${SITE}/immo/annonce/${ex}`);
    assert(exRobots && exRobots.includes('noindex'), `fiche exemple sans noindex : ${exRobots}`);
    if (real) {
      const realRobots = await robots(`${SITE}/immo/annonce/${real}`);
      assert(!realRobots || !realRobots.includes('noindex'), `fiche réelle en noindex : ${realRobots}`);
    }
    const exEquip = psql(`select slug from products where is_example and status = 'published' limit 1`);
    if (exEquip) assert((await robots(`${SITE}/equip/${exEquip}`))?.includes('noindex'), 'fiche Équipement exemple sans noindex');
    const map = await (await fetch(`${API}/api/seo/sitemap/immo`)).json();
    assert(!map.items.some((i) => i.path.endsWith(`/${ex}`)), 'annonce exemple présente dans le plan du site');
    ok(`fiche exemple en noindex (${exRobots}), fiche réelle indexable, exemple hors plan du site`);

    // Repreneur : l'état vide propose de consulter les cessions ; pas d'entrée « Mes reventes »
    await login(buyer);
    await gotoReady(page, `${SITE}/espace/cessions`);
    await until(() => page.evaluate(() => document.body.innerText.includes('Voir les cabinets à céder')), 'état vide repreneur');
    const navBuyer = await page.$$eval('nav[aria-label="Mon espace"] a', (as) => as.map((a) => a.getAttribute('href')));
    assert(navBuyer.includes('/espace/cessions') && !navBuyer.includes('/espace/reventes'), `menu repreneur inattendu : ${navBuyer}`);
    await shot('11-cessions-vide-repreneur-390');
    ok('repreneur : état vide adapté, menu sans reventes');
  } finally {
    await browser.close();
  }
  console.log(`Captures : ${CAPTURES}`);
  console.log('E2E_ESPACE_ANNONCES_OK');
}

main().catch((e) => {
  console.error(`ÉCHEC : ${e.stack ?? e.message}`);
  process.exit(1);
});
