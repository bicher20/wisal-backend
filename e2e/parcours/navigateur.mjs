// Gestes communs des parcours dans Chrome. Un vrai clic sur un élément visible, activé et immobile (« locator » de Puppeteer),
// puis l'attente d'un état : jamais un délai fixe.
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import { CHROME, hydrated } from '../e2e-env.mjs';
import { masquer } from './pile.mjs';

const DELAI = 30_000;

export async function ouvrirNavigateur({ captures, noter }) {
  const chrome = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=fr-FR'] });
  const ouverts = [];
  return {
    /** Page dans un contexte neuf : cookies à part. Le port ne sépare pas les cookies, site et admin partagent « localhost ». */
    async page({ cookies = [] } = {}) {
      const contexte = await chrome.createBrowserContext();
      if (cookies.length) await contexte.setCookie(...cookies);
      const page = await contexte.newPage();
      page.setDefaultTimeout(DELAI);
      await page.setViewport({ width: 1360, height: 900 });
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
  await libelle.click();
  await page.waitForFunction((l) => l.querySelector('input').checked, {}, libelle);
}
