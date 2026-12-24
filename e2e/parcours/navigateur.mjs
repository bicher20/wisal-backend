// Gestes communs des parcours dans Chrome. Un vrai clic sur un élément visible, activé, immobile et non recouvert (`toucher`, gestes.mjs),
// puis l'attente d'un état : jamais un délai fixe. L'attente s'arrête dès que la page signale un champ en erreur. Une écriture refusée
// par l'API fait toujours échouer, même si l'écran annonce une réussite. Avant chaque clic, les saisies faites sont relues : un site qui en efface une est pris sur le fait.
import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { API, CHROME, hydrated, logMark, otpFor } from '../e2e-env.mjs';
import { attendreEnvoi, attendrePage, passager, relireSaisies, resteOccupe, suivreRequetes, toucher } from './gestes.mjs';
import { argumentsReseau, masquer } from './pile.mjs';

export { attendrePage };

const DELAI = 30_000;
const LARGEUR_TELEPHONE = 390;
/** Par page : saisies à retrouver intactes, et requêtes vers l'API (`suivreRequetes`). */
const suivis = new WeakMap();
/** « a » ou « b » : un texte, ou plusieurs admis. */
const dire = (texte) => `« ${[texte].flat().join(' » ou « ')} »`;
/** Au-delà, un bouton désactivé, recouvert ou occupé est signalé, même s'il finit par se laisser cliquer. */
const LENT = 3_000;
let signaler = () => undefined;
/** Seulement l'API de ce passage : une mesure d'audience ou un service extérieur a aussi des adresses en « /api/ ». */
const versApi = (url) => url.startsWith(`${new URL(API).origin}/api/`);

/**
 * `services` : seules adresses que Chrome peut joindre. `interdite` : page locale qui répond, mais hors de cette liste. Chrome doit échouer
 * à l'ouvrir, sinon la barrière ne marche pas et rien n'est joué. Aucune adresse extérieure n'est essayée.
 */
export async function ouvrirNavigateur({ captures, noter, services, interdite }) {
  const chrome = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=fr-FR', ...argumentsReseau(services)] });
  try {
    if (!(await fetch(interdite, { redirect: 'error' })).ok) throw new Error(`${interdite} ne répond pas : barrière de Chrome impossible à vérifier`);
    const essai = await chrome.newPage();
    const ouverte = await essai.goto(interdite, { timeout: 15_000 }).then(() => true, () => false);
    if (ouverte) throw new Error(`Chrome a pu ouvrir ${interdite}, hors des services du parcours`);
    await essai.close();
  } catch (e) {
    await chrome.close().catch(() => undefined);
    throw e;
  }
  const ouverts = [];
  return {
    /** Où dire ce qui ne fait pas échouer (bouton resté bloqué) : change à chaque parcours. */
    signalerA: (f) => {
      signaler = f;
    },
    /** Aucune page n'a d'écriture refusée ou envoyée deux fois. Attend d'abord les réponses qui manquent. */
    async verifier() {
      const attente = Date.now() + 10_000;
      for (const { page } of ouverts) {
        const { requetes } = suivis.get(page);
        while (requetes.enAttente().length && Date.now() < attente) await new Promise((ok) => setTimeout(ok, 100));
        requetes.verifier({ fin: true });
        if (requetes.enAttente().length) signaler(`écriture encore sans réponse à la fin du parcours : ${requetes.enAttente().join(', ')}`);
      }
    },
    verifierMaintenant: () => ouverts.forEach(({ page }) => suivis.get(page).requetes.verifier()),
    /** Page dans un contexte neuf : cookies à part. Le port ne sépare pas les cookies, site et admin partagent « localhost ». */
    async page({ cookies = [], telephone = false, telechargements } = {}) {
      const contexte = await chrome.createBrowserContext(telechargements ? { downloadBehavior: { policy: 'allow', downloadPath: telechargements } } : {});
      if (cookies.length) await contexte.setCookie(...cookies);
      const page = await contexte.newPage();
      page.setDefaultTimeout(DELAI);
      await page.setViewport(telephone ? { width: LARGEUR_TELEPHONE, height: 844, isMobile: true, hasTouch: true } : { width: 1360, height: 900 });
      page.on('pageerror', (e) => noter(`[erreur de page] ${page.url()} ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && noter(`[console] ${page.url()} ${m.text()}`));
      page.on('response', (r) => r.status() >= 400 && r.url().includes('/api/') && noter(`[${r.status()}] ${r.request().method()} ${r.url()}`));
      const requetes = suivreRequetes();
      suivis.set(page, { saisies: [], requetes });
      page.on('request', (r) => versApi(r.url()) && r.method() !== 'OPTIONS' && requetes.partie(r, r.method(), new URL(r.url()).pathname, r.postData()));
      page.on('requestfailed', (r) => requetes.repondue(r, r.failure()?.errorText === 'net::ERR_ABORTED' ? -1 : 0, r.failure()?.errorText));
      page.on('response', async (rep) => {
        const corps = rep.status() >= 400 ? await rep.json().catch(() => null) : null;
        requetes.repondue(rep.request(), rep.status(), `${corps?.code ?? ''} ${corps?.message ?? ''}`.trim());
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
  suivis.get(page).saisies = [];
  await page.bringToFront();
  await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
  await hydrated(page, { timeout: 60_000 });
}

/** Le parcours provoque lui-même une erreur (refus de l'API, champ invalide) : elle ne l'arrête pas. Vaut pour les requêtes parties ensuite. */
export const erreurAttendue = (page, attendue = true) => {
  suivis.get(page).requetes.attendu = attendue;
};

/** Messages affichés sous les champs en erreur (site et admin). */
export const champsEnErreur = (page) =>
  page.evaluate(() => {
    const visible = (e) => e.checkVisibility({ visibilityProperty: true }) && e.innerText.trim();
    const messages = [...document.querySelectorAll('[data-slot="field-error"], .ant-form-item-explain-error, form p[role="alert"], form p.text-danger, section p[role="alert"], fieldset p[role="alert"]')].filter(visible).map((e) => e.innerText.trim());
    const muets = [...document.querySelectorAll('input[aria-invalid="true"], textarea[aria-invalid="true"]')].filter((e) => !messages.length && e.checkVisibility()).map((e) => `champ « ${e.labels?.[0]?.innerText ?? e.name} » signalé sans message`);
    return [...new Set([...messages, ...muets])];
  });

/**
 * Attend que `essai` rende quelque chose. S'arrête si un champ reste en erreur (deux lectures de suite), sauf quand le parcours l'a annoncé
 * (`erreurAttendue`), et si l'API a refusé une écriture : même quand `essai` a réussi, le texte attendu pouvait déjà être affiché.
 */
async function jusqua(page, quoi, essai, delai = DELAI) {
  const { requetes } = suivis.get(page);
  const fin = Date.now() + delai;
  let avant = '';
  for (;;) {
    // Navigation en cours : la page n'existe plus un court instant, l'essai suivant la retrouve
    const vu = await essai().catch((e) => {
      if (passager(e)) return null;
      throw e;
    });
    requetes.verifier();
    if (vu) return vu;
    if (!requetes.attendu) {
      const maintenant = (await champsEnErreur(page).catch(() => [])).join(' | ');
      if (maintenant && maintenant === avant) throw new Error(`${quoi} : impossible, ${maintenant}`);
      avant = maintenant;
    }
    if (Date.now() > fin) throw new Error(`${quoi} : toujours pas après ${Math.round(delai / 1000)} s sur ${page.url()}`);
    await new Promise((ok) => setTimeout(ok, 150));
  }
}

/** Relit les saisies encore à l'écran : une valeur changée sans geste de la personne est un défaut du site. */
export const verifierSaisies = (page) => relireSaisies(page, suivis.get(page).saisies);

/** Messages et fenêtres affichés, pour expliquer un clic sans effet. */
const lireEcran = (page) =>
  page.evaluate(() => {
    const textes = (selecteur) =>
      [...document.querySelectorAll(selecteur)].filter((e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true })).map((e) => e.innerText.replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean);
    return { messages: textes('.ant-message-notice, .ant-notification-notice, .ant-form-item-explain-error, [role="alert"], [data-slot="toast"]'), fenetres: textes('.ant-popover, [role="dialog"], [role="alertdialog"]') };
  });

/**
 * Clic d'une personne, après relecture de ses saisies. `chercher` : retrouve l'élément à chaque essai ; `chercher.present` : le même, même
 * désactivé. `envoie` : requête que ce clic doit faire partir, une fois, et que l'API doit accepter ; à donner pour tout clic qui écrit.
 */
async function clic(page, chercher, nom, envoie) {
  let vu;
  await jusqua(page, `« ${nom} »`, async () => {
    const e = await chercher();
    if (e || (await chercher.present())) vu ??= Date.now();
    return e;
  }).catch((e) => {
    throw vu && /toujours pas/.test(e.message) ? new Error(`${e.message} (affiché, mais désactivé depuis ${Math.round((Date.now() - vu) / 1000)} s)`) : e;
  });
  await verifierSaisies(page);
  const { requetes } = suivis.get(page);
  const parti = envoie && requetes.clic(nom, envoie);
  const e = await toucher(page, chercher, nom, { delai: DELAI });
  const attente = Date.now() - vu;
  if (attente > LENT) signaler(`« ${nom} » est resté désactivé, recouvert ou en mouvement pendant ${Math.round(attente / 1000)} s avant de se laisser cliquer (${page.url()})`);
  if (!parti) return;
  await attendreEnvoi({ clic: parti, suivi: requetes, lireEcran: () => lireEcran(page) });
  if (await resteOccupe(e)) signaler(`« ${nom} » reste occupé après la réponse de l'API (${page.url()})`);
}

/** Premier élément visible et activé du sélecteur, maintenant ; `null` sinon. */
const premier = (page, selecteur) => {
  const parmi = (utilisable) => async () => {
    for (const e of await page.$$(selecteur)) if (await e.evaluate((x, u) => x.checkVisibility({ visibilityProperty: true }) && (!u || (!x.disabled && x.getAttribute('aria-disabled') !== 'true')), utilisable)) return e;
    return null;
  };
  return Object.assign(parmi(true), { present: parmi(false) });
};
/** Le même, attendu s'il le faut. */
export const element = (page, selecteur) => jusqua(page, `Élément « ${selecteur} »`, premier(page, selecteur));
/** Élément affiché, même désactivé. */
export const visible = (page, selecteur) => jusqua(page, `Élément affiché « ${selecteur} »`, premier(page, selecteur).present);
/** Vrai clic sur un élément désactivé, pour prouver qu'il l'est : au parcours de vérifier ensuite que rien n'a changé. */
export const forcer = (page, selecteur) => toucher(page, premier(page, selecteur).present, selecteur, { delai: DELAI, memeBloque: true });
export const cliquer = (page, selecteur, { envoie } = {}) => clic(page, premier(page, selecteur), selecteur, envoie);

/**
 * Remplace tout le contenu d'un champ par de vraies frappes. Pas `fill()` de Puppeteer : il écrit `value` sans passer par le clavier,
 * React ne le voit pas, et la valeur disparaît au rendu suivant (ou s'ajoute à celle qui était préremplie).
 */
async function taper(page, chercher, valeur, nom) {
  await jusqua(page, `Champ « ${nom} »`, chercher);
  const champ = await toucher(page, chercher, nom, { delai: DELAI });
  await champ.evaluate((e) => e.select());
  if (valeur) await page.keyboard.type(valeur);
  else await page.keyboard.press('Delete');
  const lue = await champ.evaluate((e) => (e.isConnected ? e.value : null));
  if (lue === null) throw new Error(`Saisie perdue : le site a remplacé le champ « ${nom} » pendant la frappe (${page.url()})`);
  if (lue !== valeur) throw new Error(`Champ « ${nom} » : ${valeur.length} caractères tapés, ${lue.length} affichés`);
  const { saisies } = suivis.get(page);
  const deja = await Promise.all(saisies.map((x) => x.champ.evaluate((a, b) => a === b, champ).catch(() => true)));
  suivis.get(page).saisies = [...saisies.filter((_, k) => !deja[k]), { champ, chercher, chemin: new URL(page.url()).pathname, valeur, nom }];
}
export const saisir = (page, selecteur, valeur) => taper(page, premier(page, selecteur), valeur, selecteur);
/** Choisit un fichier : le champ, souvent caché derrière un bouton, est attendu puis rempli. */
export async function joindre(page, selecteur, chemin) {
  await (await jusqua(page, `Champ de fichier « ${selecteur} »`, () => page.$(selecteur))).uploadFile(chemin);
}

/**
 * Élément visible et utilisable de `selecteur` dont le texte vaut `texte` (ou commence par lui : `debut`), attendu s'il le faut.
 * `texte` : une liste accepte plusieurs textes, le temps qu'un changement du site ou de l'admin arrive dans leur main.
 * `dans` : [sélecteur, texte contenu] du bloc qui l'entoure (ligne d'un tableau, carte d'une liste).
 */
export const trouver = (page, selecteur, texte, options = {}) =>
  jusqua(page, `${dire(texte)} (${selecteur}${options.dans ? `, dans « ${options.dans[1]} »` : ''})`, parTexte(page, selecteur, texte, options));
/** Le même, maintenant ; `null` s'il n'y est pas. */
const parTexte = (page, selecteur, texte, { debut = false, dans } = {}) => {
  const parmi = (utilisable) => async () =>
    (
      await page.evaluateHandle(
        (sel, t, d, bloc, u) => {
          const net = (e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim();
          const racines = bloc ? [...document.querySelectorAll(bloc[0])].filter((b) => net(b).includes(bloc[1])) : [document];
          return racines
            .flatMap((r) => [...r.querySelectorAll(sel)])
            .find((e) => e.checkVisibility({ visibilityProperty: true }) && (!u || (!e.disabled && e.getAttribute('aria-disabled') !== 'true')) && t.some((x) => (d ? net(e).startsWith(x) : net(e) === x)));
        },
        selecteur,
        [texte].flat(),
        debut,
        dans ?? null,
        utilisable,
      )
    ).asElement();
  return Object.assign(parmi(true), { present: parmi(false) });
};
/** Clic sur un bouton, un lien ou une option d'après son texte. */
export const appuyer = (page, texte, { sur = 'button, a, [role="radio"]', envoie, ...options } = {}) => clic(page, parTexte(page, sur, texte, options), [texte].flat().join(' » ou « '), envoie);
/**
 * Bouton d'une bulle ou fenêtre de confirmation, reconnue à sa question. `envoie` est obligatoire : une bulle refermée sans rien confirmer
 * ressemble à une réussite.
 */
export const confirmer = (page, question, bouton, envoie) => {
  if (!envoie) throw new Error(`« ${bouton} » : dire quelle requête la confirmation doit envoyer`);
  return appuyer(page, bouton, { dans: ['.ant-popover, [role="dialog"], [role="alertdialog"]', question], envoie });
};
/** Champ de texte d'après le début de son libellé visible (`dans` : voir `trouver`). */
export const remplir = (page, libelle, valeur, { dans } = {}) =>
  taper(
    page,
    async () => {
      const label = await parTexte(page, 'label', libelle, { debut: true, dans })();
      return label && (await label.evaluateHandle((l) => l.control ?? l.parentElement?.querySelector('input, textarea') ?? null)).asElement();
    },
    valeur,
    libelle,
  );
/** Liste déroulante du site : ouvre la liste au libellé donné, choisit l'option qui commence par `option`. */
export async function choisir(page, libelle, option) {
  const bouton = async () => (await parTexte(page, '[data-slot="select"]', libelle, { debut: true })())?.$('button') ?? null;
  await clic(page, Object.assign(bouton, { present: bouton }), libelle);
  await appuyer(page, option, { sur: '[role="option"]', debut: true });
  await attendreEtat(page, 'liste refermée', () => !document.querySelector('[role="listbox"]'));
}
/** Sur téléphone, rien ne doit dépasser de l'écran : sinon la page glisse de côté et des boutons sortent. */
export async function verifierLargeur(page) {
  const largeur = await page.evaluate(() => document.documentElement.scrollWidth);
  if (largeur > LARGEUR_TELEPHONE) throw new Error(`Page de ${largeur} px sur un écran de ${LARGEUR_TELEPHONE} px : ${page.url()}`);
}

/** Attend qu'une condition, évaluée dans la page, soit vraie. */
export const attendreEtat = (page, quoi, condition, ...args) => jusqua(page, quoi, () => page.evaluate(condition, ...args));
/** Texte réellement affiché dans la page. */
export const attendreTexte = (page, texte) => attendreEtat(page, `${dire(texte)} à l'écran`, (t) => t.some((x) => document.body.innerText.includes(x)), [texte].flat());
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
/** Numéro de la case dont le libellé contient `texte`, attendue : les accords nommés arrivent après le formulaire. */
export const attendreCase = async (page, formulaire, texte) =>
  (
    await jusqua(page, `Case « ${texte} » de « ${formulaire} »`, async () => {
      const i = (await cases(page, formulaire)).findIndex((l) => l.includes(texte));
      return i < 0 ? null : { i };
    })
  ).i;
/** La case numéro `i` est-elle cochée ? */
export const estCochee = (page, formulaire, i) => page.evaluate((sel, k) => document.querySelectorAll(sel)[k].querySelector('input').checked, `${formulaire} ${CASES}`, i);
/** Coche la case numéro `i` ; elle devait être décochée. */
export async function cocher(page, formulaire, i) {
  const libelle = async () => (await page.$$(`${formulaire} ${CASES}`))[i] ?? null;
  const trouve = await jusqua(page, `Case ${i + 1} de « ${formulaire} »`, libelle);
  if (await trouve.$eval('input', (x) => x.checked)) throw new Error('Case déjà cochée : l’accord doit être un geste de la personne');
  const nom = await trouve.evaluate((l) => l.innerText.trim());
  // La case elle-même : au milieu du libellé, il peut y avoir un lien (conditions générales)
  await toucher(page, async () => {
    const l = await libelle();
    return l && ((await l.$('[data-slot="checkbox-control"]')) ?? l);
  }, nom, { delai: DELAI });
  await attendreEtat(page, `case « ${nom} » cochée`, (sel, k) => document.querySelectorAll(sel)[k]?.querySelector('input').checked, `${formulaire} ${CASES}`, i);
}

/** Connexion par mot de passe, avec le code reçu si l'appareil n'est pas reconnu ; `arrivee` : page ouverte ensuite. */
export async function seConnecter(page, { email, password }, arrivee) {
  await saisir(page, 'input[name="email"]', email);
  await saisir(page, 'input[autocomplete="current-password"]', password);
  const repere = logMark();
  await cliquer(page, 'form:has(input[name="email"]) button[type="submit"]', { envoie: 'POST /api/auth/login' });
  await attendreEtat(page, `${arrivee} ou demande de code`, (a) => location.pathname === a || !!document.querySelector('input[autocomplete="one-time-code"]'), arrivee);
  if (new URL(page.url()).pathname !== arrivee) await saisirCode(page, await otpFor(email, { after: repere }));
  await attendreChemin(page, arrivee);
}
