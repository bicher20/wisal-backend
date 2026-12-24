// Gestes communs des parcours dans Chrome. Un vrai clic sur un élément visible, activé et immobile (« locator » de Puppeteer),
// puis l'attente d'un état : jamais un délai fixe. L'attente s'arrête dès que la page signale un champ en erreur ou que l'API refuse
// une écriture, en citant le message. Avant chaque clic, les saisies faites sont relues : un site qui en efface une est pris sur le fait.
import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { CHROME, hydrated } from '../e2e-env.mjs';
import { attendre, masquer } from './pile.mjs';

const DELAI = 30_000;
const LARGEUR_TELEPHONE = 390;
/** Par page : saisies à retrouver intactes, dernière écriture refusée par l'API, refus attendu par le parcours. */
const suivis = new WeakMap();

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
      const suivi = { saisies: [], refus: null, refusAttendu: false };
      suivis.set(page, suivi);
      page.on('response', async (rep) => {
        // GET : un 401 ou un 403 est une réponse normale. Renouvellement de session d'un visiteur : 401 normal aussi
        if (rep.status() < 400 || !rep.url().includes('/api/') || ['GET', 'OPTIONS'].includes(rep.request().method()) || rep.url().endsWith('/api/auth/refresh')) return;
        const corps = await rep.json().catch(() => null);
        suivi.refus = `${rep.status()} ${corps?.code ?? ''} ${corps?.message ?? ''} (${rep.request().method()} ${new URL(rep.url()).pathname})`;
      });
      ouverts.push({ contexte, page });
      return page;
    },
    /** Une capture par page encore ouverte, et le HTML de ses formulaires et fenêtres (mots de passe, codes et jetons retirés). */
    async captures(nom) {
      for (const [i, { page }] of ouverts.entries()) {
        const fichier = `${nom}-${i + 1}.png`;
        await page.screenshot({ path: path.join(captures, fichier), fullPage: true }).then(() => noter(`[capture] ${fichier} : ${page.url()}`), (e) => noter(`[capture impossible] ${fichier} : ${e.message}`));
        const html = await page
          .evaluate(() => {
            const visibles = [...document.querySelectorAll('[role="dialog"], form')].filter((e) => e.checkVisibility() && !e.parentElement.closest('[role="dialog"], form'));
            return (visibles.length ? visibles : [document.querySelector('main') ?? document.body])
              .map((e) => {
                const copie = e.cloneNode(true);
                copie.querySelectorAll('script, style, svg').forEach((x) => x.remove());
                copie.querySelectorAll('input[type="password"], input[autocomplete="one-time-code"]').forEach((x) => x.setAttribute('value', '[masqué]'));
                return copie.outerHTML;
              })
              .join('\n\n');
          })
          .catch((e) => `HTML illisible : ${e.message}`);
        writeFileSync(path.join(captures, `${nom}-${i + 1}.html`), masquer(html).slice(0, 300_000));
      }
    },
    async fermerPages() {
      for (const { contexte } of ouverts.splice(0)) await contexte.close().catch(() => undefined);
    },
    fermer: () => chrome.close(),
  };
}

export async function aller(page, url) {
  const suivi = suivis.get(page);
  Object.assign(suivi, { saisies: [], refus: null });
  await page.bringToFront();
  await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
  await hydrated(page, { timeout: 60_000 });
}

/** Le parcours provoque lui-même une erreur (refus de l'API, champ invalide) : elle ne l'arrête pas. */
export const erreurAttendue = (page, attendue = true) => Object.assign(suivis.get(page), { refusAttendu: attendue, refus: null });

/** Messages affichés sous les champs en erreur (site et admin). */
export const champsEnErreur = (page) =>
  page.evaluate(() => {
    const visible = (e) => e.checkVisibility({ visibilityProperty: true }) && e.innerText.trim();
    const messages = [...document.querySelectorAll('[data-slot="field-error"], .ant-form-item-explain-error, form p[role="alert"], form p.text-danger, section p[role="alert"], fieldset p[role="alert"]')].filter(visible).map((e) => e.innerText.trim());
    const muets = [...document.querySelectorAll('input[aria-invalid="true"], textarea[aria-invalid="true"]')].filter((e) => !messages.length && e.checkVisibility()).map((e) => `champ « ${e.labels?.[0]?.innerText ?? e.name} » signalé sans message`);
    return [...new Set([...messages, ...muets])];
  });

/**
 * Attend que `essai` rende quelque chose. S'arrête tout de suite si l'API a refusé une écriture ou si un champ reste en erreur
 * (deux lectures de suite), sauf quand le parcours l'a annoncé (`erreurAttendue`).
 */
async function jusqua(page, quoi, essai, delai = DELAI) {
  const suivi = suivis.get(page);
  const fin = Date.now() + delai;
  let avant = '';
  for (;;) {
    // Navigation en cours : la page n'existe plus un court instant, l'essai suivant la retrouve
    const vu = await essai().catch((e) => {
      if (/context was destroyed|detached|Cannot find context|Target closed/i.test(e.message)) return null;
      throw e;
    });
    if (vu) return vu;
    if (!suivi.refusAttendu) {
      const erreurs = suivi.refus ? [`l'API a refusé : ${suivi.refus}`] : await champsEnErreur(page).catch(() => []);
      const maintenant = erreurs.join(' | ');
      if (maintenant && (suivi.refus || maintenant === avant)) throw new Error(`${quoi} : impossible, ${maintenant}`);
      avant = maintenant;
    }
    if (Date.now() > fin) throw new Error(`${quoi} : toujours pas après ${Math.round(delai / 1000)} s sur ${page.url()}`);
    await new Promise((ok) => setTimeout(ok, 150));
  }
}

/** Relit les saisies encore à l'écran : une valeur changée sans geste de la personne est un défaut du site. */
export async function verifierSaisies(page) {
  for (const { champ, valeur, nom } of suivis.get(page).saisies) {
    const lue = await champ.evaluate((e) => (e.isConnected && e.checkVisibility() ? e.value : null)).catch(() => null);
    if (lue !== null && lue !== valeur) throw new Error(`Saisie perdue : « ${nom} » contenait ${valeur.length} caractères, le site en garde ${lue.length} (${page.url()})`);
  }
}

/**
 * Vrai clic sur un élément immobile. La page passe d'abord devant les autres : en arrière-plan, Chrome fige ses animations, et une
 * bulle ou une fenêtre qui s'ouvre n'est jamais immobile.
 */
async function toucher(page, element, nom) {
  await page.bringToFront();
  await element.asLocator().setTimeout(DELAI).click().catch((e) => {
    throw new Error(`« ${nom} » ne se laisse pas cliquer sur ${page.url()} : ${e.message}`);
  });
}
/** Clic d'une personne, après relecture de ses saisies. */
async function clic(page, element, nom) {
  await verifierSaisies(page);
  // Nouveau geste : un refus déjà vu ne compte plus
  suivis.get(page).refus = null;
  await toucher(page, element, nom);
}

/** Premier élément visible et activé du sélecteur, attendu s'il le faut. */
export const element = (page, selecteur) =>
  jusqua(page, `Élément « ${selecteur} »`, async () => {
    for (const e of await page.$$(selecteur)) if (await e.evaluate((x) => x.checkVisibility({ visibilityProperty: true }) && !x.disabled && x.getAttribute('aria-disabled') !== 'true')) return e;
    return null;
  });
export const cliquer = async (page, selecteur) => clic(page, await element(page, selecteur), selecteur);

/**
 * Remplace tout le contenu d'un champ par de vraies frappes. Pas `fill()` de Puppeteer : il écrit `value` sans passer par le clavier,
 * React ne le voit pas, et la valeur disparaît au rendu suivant (ou s'ajoute à celle qui était préremplie).
 */
async function taper(page, champ, valeur, nom) {
  await toucher(page, champ, nom);
  await champ.evaluate((e) => e.select());
  if (valeur) await page.keyboard.type(valeur);
  else await page.keyboard.press('Delete');
  const lue = await champ.evaluate((e) => e.value);
  if (lue !== valeur) throw new Error(`Champ « ${nom} » : ${valeur.length} caractères tapés, ${lue.length} affichés`);
  const { saisies } = suivis.get(page);
  const deja = await Promise.all(saisies.map((x) => x.champ.evaluate((a, b) => a === b, champ).catch(() => true)));
  suivis.get(page).saisies = [...saisies.filter((_, k) => !deja[k]), { champ, valeur, nom }];
}
export const saisir = async (page, selecteur, valeur) => taper(page, await element(page, selecteur), valeur, selecteur);

/**
 * Élément visible et utilisable de `selecteur` dont le texte vaut `texte` (ou commence par lui : `debut`), attendu s'il le faut.
 * `dans` : [sélecteur, texte contenu] du bloc qui l'entoure (ligne d'un tableau, carte d'une liste).
 */
export async function trouver(page, selecteur, texte, { debut = false, dans } = {}) {
  return jusqua(page, `« ${texte} » (${selecteur}${dans ? `, dans « ${dans[1]} »` : ''})`, async () =>
    (
      await page.evaluateHandle(
        (sel, t, d, bloc) => {
          const net = (e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim();
          const racines = bloc ? [...document.querySelectorAll(bloc[0])].filter((b) => net(b).includes(bloc[1])) : [document];
          return racines
            .flatMap((r) => [...r.querySelectorAll(sel)])
            .find((e) => e.checkVisibility({ visibilityProperty: true }) && !e.disabled && e.getAttribute('aria-disabled') !== 'true' && (d ? net(e).startsWith(t) : net(e) === t));
        },
        selecteur,
        texte,
        debut,
        dans ?? null,
      )
    ).asElement(),
  );
}
/** Clic sur un bouton, un lien ou une option d'après son texte. */
export async function appuyer(page, texte, { sur = 'button, a, [role="radio"]', ...options } = {}) {
  await clic(page, await trouver(page, sur, texte, options), texte);
}
/** Champ de texte d'après le début de son libellé visible (`dans` : voir `trouver`). */
export async function remplir(page, libelle, valeur, { dans } = {}) {
  const label = await trouver(page, 'label', libelle, { debut: true, dans });
  const champ = (await label.evaluateHandle((l) => l.control ?? l.parentElement.querySelector('input, textarea'))).asElement();
  if (!champ) throw new Error(`Aucun champ sous le libellé « ${libelle} »`);
  await taper(page, champ, valeur, libelle);
}
/** Liste déroulante du site : ouvre la liste au libellé donné, choisit l'option qui commence par `option`. */
export async function choisir(page, libelle, option) {
  const liste = await trouver(page, '[data-slot="select"]', libelle, { debut: true });
  await clic(page, await liste.$('button'), libelle);
  await appuyer(page, option, { sur: '[role="option"]', debut: true });
  await attendreEtat(page, 'liste refermée', () => !document.querySelector('[role="listbox"]'));
}
/** Attend que le HTML d'une page du site contienne un motif : son cache est vidé par le worker, juste après une écriture. */
export const attendrePage = (url, motif) => attendre(`${motif} sur ${url}`, () => fetch(url, { signal: AbortSignal.timeout(20_000) }).then(async (r) => r.ok && (motif instanceof RegExp ? motif.test(await r.text()) : (await r.text()).includes(motif))));
/** Sur téléphone, rien ne doit dépasser de l'écran : sinon la page glisse de côté et des boutons sortent. */
export async function verifierLargeur(page) {
  const largeur = await page.evaluate(() => document.documentElement.scrollWidth);
  if (largeur > LARGEUR_TELEPHONE) throw new Error(`Page de ${largeur} px sur un écran de ${LARGEUR_TELEPHONE} px : ${page.url()}`);
}

/** Attend qu'une condition, évaluée dans la page, soit vraie. */
export const attendreEtat = (page, quoi, condition, ...args) => jusqua(page, quoi, () => page.evaluate(condition, ...args));
/** Texte réellement affiché dans la page. */
export const attendreTexte = (page, texte) => attendreEtat(page, `« ${texte} » à l'écran`, (t) => document.body.innerText.includes(t), texte);
/** Adresse de la page : chemin exact, ou expression à respecter. */
export const attendreChemin = (page, chemin) =>
  attendreEtat(page, `page ${chemin}`, (c, motif) => (motif ? new RegExp(motif).test(location.pathname) : location.pathname === c), String(chemin), chemin instanceof RegExp ? chemin.source : null);

/** Code à 6 chiffres : l'envoi part tout seul au sixième chiffre. */
export async function saisirCode(page, code) {
  const champ = await element(page, 'input[autocomplete="one-time-code"]');
  await page.bringToFront();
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
  await toucher(page, (await libelle.$('[data-slot="checkbox-control"]')) ?? libelle, await libelle.evaluate((l) => l.innerText.trim()));
  await attendreEtat(page, 'case cochée', (l) => l.querySelector('input').checked, libelle);
}
