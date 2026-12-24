// Gestes communs des parcours dans Chrome. Un vrai clic sur un élément visible, activé et immobile (« locator » de Puppeteer),
// puis l'attente d'un état : jamais un délai fixe.
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import { CHROME, hydrated } from '../e2e-env.mjs';
import { attendre } from './pile.mjs';

const DELAI = 30_000;
const LARGEUR_TELEPHONE = 390;

export async function ouvrirNavigateur({ captures, noter }) {
  const chrome = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=fr-FR'] });
  const ouverts = [];
  return {
    /** Page dans un contexte neuf : cookies à part. Le port ne sépare pas les cookies, site et admin partagent « localhost ». */
    async page({ cookies = [], telephone = false } = {}) {
      const contexte = await chrome.createBrowserContext();
      if (cookies.length) await contexte.setCookie(...cookies);
      const page = await contexte.newPage();
      page.setDefaultTimeout(DELAI);
      await page.setViewport(telephone ? { width: LARGEUR_TELEPHONE, height: 844, isMobile: true, hasTouch: true } : { width: 1360, height: 900 });
      page.on('pageerror', (e) => noter(`[erreur de page] ${page.url()} ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && noter(`[console] ${page.url()} ${m.text()}`));
      page.on('response', (r) => r.status() >= 400 && r.url().includes('/api/') && noter(`[${r.status()}] ${r.request().method()} ${r.url()}`));
      ouverts.push({ contexte, page });
      return page;
    },
    /** Une capture par page encore ouverte. */
    async captures(nom) {
      for (const [i, { page }] of ouverts.entries()) {
        const fichier = `${nom}-${i + 1}.png`;
        await page.screenshot({ path: path.join(captures, fichier), fullPage: true }).then(() => noter(`[capture] ${fichier} : ${page.url()}`), (e) => noter(`[capture impossible] ${fichier} : ${e.message}`));
      }
    },
    async fermerPages() {
      for (const { contexte } of ouverts.splice(0)) await contexte.close().catch(() => undefined);
    },
    fermer: () => chrome.close(),
  };
}

export async function aller(page, url) {
  await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
  await hydrated(page, { timeout: 60_000 });
}

/** Attend l'élément (visible, activé, immobile) puis agit ; un échec nomme le sélecteur. */
const agir = (page, selecteur, geste) =>
  geste(page.locator(selecteur).setTimeout(DELAI)).catch((e) => {
    throw new Error(`Élément « ${selecteur} » inutilisable sur ${page.url()} : ${e.message}`);
  });
export const cliquer = (page, selecteur) => agir(page, selecteur, (l) => l.click());
export const saisir = (page, selecteur, valeur) => agir(page, selecteur, (l) => l.fill(valeur));

/**
 * Élément visible et utilisable de `selecteur` dont le texte vaut `texte` (ou commence par lui : `debut`), attendu s'il le faut.
 * `dans` : [sélecteur, texte contenu] du bloc qui l'entoure (ligne d'un tableau, carte d'une liste).
 */
export async function trouver(page, selecteur, texte, { debut = false, dans } = {}) {
  const h = await page
    .waitForFunction(
      (sel, t, d, bloc) => {
        const net = (e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim();
        const racines = bloc ? [...document.querySelectorAll(bloc[0])].filter((b) => net(b).includes(bloc[1])) : [document];
        return racines
          .flatMap((r) => [...r.querySelectorAll(sel)])
          .find((e) => e.checkVisibility({ visibilityProperty: true }) && !e.disabled && e.getAttribute('aria-disabled') !== 'true' && (d ? net(e).startsWith(t) : net(e) === t));
      },
      { timeout: DELAI },
      selecteur,
      texte,
      debut,
      dans ?? null,
    )
    .catch(() => {
      throw new Error(`« ${texte} » (${selecteur}${dans ? `, dans « ${dans[1]} »` : ''}) introuvable ou inactif sur ${page.url()}`);
    });
  return h.asElement();
}
/** Clic sur un bouton, un lien ou une option d'après son texte. */
export async function appuyer(page, texte, { sur = 'button, a, [role="radio"]', ...options } = {}) {
  const e = await trouver(page, sur, texte, options);
  await e.asLocator().setTimeout(DELAI).click();
}
/** Champ de texte d'après le début de son libellé. */
export async function remplir(page, libelle, valeur) {
  const label = await trouver(page, 'label', libelle, { debut: true });
  const champ = (await label.evaluateHandle((l) => l.control ?? l.parentElement.querySelector('input, textarea'))).asElement();
  if (!champ) throw new Error(`Aucun champ sous le libellé « ${libelle} »`);
  await champ.asLocator().setTimeout(DELAI).fill(valeur);
}
/** Liste déroulante du site : ouvre la liste au libellé donné, choisit l'option qui commence par `option`. */
export async function choisir(page, libelle, option) {
  const liste = await trouver(page, '[data-slot="select"]', libelle, { debut: true });
  await (await liste.$('button')).asLocator().setTimeout(DELAI).click();
  await appuyer(page, option, { sur: '[role="option"]', debut: true });
  await page.waitForFunction(() => !document.querySelector('[role="listbox"]'));
}
/** Attend que le HTML d'une page du site contienne un motif : son cache est vidé par le worker, juste après une écriture. */
export const attendrePage = (url, motif) => attendre(`${motif} sur ${url}`, () => fetch(url, { signal: AbortSignal.timeout(20_000) }).then(async (r) => r.ok && (motif instanceof RegExp ? motif.test(await r.text()) : (await r.text()).includes(motif))));
/** Sur téléphone, rien ne doit dépasser de l'écran : sinon la page glisse de côté et des boutons sortent. */
export async function verifierLargeur(page) {
  const largeur = await page.evaluate(() => document.documentElement.scrollWidth);
  if (largeur > LARGEUR_TELEPHONE) throw new Error(`Page de ${largeur} px sur un écran de ${LARGEUR_TELEPHONE} px : ${page.url()}`);
}

/** Texte réellement affiché dans la page. */
export const attendreTexte = (page, texte, delai = DELAI) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: delai }, texte).catch(() => {
    throw new Error(`« ${texte} » n'apparaît pas sur ${page.url()}`);
  });
export const attendreChemin = (page, chemin) =>
  page.waitForFunction((c) => location.pathname === c, { timeout: DELAI }, chemin).catch(() => {
    throw new Error(`Page ${chemin} attendue, page affichée : ${page.url()}`);
  });

/** Code à 6 chiffres : l'envoi part tout seul au sixième chiffre. */
export async function saisirCode(page, code) {
  const champ = await page.waitForSelector('input[autocomplete="one-time-code"]');
  await champ.focus();
  await page.keyboard.type(code);
}

const CASES = 'label:has(input[type="checkbox"])';
/** Libellés des cases à cocher d'un formulaire. */
export const cases = (page, formulaire) => page.$$eval(`${formulaire} ${CASES}`, (ls) => ls.map((l) => l.innerText.trim()));
/** Coche la case numéro `i` ; elle devait être décochée. */
export async function cocher(page, formulaire, i) {
  const libelle = (await page.$$(`${formulaire} ${CASES}`))[i];
  const cochee = () => libelle.$eval('input', (x) => x.checked);
  if (await cochee()) throw new Error('Case déjà cochée : l’accord doit être un geste de la personne');
  // La case elle-même : au milieu du libellé, il peut y avoir un lien (conditions générales)
  await ((await libelle.$('[data-slot="checkbox-control"]')) ?? libelle).click();
  await page.waitForFunction((l) => l.querySelector('input').checked, {}, libelle);
}
