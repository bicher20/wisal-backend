// Gestes sans dépendance à Chrome ni à Puppeteer : essayés dans tests/parcours-navigateur.test.ts, joués par navigateur.mjs.

const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Page en train de changer : l'essai suivant la retrouve. */
export const passager = (e) => /context was destroyed|detached|Cannot find context|Target closed|JSHandle is disposed/i.test(e.message);

/**
 * Exécutée dans la page : où cliquer sur `e`, ou pourquoi c'est impossible maintenant. Mêmes règles que Puppeteer 26 (immobile entre
 * deux images, au-dessus au point cliqué), mais avec la raison. `memeBloque` : accepte un élément désactivé, pour essayer de le forcer. Se suffit à elle-même : son texte est envoyé à Chrome.
 */
export async function pretPourClic(e, memeBloque = false) {
  const image = () => new Promise((ok) => requestAnimationFrame(ok));
  const cadre = () => {
    const r = [...e.getClientRects()].find((x) => x.width >= 1 && x.height >= 1);
    return r && { x: r.x, y: r.y, l: r.width, h: r.height };
  };
  const { clientWidth: L, clientHeight: H } = document.documentElement;
  const centrer = () => e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  /** Élément posé par-dessus au point cliqué ; un libellé et son champ comptent pour un seul. */
  const dessus = ({ x, y }) => {
    const haut = document.elementFromPoint(x, y);
    if (!haut || haut === e || e.contains(haut) || e.control === haut || e.closest('label')?.control === haut || [...(e.labels ?? [])].some((l) => l.contains(haut))) return null;
    const classe = typeof haut.className === 'string' ? haut.className.trim().split(/\s+/)[0] : '';
    const texte = (haut.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return `<${haut.localName}${haut.id ? `#${haut.id}` : ''}${classe ? `.${classe}` : ''}>${texte ? ` « ${texte} »` : ''}`;
  };
  /** Bulle ou fenêtre qui s'ouvre ou se ferme : animation finie en cours sur l'élément ou ce qui le contient. */
  const anime = () => {
    for (let n = e; n; n = n.parentElement)
      for (const a of n.getAnimations()) if (a.playState === 'running' && a.timeline === document.timeline && Number.isFinite(a.effect?.getComputedTiming().endTime)) return true;
    return false;
  };
  const etat = async () => {
    if (!e.isConnected) return { raison: 'retiré de la page' };
    if (!e.checkVisibility({ visibilityProperty: true })) return { raison: 'caché' };
    if (!memeBloque && (e.disabled || e.getAttribute('aria-disabled') === 'true')) return { raison: 'désactivé' };
    if (e.closest('[inert]')) return { raison: 'inerte : une fenêtre est ouverte par-dessus' };
    await image();
    const a = cadre();
    await image();
    const b = cadre();
    if (!a || !b) return { raison: 'sans surface à l’écran' };
    // Ant Design pose d'abord sa bulle à sa place, transparente et immobile pendant deux images, puis l'agrandit depuis zéro : un clic
    // parti à ce moment tombe sur la page derrière, et ferme la bulle sans rien confirmer (parcours 9, run 51536960570)
    if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return { raison: 'transparent : pas encore affiché' };
    if (a.x !== b.x || a.y !== b.y || a.l !== b.l || a.h !== b.h) return { raison: 'instable : il bouge encore' };
    if (anime()) return { raison: 'instable : son ouverture ou sa fermeture est en cours' };
    const [x1, y1, x2, y2] = [Math.max(b.x, 0), Math.max(b.y, 0), Math.min(b.x + b.l, L), Math.min(b.y + b.h, H)];
    if (x2 - x1 < 1 || y2 - y1 < 1) return { raison: 'hors de l’écran' };
    const point = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
    const par = dessus(point);
    return par ? { raison: `recouvert par ${par}`, recouvert: true } : { point };
  };
  const r = e.isConnected && cadre();
  if (r && (r.x < 0 || r.y < 0 || r.x + r.l > L || r.y + r.h > H)) centrer();
  const vu = await etat();
  if (!vu.recouvert) return vu;
  // Sous un en-tête collant, par exemple : au milieu de l'écran, il en sort
  centrer();
  return etat();
}

/**
 * Un seul vrai clic, dès que l'élément est prêt. `chercher` retrouve l'élément à chaque essai : jamais d'attente sur un élément que le
 * site a remplacé. Une fois le clic envoyé, aucun nouvel essai : un bouton ne peut pas être pressé deux fois.
 *
 * Pas le « locator » de Puppeteer 26 : créé depuis un élément, il jette sa seule référence au premier clic refusé (« Node is covered
 * by… »), puis réessaie sur cette référence morte jusqu'à la fin du délai, sans dire pourquoi (N1, panneau du panier en train de sortir).
 */
export async function toucher(page, chercher, nom, { delai = 30_000, pas = 100, gel = 5_000, memeBloque = false } = {}) {
  const fin = Date.now() + delai;
  let element, raison;
  for (;;) {
    let point;
    try {
      // En arrière-plan, Chrome fige les animations : rien n'y est jamais immobile
      await page.bringToFront();
      // Introuvable maintenant : dire ce qu'est devenu le dernier vu
      const trouve = await chercher();
      element = trouve ?? element;
      if (!element) raison = 'introuvable, caché ou désactivé';
      else {
        const lecture = element.evaluate(pretPourClic, memeBloque);
        lecture.catch(() => undefined);
        let minuterie;
        const fige = new Promise((ok) => (minuterie = setTimeout(ok, gel, { raison: 'page figée : Chrome n’affiche plus d’image' })));
        const vu = await Promise.race([lecture, fige]).finally(() => clearTimeout(minuterie));
        raison = vu.raison;
        if (trouve) point = vu.point;
        else raison ??= 'introuvable à la nouvelle recherche';
      }
    } catch (e) {
      if (!passager(e)) throw e;
      raison = `page en train de changer (${e.message})`;
    }
    if (point) {
      await page.mouse.click(point.x, point.y);
      return element;
    }
    if (Date.now() > fin) throw new Error(`« ${nom} » ne se laisse pas cliquer sur ${page.url()} : ${raison}, encore après ${Math.round(delai / 1000)} s`);
    await pause(pas);
  }
}

/**
 * Ce qu'un texte montre d'une personne : prénom, e-mail, numéro de téléphone quelle que soit son écriture (« 06 55 44 33 22 », « +212 6-55… »).
 * Rend la liste de ce qui est trouvé.
 */
export function traces(texte, { prenom, email, telephone }) {
  const chiffres = (t) => t.replace(/\D/g, '');
  const bas = texte.toLowerCase();
  return [
    ...(prenom && new RegExp(`(?<!\\p{L})${prenom}(?!\\p{L})`, 'iu').test(texte) ? [prenom] : []),
    ...(email && bas.includes(email.toLowerCase()) ? [email] : []),
    // Neuf derniers chiffres : les mêmes avec 0, +212 ou 00212 devant
    ...(telephone && chiffres(texte).includes(chiffres(telephone).slice(-9)) ? [telephone] : []),
  ];
}

const enMotif = (envoie) => new RegExp(`^${envoie.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/ ]+')}$`);
/** Jeton de session ou CSRF périmé : le site renouvelle et renvoie la même requête, ce n'est ni un refus ni un double envoi. */
const PERIME = [401, 403];

/**
 * Requêtes d'une page vers l'API et leurs réponses. Une écriture refusée le reste jusqu'à la fin : ni un autre clic, ni un texte de réussite ne
 * l'effacent. `attendu` : refus provoqué par le parcours, noté au départ de la requête.
 */
export function suivreRequetes({ maintenant = Date.now } = {}) {
  const liste = [], clics = [];
  const suivi = {
    liste,
    attendu: false,
    /** `corps` : ce que la requête envoie ; `undefined` s'il est illisible (fichier). */
    partie: (id, methode, chemin, corps) => liste.push({ id, corps, cle: `${methode} ${chemin}`, ecrit: !['GET', 'HEAD'].includes(methode), attendu: suivi.attendu, statut: null, message: '', le: 0 }),
    /** `statut` 0 : aucune réponse ; -1 : page quittée avant la réponse. Seule la première nouvelle compte. */
    repondue(id, statut, message = '') {
      const r = liste.find((x) => x.id === id && x.statut === null);
      if (r) Object.assign(r, { statut, message, le: maintenant() });
    },
    /** Écritures refusées que le parcours n'a pas annoncées. `fin` : plus rien n'est à attendre, un jeton périmé sans renvoi est un refus. */
    refusees: ({ fin = false } = {}) =>
      liste
        .filter((r, i) => {
          if (!r.ecrit || r.attendu || r.statut === null || (r.statut !== 0 && r.statut < 400)) return false;
          // Renouvellement de session d'un visiteur sans compte : 401 normal
          if (r.cle === 'POST /api/auth/refresh') return false;
          if (!PERIME.includes(r.statut)) return true;
          return !liste.slice(i + 1).some((x) => x.cle === r.cle) && (fin || maintenant() - r.le > 3_000);
        })
        .map((r) => (r.statut ? `${r.statut} ${r.message} (${r.cle})` : `aucune réponse ${r.message} (${r.cle})`)),
    /** Un clic qui doit envoyer `envoie` commence : le précédent de même requête s'arrête là. */
    clic(nom, envoie) {
      const motif = enMotif(envoie);
      for (const c of clics) if (c.envoie === envoie) c.fin ??= liste.length;
      const c = { nom, envoie, depuis: liste.length };
      clics.push(c);
      return { ...c, parties: () => liste.slice(c.depuis).filter((r) => motif.test(r.cle)) };
    },
    /** Clics partis plus d'une fois vers l'API : même adresse exacte et même contenu. Deux objets écrits par un clic ne sont pas un double envoi. */
    doubles: () =>
      clics.flatMap(({ nom, envoie, depuis, fin }) => {
        const envois = liste.slice(depuis, fin).filter((r) => enMotif(envoie).test(r.cle) && !PERIME.includes(r.statut));
        const pareils = envois.map((r) => envois.filter((x) => x.cle === r.cle && x.corps === r.corps)).find((l) => l.length > 1);
        return pareils ? [`Clic sur « ${nom} » envoyé ${pareils.length} fois : « ${pareils[0].cle} »`] : [];
      }),
    enAttente: () => liste.filter((r) => r.ecrit && r.statut === null).map((r) => r.cle),
    /** Arrête le parcours sur une écriture refusée ou envoyée deux fois. */
    verifier(options) {
      const [refus] = suivi.refusees(options), [double] = suivi.doubles();
      if (refus) throw new Error(`L'API a refusé une écriture : ${refus}`);
      if (double) throw new Error(double);
    },
  };
  return suivi;
}

/**
 * Vérifie l'effet d'un clic (`clic` : voir `suivreRequetes`) : sa requête est partie, une seule fois, et l'API l'a acceptée. Sinon, dit ce qui est
 * parti à la place et tous les messages vus pendant l'attente : ceux de l'admin s'effacent en trois secondes. Jamais de second clic.
 * `lireEcran` : messages et fenêtres affichés.
 */
export async function attendreEnvoi({ clic, suivi, lireEcran, delai = 10_000, reponse = 30_000, pas = 100 }) {
  const { nom, envoie } = clic;
  let fin = Date.now() + delai, partie = false;
  const messages = new Set();
  for (;;) {
    const parties = clic.parties();
    suivi.verifier();
    if (parties.some((r) => r.statut === -1)) throw new Error(`Clic sur « ${nom} » : page quittée avant la réponse à « ${envoie} »`);
    // Refus annoncé par le parcours compris : l'API a répondu
    if (parties.some((r) => r.statut !== null && (!PERIME.includes(r.statut) || r.attendu))) return;
    if (parties.length && !partie) {
      partie = true;
      fin = Date.now() + reponse;
    }
    const ecran = await lireEcran().catch((e) => {
      if (passager(e)) return { messages: [], fenetres: [] };
      throw e;
    });
    ecran.messages.forEach((m) => messages.add(m));
    if (Date.now() > fin) {
      suivi.verifier({ fin: true });
      if (partie) throw new Error(`Clic sur « ${nom} » : « ${envoie} » est partie, sans réponse de l'API en ${Math.round(reponse / 1000)} s`);
      const quoi = (l) => l.map((x) => `« ${x} »`).join(', ') || 'aucun';
      const ecrites = suivi.liste.slice(clic.depuis).filter((r) => r.ecrit).map((r) => r.cle);
      throw new Error(`Clic sur « ${nom} » sans effet : « ${envoie} » n'est pas partie en ${Math.round(delai / 1000)} s. Autres écritures : ${quoi(ecrites)}. Messages vus : ${quoi([...messages])}. Fenêtre ouverte : ${quoi(ecran.fenetres)}`);
    }
    await pause(pas);
  }
}

/** Corps d'un refus, pour son message. Page quittée : il peut ne jamais arriver, le refus compte quand même. */
export const lireRefus = (reponse, delai = 2_000) => Promise.race([reponse.json().catch(() => null), pause(delai).then(() => null)]);

/** Bouton encore occupé (attente d'Ant Design ou de HeroUI) `delai` ms après la réponse de l'API : la personne ne peut plus rien faire. */
export async function resteOccupe(element, { delai = 3_000, pas = 100 } = {}) {
  const fin = Date.now() + delai;
  for (;;) {
    const occupe = await element
      .evaluate((e) => {
        const b = e.closest('button') ?? e;
        return b.isConnected && b.checkVisibility() && b.matches('.ant-btn-loading, [data-pending="true"], [aria-busy="true"]');
      })
      .catch(() => false);
    if (!occupe) return false;
    if (Date.now() > fin) return true;
    await pause(pas);
  }
}

/**
 * Relit les saisies faites : une valeur changée sans geste de la personne est un défaut du site. Champ remplacé par un neuf sur la même
 * page (formulaire recréé) : c'est le neuf qui est relu.
 */
export async function relireSaisies(page, saisies) {
  const lire = (champ) => champ.evaluate((e) => (e.isConnected && e.checkVisibility() ? e.value : null)).catch(() => null);
  for (const { champ, chercher, chemin, valeur, nom } of saisies) {
    let lue = await lire(champ), recree = '';
    if (lue === null && new URL(page.url()).pathname === chemin) {
      const neuf = await chercher().catch(() => null);
      if (neuf) [lue, recree] = [await lire(neuf), ', champ recréé'];
    }
    if (lue !== null && lue !== valeur) throw new Error(`Saisie perdue : « ${nom} » contenait ${valeur.length} caractères, le site en garde ${lue.length}${recree} (${page.url()})`);
  }
}

/** Pages publiques du site : cache renouvelé tout seul après une minute (`cacheLife('minutes')`). */
export const RENOUVELLEMENT = 60_000;
/**
 * Attend que le HTML d'une page du site contienne un motif : le worker vide son cache juste après une écriture, donc 15 secondes au plus.
 * `depuis` : moment d'avant lequel le contenu actuel ne pouvait pas être en cache. Passé une minute, le renouvellement normal suffirait à
 * montrer le changement : l'attente s'arrête avant, et le parcours échoue plutôt que de conclure.
 */
export async function attendrePage(url, motif, { depuis, delai = 15_000, renouvellement = RENOUVELLEMENT } = {}) {
  const limite = depuis === undefined ? Infinity : depuis + renouvellement * 0.9;
  const fin = Math.min(Date.now() + delai, limite);
  const debut = Date.now();
  let raison = 'contenu absent';
  while (Date.now() < fin) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, fin - Date.now())) });
      const texte = await r.text();
      if (r.redirected && new URL(r.url).origin !== new URL(url).origin) throw new Error(`renvoi vers ${new URL(r.url).origin}`);
      if (r.ok && (motif instanceof RegExp ? motif.test(texte) : texte.includes(motif)) && Date.now() <= fin) return;
      raison = r.ok ? 'contenu absent' : `réponse ${r.status}`;
    } catch (e) {
      raison = e.message;
    }
    await pause(Math.min(250, Math.max(0, fin - Date.now())));
  }
  throw new Error(`${motif} sur ${url} : toujours pas après ${Math.round((Date.now() - debut) / 1000)} s (${raison})${fin === limite ? ' ; plus tard, le renouvellement normal du cache suffirait et ne prouverait rien' : ''}. Mise à jour immédiate du site en panne ?`);
}
