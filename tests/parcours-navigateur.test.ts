import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** Parties des parcours navigateur (e2e/parcours) vérifiables sans Chrome. Les parcours eux-mêmes ne tournent que dans la CI. */
type Fonction = (...a: any[]) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
const DOSSIER = 'e2e/parcours';
const charger = async (nom: string) => (await import(`../${DOSSIER}/${nom}`)) as Record<string, Fonction>;
const texte = (f: string) => readFileSync(f, 'utf8').replace(/\r/g, '');
const attente = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

const temporaires: string[] = [];
const dossierTemporaire = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'wisal-test-parcours-'));
  temporaires.push(d);
  return d;
};
afterAll(() => temporaires.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('clic sur un élément (N1)', () => {
  let toucher: Fonction, pretPourClic: Fonction, relireSaisies: Fonction;
  beforeAll(async () => {
    ({ toucher, pretPourClic, relireSaisies } = (await charger('gestes.mjs')) as { toucher: Fonction; pretPourClic: Fonction; relireSaisies: Fonction });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Petite page : un champ au milieu, et ce qui se trouve par-dessus au point cliqué. */
  function fausseEcran() {
    const etat = { dessus: null as unknown, defilements: 0, dernier: { x: 0, y: 0 } };
    vi.stubGlobal('document', { timeline: 'page', documentElement: { clientWidth: 1360, clientHeight: 900 }, elementFromPoint: () => etat.dessus });
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 1));
    const champ = (y = 556) => {
      const e = {
        isConnected: true, visible: true, disabled: false, y, vitesse: 0, labels: [],
        opacite: 1, animations: [] as unknown[], parentElement: null as unknown,
        checkVisibility: (o: { opacityProperty?: boolean } = {}) => e.visible && !(o.opacityProperty && e.opacite === 0),
        getAnimations: () => e.animations,
        getAttribute: () => null,
        closest: () => null,
        contains: () => false,
        getClientRects: () => [{ x: 132, y: (e.y += e.vitesse), width: 338, height: 48 }],
        scrollIntoView: () => { etat.defilements += 1; e.y = 426; },
      };
      /** Poignée de Puppeteer 26.3 : `asLocator().click()` y jette la référence au premier clic refusé, puis réessaie dessus. */
      let jetee = false;
      const poignee = {
        e,
        evaluate: async (f: Fonction, ...a: unknown[]) => f(e, ...a),
        asLocator: () => ({ setTimeout: (delai: number) => ({ click: async () => {
          const fin = Date.now() + delai;
          for (;;) {
            if (!jetee && !etat.dessus && e.isConnected) return void clics.push({ x: 0, y: 0 });
            jetee = true;
            if (Date.now() > fin) throw new Error(`Timed out after waiting ${delai}ms`);
            await attente(5);
          }
        } }) }),
      };
      return poignee;
    };
    const clics: { x: number; y: number }[] = [];
    const page = { url: () => 'http://localhost:3000/supply/panier', bringToFront: async () => undefined, mouse: { click: async (x: number, y: number) => void clics.push({ x, y }) } };
    return { etat, champ, clics, page };
  }
  const voile = { localName: 'div', id: '', className: 'drawer__backdrop drawer__backdrop--opaque', innerText: 'Panier (1)' };

  it('champ recouvert un instant par le panneau du panier qui se ferme : cliqué dès qu’il est libre', async () => {
    const { etat, champ, clics, page } = fausseEcran();
    const c = champ();
    etat.dessus = voile;
    setTimeout(() => { etat.dessus = null; }, 60);
    await toucher(page, async () => c, 'Prénom', { delai: 1000, pas: 10 });
    expect(clics).toHaveLength(1);
  });
  it('bulle qui s’ouvre, déjà à sa place mais transparente, puis animée : pas de clic avant la fin (parcours 9)', async () => {
    const { champ, clics, page } = fausseEcran();
    const c = champ();
    // Ant Design : deux images transparentes à la place définitive, puis agrandissement depuis zéro
    c.e.opacite = 0;
    const bulle = { parentElement: null, getAnimations: () => [{ playState: finie ? 'finished' : 'running', timeline: 'page', effect: { getComputedTiming: () => ({ endTime: 200 }) } }] };
    let finie = false, avant = -1;
    setTimeout(() => { c.e.opacite = 1; c.e.parentElement = bulle; }, 40);
    setTimeout(() => { avant = clics.length; finie = true; }, 120);
    await toucher(page, async () => c, 'Publier', { delai: 1000, pas: 5 });
    expect(avant).toBe(0);
    expect(clics).toHaveLength(1);
  });
  it('une animation sans fin (attente, pulsation) n’empêche pas le clic', async () => {
    const { champ, clics, page } = fausseEcran();
    const c = champ();
    c.e.animations = [{ playState: 'running', timeline: 'page', effect: { getComputedTiming: () => ({ endTime: Infinity }) } }];
    await toucher(page, async () => c, 'Publier', { delai: 200, pas: 5 });
    expect(clics).toHaveLength(1);
  });
  it('élément remplacé par le site entre la recherche et le clic : le nouveau est cliqué, une fois', async () => {
    const { champ, clics, page } = fausseEcran();
    const ancien = champ(100), neuf = champ(700);
    ancien.e.isConnected = false;
    const vus = [ancien, neuf];
    expect(await toucher(page, async () => vus.shift() ?? neuf, 'Prénom', { delai: 1000, pas: 10 })).toBe(neuf);
    expect(clics).toEqual([{ x: 301, y: 724 }]);
  });
  it.each([
    ['caché', (c: { e: Record<string, unknown> }) => (c.e.visible = false), /« Prénom » ne se laisse pas cliquer sur .*panier : caché/],
    ['désactivé', (c: { e: Record<string, unknown> }) => (c.e.disabled = true), /: désactivé/],
    ['retiré', (c: { e: Record<string, unknown> }) => (c.e.isConnected = false), /: retiré de la page/],
    ['en mouvement', (c: { e: Record<string, unknown> }) => (c.e.vitesse = 3), /: instable/],
  ])('échec : dit pourquoi (%s)', async (_, abimer, message) => {
    const { champ, clics, page } = fausseEcran();
    const c = champ();
    abimer(c);
    await expect(toucher(page, async () => c, 'Prénom', { delai: 60, pas: 10 })).rejects.toThrow(message);
    expect(clics).toEqual([]);
  });
  it('échec : nomme l’élément qui recouvre, et a d’abord ramené le champ au milieu de l’écran', async () => {
    const { etat, champ, page } = fausseEcran();
    etat.dessus = voile;
    await expect(toucher(page, async () => champ(), 'Prénom', { delai: 60, pas: 10 })).rejects.toThrow('recouvert par <div.drawer__backdrop> « Panier (1) »');
    expect(etat.defilements).toBeGreaterThan(0);
  });
  it('élément désactivé : forcé seulement si le parcours le demande (B1)', async () => {
    const { champ, clics, page } = fausseEcran();
    const c = champ();
    c.e.disabled = true;
    await toucher(page, async () => c, 'option', { delai: 60, pas: 5, memeBloque: true });
    expect(clics).toHaveLength(1);
  });
  it('option désactivée d’une liste : vue et cliquée par le parcours, jamais prise pour absente (B1)', async () => {
    // Le vrai navigateur.mjs, avec un Puppeteer imité : il n'est pas installé pour ces tests
    const programme = `
      import { registerHooks } from 'node:module';
      registerHooks({ resolve: (s, c, n) => (s === 'puppeteer-core' ? { url: 'data:text/javascript,export default globalThis.faux', shortCircuit: true } : n(s, c)) });
      const option = { isConnected: true, disabled: false, parentElement: null, labels: [], checkVisibility: () => true, getAttribute: (a) => (a === 'aria-disabled' ? 'true' : null), closest: () => null, contains: () => false, getAnimations: () => [], getClientRects: () => [{ x: 10, y: 10, width: 100, height: 20 }] };
      Object.assign(globalThis, { document: { timeline: 1, documentElement: { clientWidth: 800, clientHeight: 600 }, elementFromPoint: () => option, querySelectorAll: () => [] }, requestAnimationFrame: (f) => setTimeout(f, 1) });
      const poignee = { evaluate: async (f, ...a) => f(option, ...a) };
      let clics = 0;
      const page = { on: () => page, url: () => 'http://localhost:3200/crm/1', setDefaultTimeout() {}, setViewport: async () => {}, bringToFront: async () => {}, $$: async () => [poignee], evaluate: async (f, ...a) => f(...a), mouse: { click: async () => { clics += 1; } } };
      globalThis.faux = { launch: async () => ({ newPage: async () => ({ goto: async () => { throw new Error('bloqué'); }, close: async () => {} }), createBrowserContext: async () => ({ newPage: async () => page }), close: async () => {} }) };
      const { ouvrirNavigateur, visible, forcer } = await import('./${DOSSIER}/navigateur.mjs');
      const n = await ouvrirNavigateur({ captures: '.', noter() {}, services: [], interdite: 'data:,ok' });
      const p = await n.page();
      await visible(p, '.option');
      await forcer(p, '.option');
      console.log('clics', clics);
      process.exit(0);`;
    const d = dossierTemporaire();
    const sortie = await new Promise((ok) => execFile(process.execPath, ['--input-type=module', '-e', programme], { env: { ...process.env, E2E_SHOTS: d, E2E_STATE: d }, timeout: 15_000 }, (e, out, err) => ok(out.trim() || err)));
    expect(sortie).toBe('clics 1');
    const p = texte(`${DOSSIER}/2-demande.mjs`).split('async function exigerNonChoisissable')[1]!.split('\n}\n')[0]!;
    expect(p).toMatch(/visible\(page, option\)[\s\S]*forcer\(page, option\)/);
  });
  it('échec : page figée, sans attendre une image qui ne vient jamais', async () => {
    const { champ, page } = fausseEcran();
    vi.stubGlobal('requestAnimationFrame', () => undefined);
    await expect(toucher(page, async () => champ(), 'Prénom', { delai: 40, pas: 10, gel: 30 })).rejects.toThrow('page figée');
  });
  it('un clic envoyé n’est jamais rejoué, même si la réponse se perd', async () => {
    const { champ, page } = fausseEcran();
    const click = vi.fn(async () => { throw new Error('Target closed'); });
    await expect(toucher({ ...page, mouse: { click } }, async () => champ(), 'Payer', { delai: 200, pas: 10 })).rejects.toThrow('Target closed');
    expect(click).toHaveBeenCalledTimes(1);
  });
  it('la fonction envoyée à Chrome se suffit à elle-même', () => {
    expect(() => new Function(`return (${pretPourClic.toString()})`)()).not.toThrow();
    expect(pretPourClic.toString()).not.toMatch(/__vi_|__vite/);
  });

  it('personne reconnue dans un texte, quelle que soit l’écriture de son numéro (B5)', async () => {
    const { traces } = await charger('gestes.mjs');
    const qui = { prenom: 'Nadia', email: 'nadia@parcours.wisal.test', telephone: '0655443322' };
    for (const t of ['06 55 44 33 22', '+212 6 55 44 33 22', '+212655443322', '06.55.44.33.22', '06-55-44-33-22', '{"phone":"00212 655 443 322"}']) expect(traces!(`Appelez le ${t}.`, qui), t).toEqual(['0655443322']);
    expect(traces!('Bonjour NADIA, Nadia@Parcours.wisal.test', qui)).toEqual(['Nadia', 'nadia@parcours.wisal.test']);
    expect(traces!('Demande WSL-2026-ZZ9LH3, Partenaire Exemple, accord donné le 24/12/2026, 05 22 00 00 00, Nadiane', qui)).toEqual([]);
  });
  it('saisie effacée par un formulaire recréé : prise sur le fait ; autre page : ignorée', async () => {
    const champ = (value: string, isConnected = true) => ({ evaluate: async (f: Fonction) => f({ isConnected, value, checkVisibility: () => true }) });
    const saisie = { champ: champ('Samir', false), chercher: async () => champ(''), chemin: '/supply/panier', valeur: 'Samir', nom: 'Prénom' };
    const page = (chemin: string) => ({ url: () => `http://localhost:3000${chemin}` });
    await expect(relireSaisies(page('/supply/panier'), [saisie])).rejects.toThrow(/Saisie perdue : « Prénom » contenait 5 caractères, le site en garde 0, champ recréé/);
    await expect(relireSaisies(page('/supply/commande/S-1'), [saisie])).resolves.toBeUndefined();
    await expect(relireSaisies(page('/supply/panier'), [{ ...saisie, champ: champ('Samir') }])).resolves.toBeUndefined();
  });
});

describe('écritures d’une page (P2b, P3b)', () => {
  let attendreEnvoi: Fonction, suivreRequetes: Fonction, resteOccupe: Fonction;
  beforeAll(async () => {
    ({ attendreEnvoi, suivreRequetes, resteOccupe } = (await charger('gestes.mjs')) as { attendreEnvoi: Fonction; suivreRequetes: Fonction; resteOccupe: Fonction });
  });
  const ID = '40e3fdc1-f41f-4518-828e-acb04626a72d';
  const envoie = 'POST /api/admin/cms/pages/*/draft/publish', PUBLIER = `/api/admin/cms/pages/${ID}/draft/publish`;
  const page = () => {
    let n = 0;
    const suivi = suivreRequetes();
    /** Requête partie, et sa réponse si elle est donnée. */
    const requete = (methode: string, chemin: string, statut?: number, message?: string) => {
      const id = (n += 1);
      suivi.partie(id, methode, chemin);
      if (statut !== undefined) suivi.repondue(id, statut, message);
      return id;
    };
    const effet = (clic: unknown, messages: string[][] = []) => attendreEnvoi({ clic, suivi, delai: 60, reponse: 60, pas: 5, lireEcran: async () => ({ messages: messages.shift() ?? [], fenetres: [] }) });
    return { suivi, requete, effet };
  };

  it('réussit quand la requête attendue est partie et acceptée', async () => {
    const { suivi, requete, effet } = page();
    const clic = suivi.clic('Publier', envoie);
    requete('PUT', `/api/admin/cms/pages/${ID}/draft`, 200);
    setTimeout(() => requete('POST', PUBLIER, 200), 20);
    await expect(effet(clic)).resolves.toBeUndefined();
    expect(() => suivi.verifier({ fin: true })).not.toThrow();
  });
  it('sans effet : dit les autres écritures et un message déjà effacé', async () => {
    const { suivi, requete, effet } = page();
    const clic = suivi.clic('Publier', envoie);
    requete('PUT', `/api/admin/cms/pages/${ID}/draft`, 200);
    requete('GET', '/api/auth/me', 200);
    await expect(effet(clic, [['Corrigez les champs signalés.']])).rejects.toThrow(
      `Clic sur « Publier » sans effet : « ${envoie} » n'est pas partie en 0 s. Autres écritures : « PUT /api/admin/cms/pages/${ID}/draft ». Messages vus : « Corrigez les champs signalés. ». Fenêtre ouverte : aucun`,
    );
  });
  it('une requête d’avant le clic, ou d’une route voisine, ne compte pas', async () => {
    const { suivi, requete, effet } = page();
    requete('POST', PUBLIER, 200);
    const clic = suivi.clic('Publier', envoie);
    requete('POST', `${PUBLIER}/autre`, 200);
    await expect(effet(clic)).rejects.toThrow('sans effet');
  });
  it('partie mais sans réponse, ou page quittée avant : échec', async () => {
    const a = page(), b = page();
    const clicA = a.suivi.clic('Publier', envoie), clicB = b.suivi.clic('Publier', envoie);
    a.requete('POST', PUBLIER);
    await expect(a.effet(clicA)).rejects.toThrow('est partie, sans réponse');
    b.requete('POST', PUBLIER, -1);
    await expect(b.effet(clicB)).rejects.toThrow('page quittée avant la réponse');
  });

  it('refusée : échec, même longtemps après, et même si un autre clic a réussi depuis', async () => {
    const { suivi, requete, effet } = page();
    const clic = suivi.clic('Publier', envoie);
    requete('POST', PUBLIER, 500, 'INTERNAL Une erreur est survenue.');
    await expect(effet(clic)).rejects.toThrow(`L'API a refusé une écriture : 500 INTERNAL Une erreur est survenue. (POST ${PUBLIER})`);
    suivi.clic('Autre', 'POST /api/autre');
    requete('POST', '/api/autre', 201);
    expect(() => suivi.verifier()).toThrow('500 INTERNAL');
  });
  it('refusée sans clic déclaré, ou sans réponse du tout : échec', () => {
    const a = page(), b = page();
    a.requete('PATCH', '/api/x', 409, 'CONFLIT');
    expect(() => a.suivi.verifier()).toThrow('409 CONFLIT');
    b.requete('POST', '/api/x', 0, 'net::ERR_CONNECTION_REFUSED');
    expect(() => b.suivi.verifier()).toThrow('aucune réponse net::ERR_CONNECTION_REFUSED');
  });
  it('refus dont le corps n’arrive jamais ou ne se lit pas : lecture abandonnée, message gardé quand il arrive', async () => {
    const lireRefus = (await charger('gestes.mjs')).lireRefus as Fonction;
    await expect(lireRefus({ json: () => new Promise(() => undefined) }, 20)).resolves.toBeNull();
    await expect(lireRefus({ json: () => Promise.reject(new Error('corps parti')) }, 20)).resolves.toBeNull();
    await expect(lireRefus({ json: () => Promise.resolve({ code: 'CONFLIT' }) }, 20)).resolves.toEqual({ code: 'CONFLIT' });
  });
  it('refus annoncé par le parcours, au départ de la requête : pas un échec ; la suivante en est un', async () => {
    const { suivi, requete, effet } = page();
    suivi.attendu = true;
    const clic = suivi.clic('Publier', envoie);
    const id = requete('POST', PUBLIER);
    suivi.attendu = false;
    suivi.repondue(id, 400, 'REFUS');
    await expect(effet(clic)).resolves.toBeUndefined();
    requete('POST', '/api/x', 400, 'AUTRE');
    expect(() => suivi.verifier()).toThrow('400 AUTRE');
  });
  it('jeton périmé puis renvoi accepté : normal ; jamais renvoyé : échec', async () => {
    const { suivi, requete, effet } = page();
    const clic = suivi.clic('Publier', envoie);
    requete('POST', PUBLIER, 401);
    setTimeout(() => requete('POST', PUBLIER, 200), 20);
    await expect(effet(clic)).resolves.toBeUndefined();
    expect(() => suivi.verifier({ fin: true })).not.toThrow();
    requete('POST', '/api/x', 401);
    expect(() => suivi.verifier()).not.toThrow();
    expect(() => suivi.verifier({ fin: true })).toThrow('401');
    // Visiteur sans session : le renouvellement est refusé, c'est normal
    const b = page();
    b.requete('POST', '/api/auth/refresh', 401);
    expect(() => b.suivi.verifier({ fin: true })).not.toThrow();
  });

  it('double envoi : signalé, même s’il arrive après la première réponse', async () => {
    const { suivi, requete, effet } = page();
    const clic = suivi.clic('Valider la commande', 'POST /api/supply/checkout');
    requete('POST', '/api/supply/checkout', 201);
    await expect(effet(clic)).resolves.toBeUndefined();
    requete('POST', '/api/supply/checkout', 201);
    expect(() => suivi.verifier()).toThrow('Clic sur « Valider la commande » envoyé 2 fois : « POST /api/supply/checkout »');
  });
  it('deux objets écrits par le même clic : pas un double envoi ; la même adresse avec le même contenu en est un', () => {
    const { suivi } = page();
    suivi.clic('Tout retirer', 'DELETE /api/leads/mine/*/consents/*');
    suivi.partie('a', 'DELETE', '/api/leads/mine/x/consents/1');
    suivi.partie('b', 'DELETE', '/api/leads/mine/x/consents/2');
    suivi.clic('Tout ajouter', 'POST /api/supply/cart/items');
    suivi.partie('c', 'POST', '/api/supply/cart/items', '{"variantId":"1"}');
    suivi.partie('d', 'POST', '/api/supply/cart/items', '{"variantId":"2"}');
    expect(suivi.doubles()).toEqual([]);
    suivi.partie('e', 'POST', '/api/supply/cart/items', '{"variantId":"2"}');
    expect(suivi.doubles()).toEqual(['Clic sur « Tout ajouter » envoyé 2 fois : « POST /api/supply/cart/items »']);
  });
  it('seules les requêtes vers l’API du passage sont suivies', () => {
    const source = /const versApi = \(url\) => (.+);/.exec(texte(`${DOSSIER}/navigateur.mjs`))![1]!;
    const versApi = new Function('API', 'url', `return ${source}`) as Fonction;
    const suivie = (url: string) => versApi('http://localhost:4000', url);
    expect(suivie('http://localhost:4000/api/projects')).toBe(true);
    for (const url of ['https://stats.exemple.test/api/send', 'http://localhost:3000/api/revalidate', 'http://localhost:40001/api/x', 'http://localhost:4000/media/api/x']) expect(suivie(url), url).toBe(false);
  });
  it('deux clics, deux envois : normal', () => {
    const { suivi, requete } = page();
    for (const _ of [1, 2]) {
      suivi.clic('Valider la commande', 'POST /api/supply/checkout');
      requete('POST', '/api/supply/checkout', 201);
    }
    expect(suivi.doubles()).toEqual([]);
  });

  it('bouton resté occupé après la réponse : vu ; libéré ou parti : non', async () => {
    const bouton = (occupe: () => boolean, isConnected = true) => {
      const e = { closest: () => e, isConnected, checkVisibility: () => true, matches: occupe };
      return { evaluate: async (f: Fonction) => f(e) };
    };
    const debut = Date.now();
    expect(await resteOccupe(bouton(() => true), { delai: 40, pas: 5 })).toBe(true);
    expect(await resteOccupe(bouton(() => Date.now() - debut < 60), { delai: 1000, pas: 5 })).toBe(false);
    expect(await resteOccupe(bouton(() => true, false), { delai: 40, pas: 5 })).toBe(false);
  });

  it('chaque requête attendue existe dans le contrat de l’API', () => {
    const { paths } = JSON.parse(texte('api.contrat.json')) as { paths: Record<string, Record<string, unknown>> };
    const routes = new Set(Object.entries(paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p.replace(/\{[^}]+\}/g, '*')}`)));
    // Parties écrites d'avance : elles attendent les accords nommés et les invitations de l'API
    const enAttente = routes.has('POST /api/invitations/accept') ? [] : ['POST /api/projects/mine/*/professionals/*/consent', 'POST /api/invitations/accept', 'DELETE /api/leads/mine/*/consents/*'];
    const attendues = readdirSync(DOSSIER).filter((f) => /^\d/.test(f)).flatMap((f) => [...texte(`${DOSSIER}/${f}`).matchAll(/'((?:GET|POST|PUT|PATCH|DELETE) \/api\/[^']+)'/g)].map((m) => m[1]!));
    expect(attendues.length).toBeGreaterThan(25);
    expect([...new Set(attendues.filter((a) => !routes.has(a)))].sort()).toEqual(enAttente.sort());
  });
});

describe('page du site mise à jour (N3)', () => {
  let attendrePage: Fonction;
  beforeAll(async () => {
    attendrePage = (await charger('gestes.mjs')).attendrePage!;
  });
  /** Site dont la page n'a pas été vidée par le worker : son contenu ne change qu'au renouvellement normal, `vie` ms après sa création. */
  async function site(vie: number) {
    const cree = Date.now();
    const serveur = http.createServer((_q, r) => r.end(Date.now() - cree >= vie ? 'nouveau titre' : 'ancien titre'));
    await new Promise<void>((ok) => serveur.listen(0, '127.0.0.1', ok));
    return { cree, url: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}/`, fermer: () => { serveur.closeAllConnections(); serveur.close(); } };
  }

  it('échoue si seul le renouvellement normal du cache fait apparaître le changement', async () => {
    const s = await site(1500);
    try {
      await expect(attendrePage(s.url, 'nouveau titre', { depuis: s.cree, renouvellement: 1500 })).rejects.toThrow(/le renouvellement normal du cache suffirait/);
    } finally {
      s.fermer();
    }
  });
  it('réussit si la page change avant', async () => {
    const s = await site(100);
    try {
      await attendrePage(s.url, 'nouveau titre', { depuis: s.cree, renouvellement: 5000 });
    } finally {
      s.fermer();
    }
  });
  it('trop tard pour conclure : échec, même si le contenu est là', async () => {
    const s = await site(0);
    try {
      await expect(attendrePage(s.url, 'nouveau titre', { depuis: Date.now() - 60_000 })).rejects.toThrow(/ne prouverait rien/);
    } finally {
      s.fermer();
    }
  });
  it('le parcours Actualités donne le moment d’avant la première publication', () => {
    const p = texte(`${DOSSIER}/9-equipe-actualites.mjs`);
    expect(p.indexOf('const publie = Date.now();')).toBeGreaterThan(0);
    expect(p.indexOf('const publie = Date.now();')).toBeLessThan(p.indexOf('  await publier();'));
    expect(p).toContain('corrige, { depuis: publie })');
  });
});

describe('accords nommés (N2)', () => {
  const depots = (routes: string[], code: string, essai = '') => {
    const d = dossierTemporaire();
    mkdirSync(path.join(d, 'src/lib'), { recursive: true });
    writeFileSync(path.join(d, 'api.contrat.json'), JSON.stringify({ paths: Object.fromEntries(routes.map((r) => [r, {}])) }));
    writeFileSync(path.join(d, 'src/lib/accords.ts'), code);
    writeFileSync(path.join(d, 'src/lib/accords.test.ts'), essai);
    return { api: d, site: d, admin: d };
  };
  /** Lecture des fichiers seulement, quelles que soient les fonctions déjà exigées (`exige`). */
  const detecter = async (): Promise<Fonction> => {
    const { accordsNommes, FONCTIONS } = await charger('accords.mjs');
    const libres = Object.fromEntries(Object.entries(FONCTIONS as unknown as Record<string, object>).map(([nom, f]) => [nom, { ...f, exige: false }]));
    return (dossiers) => accordsNommes!(dossiers, libres);
  };
  const ROUTES = ['/api/consents/partners', '/api/consents/professionals'];

  it('lus dans le contrat de l’API et le code du site', async () => {
    const accordsNommes = await detecter();
    expect(accordsNommes(depots([], 'partnerConsent: true'))).toMatchObject({ partenaires: { api: false, site: false }, professionnels: { api: false, site: false }, transmission: { api: false, site: false }, invitations: { api: false, site: false } });
    expect(accordsNommes(depots(ROUTES, 'partnerConsent: true', "'/api/consents/partners'"))).toMatchObject({ partenaires: { api: true, site: false }, professionnels: { api: true, site: false }, transmission: { api: false, site: false }, invitations: { api: false, site: false } });
    expect(accordsNommes(depots(ROUTES, "get('/api/consents/partners')"))).toMatchObject({ partenaires: { api: true, site: true }, professionnels: { api: true, site: false }, transmission: { api: false, site: false }, invitations: { api: false, site: false } });
    expect(() => accordsNommes({ ...depots(ROUTES, ''), site: dossierTemporaire() })).toThrow('Code du site introuvable');
  });

  it('une route citée dans un commentaire n’est pas une fonction du site', async () => {
    const accordsNommes = await detecter();
    const site = (code: string) => (accordsNommes(depots(['/api/invitations/accept'], code)) as { invitations: { site: boolean } }).invitations.site;
    expect(site("// voir /api/invitations/accept\n/** POST /api/invitations/accept */\nconst x = 1; // '/api/invitations/accept'")).toBe(false);
    expect(site("{/* clientFetch('/api/invitations/accept') */}")).toBe(false);
    expect(site("const a = 'image/*'; clientFetch('/api/invitations/accept'); /* fin */")).toBe(true);
    expect(site("clientFetch('http://localhost:4000/api/invitations/accept')")).toBe(true);
  });
  it('choix du partenaire : lu dans le code de l’admin, pas dans celui du site', async () => {
    const accordsNommes = await detecter();
    const avec = depots(['/api/admin/partners'], "api('/api/admin/partners')"), sans = depots([], '');
    const lu = (site: string, admin: string) => (accordsNommes({ api: avec.api, site, admin }) as { transmission: object }).transmission;
    expect(lu(sans.site, avec.admin)).toEqual({ api: true, site: true });
    expect(lu(avec.site, sans.admin)).toEqual({ api: true, site: false });
    const { applicable } = await charger('attendus.mjs');
    const deux = (partenaires: boolean, transmission: boolean) => applicable!(['partenaires', 'transmission'], { partenaires: { api: true, site: partenaires }, transmission: { api: true, site: transmission } });
    expect([deux(true, true), deux(true, false), deux(false, true)]).toEqual([true, false, false]);
  });
  it('fonction exigée : obligatoire même si le code du site ne la montre plus, chacune séparément (A1, B2)', async () => {
    const { accordsNommes, FONCTIONS } = await charger('accords.mjs');
    const { applicable } = await charger('attendus.mjs');
    const vides = depots([], '');
    const f = FONCTIONS as unknown as Record<string, { exige: boolean }>;
    expect(Object.keys(f).sort()).toEqual(['choix', 'choixEquipe', 'etats', 'invitations', 'partenaires', 'professionnels', 'projets', 'transmission']);
    const lus = accordsNommes!(vides, { ...f, invitations: { ...f.invitations, exige: true }, transmission: { ...f.transmission, exige: false } });
    expect(applicable!('invitations', lus)).toBe(true);
    expect(applicable!('transmission', lus)).toBe(false);
  });
  it('condition devenue vraie : avertissement pendant la transition, échec seulement quand tout est là et l’échéance passée (A1, B2)', async () => {
    const { conditionsDevenues } = (await charger('attendus.mjs')) as Record<string, Fonction>;
    const attendus = { 'a.mjs': { etapes: ['a', { nom: 'b', si: ['partenaires', 'transmission'] }], tolerables: { a: 'partenaires' } }, 'c.mjs': { si: 'invitations', etapes: ['c'] } };
    const lire = (site: boolean, admin: boolean, jour: string, exige: object = {}) =>
      conditionsDevenues!({ partenaires: { api: true, site }, invitations: { api: true, site }, transmission: { api: true, site: admin }, ...exige }, { attendus, jour, echeance: '2027-01-04' });
    expect(lire(false, false, '2027-02-01')).toEqual({ vraies: [], attendues: ['partenaires', 'transmission', 'invitations'], bloquant: false });
    // Entre les deux fusions, dans un ordre ou dans l'autre : jamais d'échec
    expect(lire(false, true, '2027-02-01')).toEqual({ vraies: ['transmission'], attendues: ['partenaires', 'invitations'], bloquant: false });
    expect(lire(true, false, '2027-02-01')).toMatchObject({ vraies: ['partenaires', 'invitations'], bloquant: false });
    // Les deux sont là : le temps de poser le retrait, puis l'échec
    expect(lire(true, true, '2027-01-03')).toMatchObject({ bloquant: false });
    expect(lire(true, true, '2027-01-04')).toMatchObject({ vraies: ['partenaires', 'transmission', 'invitations'], bloquant: true });
    // Retrait du site posé seul : il reste l'admin
    const site = { api: true, site: true, exige: true };
    expect(lire(true, false, '2027-02-01', { partenaires: site, invitations: site })).toEqual({ vraies: [], attendues: ['transmission'], bloquant: false });
    expect(lire(true, true, '2027-02-01', { partenaires: site, invitations: site, transmission: site })).toEqual({ vraies: [], attendues: [], bloquant: false });
  });
  it('le programme joué par la CI avertit sans échouer, et dit quoi faire', async () => {
    const { FONCTIONS } = await charger('accords.mjs');
    const jouer = (routes: string[], code: string) => {
      const d = depots(routes, code);
      return new Promise((ok) => execFile(process.execPath, [`${DOSSIER}/conditions.mjs`, d.api, d.site, d.admin], (e, sortie) => ok([e?.code ?? 0, sortie.trim()])));
    };
    expect(await jouer([], '')).toEqual([0, 'Aucune condition des parcours devenue vraie']);
    if (!(FONCTIONS as unknown as { transmission: { exige: boolean } }).transmission.exige)
      expect(await jouer(['/api/admin/partners'], "api('/api/admin/partners')")).toEqual([0, expect.stringMatching(/^::warning::.* : transmission\. Mettre « exige: true »/)]);
    const contrat = texte('.github/workflows/ci.yml').split('\n  contrat:')[1]!.split('\n  navigateur:')[0]!;
    expect(contrat).toContain('run: node e2e/parcours/conditions.mjs . consommateurs/site consommateurs/admin\n');
  });
  it('partie stricte : obligatoire dès que l’API et le site ont l’accord nommé, en attente sinon', async () => {
    const { suivreEtapes } = await charger('attendus.mjs');
    const jouer = (partenaires: object, faites: string[]) => {
      const dits: string[] = [];
      const s = suivreEtapes!({ etapes: ['a', { nom: 'b', si: 'partenaires' }] }, { accords: { partenaires }, dire: (l: string) => dits.push(l), avertir: () => undefined });
      faites.forEach((e) => s.etape(e));
      return [s.terminer(), dits[0]];
    };
    expect(jouer({ api: true, site: false }, ['a'])).toEqual([1, expect.stringContaining('en attente de l\'API et du site : b')]);
    expect(() => jouer({ api: true, site: false }, ['a', 'b'])).toThrow('Étape inattendue');
    expect(jouer({ api: true, site: true }, ['a', 'b'])).toEqual([2, '  ✔ a']);
    expect(() => jouer({ api: true, site: true }, ['a'])).toThrow('« b » jamais atteinte');
  });
  it('une étape ne se valide pas si une écriture a été refusée', async () => {
    const { suivreEtapes } = await charger('attendus.mjs');
    const s = suivreEtapes!({ etapes: ['a'] }, { dire: () => undefined, avertir: () => undefined, verifier: () => { throw new Error('refusée'); } });
    expect(() => s.etape('a')).toThrow('refusée');
    expect(texte(`${DOSSIER}/lancer.mjs`)).toMatch(/await navigateur\.verifier\(\);\s+const faites = terminer\(\);/);
  });

  it('étape tolérée seulement si l’API exige l’accord nommé et que le site ne le propose pas', async () => {
    const { suivreEtapes } = await charger('attendus.mjs');
    const essai = (partenaires: object, etape = 'transmise') => {
      const avis: string[] = [];
      const s = suivreEtapes!({ etapes: ['transmise'], tolerables: { transmise: 'partenaires' } }, { accords: { partenaires }, dire: () => undefined, avertir: (l: string) => avis.push(l) });
      s.tolerer(etape, 'refusée');
      s.terminer();
      return avis;
    };
    expect(essai({ api: true, site: false })).toEqual([expect.stringContaining('le site ne propose pas encore les partenaires nommés')]);
    expect(() => essai({ api: true, site: true })).toThrow('échec non toléré');
    expect(() => essai({ api: false, site: false })).toThrow('échec non toléré');
    expect(() => essai({ api: true, site: false }, 'autre')).toThrow('échec non toléré');
  });

  it('aucun parcours ne déduit l’absence d’accord d’une réponse 404', () => {
    expect(texte(`${DOSSIER}/donnees.mjs`)).not.toMatch(/→ 404/);
    for (const f of ['2-demande.mjs', '11-amenagement-travaux.mjs']) expect(texte(`${DOSSIER}/${f}`)).not.toContain('avertir(');
  });
});

describe('parcours attendus (N4)', () => {
  type Attendus = Record<string, { si?: string; etapes: (string | { nom: string; si: string | string[] })[]; tolerables?: Record<string, string> }>;
  let ATTENDUS: Attendus, fichiersAttendus: Fonction, suivreEtapes: Fonction;
  beforeAll(async () => {
    const m = await charger('attendus.mjs');
    ATTENDUS = m.ATTENDUS as unknown as Attendus;
    fichiersAttendus = m.fichiersAttendus!;
    suivreEtapes = m.suivreEtapes!;
  });

  it('les treize parcours sont là, avec leurs étapes dans l’ordre', () => {
    expect(fichiersAttendus(DOSSIER)).toHaveLength(13);
    // Un parcours ou une étape sous condition l'est pour une fonction que accords.mjs sait lire
    const conditions = Object.values(ATTENDUS).flatMap((a) => [a.si, ...a.etapes.map((e) => (typeof e === 'string' ? undefined : e.si))]).flat().filter(Boolean);
    expect([...new Set(conditions)].sort()).toEqual(['choix', 'choixEquipe', 'etats', 'invitations', 'partenaires', 'professionnels', 'projets', 'transmission']);
    for (const [f, { etapes, tolerables = {} }] of Object.entries(ATTENDUS)) {
      const source = texte(`${DOSSIER}/${f}`);
      const constantes = Object.fromEntries([...source.matchAll(/const (\w+) = '([^']+)';/g)].map((m) => [m[1]!, m[2]!]));
      const ecrites = [...source.matchAll(/\betape\((?:'([^']+)'|(\w+))/g)].map((m) => m[1] ?? constantes[m[2]!]);
      expect(ecrites, f).toEqual(etapes.map((e) => (typeof e === 'string' ? e : e.nom)));
      const tolerees = [...source.matchAll(/\btolerer\((?:'([^']+)'|(\w+))/g)].map((m) => m[1] ?? constantes[m[2]!]);
      expect(tolerees, f).toEqual(Object.keys(tolerables));
    }
  });
  it('un parcours absent, mal nommé ou non déclaré est refusé', () => {
    const d = dossierTemporaire();
    for (const f of ['1-a.mjs', '2b.mjs', 'outil.mjs']) writeFileSync(path.join(d, f), '');
    expect(() => fichiersAttendus(d, { '1-a.mjs': {}, '2-b.mjs': {} })).toThrow('Absents : 2-b.mjs. Non déclarés : 2b.mjs');
    expect(fichiersAttendus(d, { '1-a.mjs': {}, '2b.mjs': {} })).toEqual(['1-a.mjs', '2b.mjs']);
  });
  it('un parcours vide, arrêté trop tôt ou dans le désordre est un échec', () => {
    const suivi = (etapes = ['a', 'b']) => suivreEtapes({ etapes }, { dire: () => undefined, avertir: () => undefined });
    expect(() => suivi([]).terminer()).toThrow('Parcours arrêté trop tôt');
    const s = suivi();
    s.etape('a');
    expect(() => s.terminer()).toThrow('1 étape(s) sur 2, « b » jamais atteinte');
    expect(() => s.etape('a')).toThrow('Étape inattendue');
    s.etape('b', 'détail');
    expect(s.terminer()).toBe(2);
  });
  describe('workflow partagé avec le site et l’admin (A3)', () => {
    const partage = () => texte('.github/workflows/parcours.yml');
    const ci = () => texte('.github/workflows/ci.yml');

    it('joue tout, sans option, et un échec n’est jamais toléré', () => {
      expect(partage()).toContain('run: node parcours/lancer.mjs\n');
      expect(partage()).not.toContain('continue-on-error');
    });
    it('lecture seule, aucun secret, toujours une machine GitHub, jamais avec les droits du dépôt', () => {
      expect([...partage().matchAll(/^( *)permissions:\n((?:\1 {2}\S.*\n)+)/gm)].map((m) => m[2]!.trim())).toEqual(['contents: read', 'contents: read']);
      expect(partage()).not.toMatch(/\$\{\{[^}]*secrets|^\s*secrets:|github\.token|GITHUB_TOKEN|: write/m);
      expect([...partage().matchAll(/runs-on: (.*)/g)].map((m) => m[1])).toEqual(['ubuntu-latest']);
      expect(partage().match(/persist-credentials: false/g)).toHaveLength(3);
      expect(partage()).toMatch(/if: github\.event_name == 'pull_request_target' \|\| github\.event_name == 'workflow_run'\n\s+run: \|\n.*\n\s+exit 1\n/);
    });
    it('chaque dépôt vient de la version demandée, main par défaut', () => {
      for (const [depot, entree] of [['backend', 'api'], ['front', 'site'], ['admin', 'admin']]) expect(partage()).toContain(`repository: bicher20/wisal-${depot}\n          ref: \${{ inputs.${entree} }}\n`);
      for (const nom of ['workflow_call', 'workflow_dispatch']) {
        const entrees = partage().split(`  ${nom}:\n`)[1]!.split(/\n(?= {2}\w|\w|\n)/)[0]!;
        expect(entrees.match(/type: string\n {8}default: main/g), nom).toHaveLength(3);
      }
    });
    it('même OpenFGA que la CI', () => {
      const version = (t: string) => ['OPENFGA_VERSION', 'OPENFGA_SHA256'].map((v) => new RegExp(`${v}: (\\S+)`).exec(t)![1]);
      expect(version(partage())).toEqual(version(ci()));
    });
    it('la CI de l’API l’appelle avec son commit ; « parcours », exigé pour fusionner, dit le résultat même en cas d’arrêt', () => {
      const appel = ci().split('\n  navigateur:')[1]!.split('\n  parcours:')[0]!, garde = ci().split('\n  parcours:')[1]!.split('\n  image:')[0]!;
      expect(appel).toContain('uses: ./.github/workflows/parcours.yml\n');
      expect(appel).toContain('api: ${{ github.sha }}\n');
      expect(appel).not.toMatch(/secrets:|\n {4}if:/);
      expect(garde).toMatch(/needs: navigateur\n {4}if: always\(\)\n/);
      expect(garde).toContain('test "$RESULTAT" = success');
    });
    it('job à copier dans le site et l’admin : lecture seule, sans secret, API de main', () => {
      const lisezmoi = texte('e2e/README.md');
      for (const entree of ['site', 'admin']) {
        const job = new RegExp(`\`\`\`yaml\\n( {2}parcours:[\\s\\S]*? {6}${entree}: \\$\\{\\{ github\\.sha \\}\\}\\n)\`\`\``).exec(lisezmoi)?.[1];
        expect(job, entree).toContain('uses: bicher20/wisal-backend/.github/workflows/parcours.yml@main\n');
        expect(job).toMatch(/permissions:\n {6}contents: read\n/);
        expect(job).not.toMatch(/secrets:|\bapi:|runs-on/);
      }
    });
  });
});

describe('adresses locales seulement (N6)', () => {
  const LOCAL = { API: 'http://localhost:4000', REDIS_URL: 'redis://127.0.0.1:6379/1', DATABASE_URL: 'postgresql://postgres@127.0.0.1:5432/wisal_parcours' };

  it('refuse toute autre adresse, quel que soit le nom de la variable', async () => {
    const { verifierAdresses } = await charger('pile.mjs');
    expect(() => verifierAdresses!(LOCAL)).not.toThrow();
    for (const nom of ['SITE', 'FRONT_URL', 'BASE', 'WISAL_BASE', 'API', 'API_URL', 'WISAL_API', 'ADMIN_URL', 'REDIS_URL', 'OPENFGA_API_URL'])
      for (const valeur of ['https://api.exemple.test', 'http://localhost.exemple.test:4000', 'http://192.168.1.10:4000', 'http://localhost@exemple.test', 'pas une adresse'])
        expect(() => verifierAdresses!({ ...LOCAL, [nom]: valeur }), `${nom}=${valeur}`).toThrow(`${nom} refusée`);
    for (const base of ['postgresql://postgres@127.0.0.1:5432/wisal', `${LOCAL.DATABASE_URL}?host=db.exemple.test`]) expect(() => verifierAdresses!({ ...LOCAL, DATABASE_URL: base }), base).toThrow('Base refusée');
  });

  it('le lanceur s’arrête avant d’écrire dans Redis ou ailleurs', async () => {
    let connexions = 0;
    const redis = net.createServer((s) => {
      connexions += 1;
      s.on('error', () => undefined);
      s.end();
    });
    await new Promise<void>((ok) => redis.listen(0, '127.0.0.1', ok));
    const sortie = path.join(dossierTemporaire(), 'sortie');
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, ...LOCAL, API: 'https://api.exemple.test', REDIS_URL: `redis://127.0.0.1:${(redis.address() as AddressInfo).port}/1`, OPENFGA_API_URL: 'http://127.0.0.1:1', E2E_SORTIE: sortie };
    const fin = await new Promise<{ code: unknown; texte: string }>((ok) =>
      execFile(process.execPath, [`${DOSSIER}/lancer.mjs`, '--donnees'], { env, timeout: 15_000 }, (e, out, err) => ok({ code: e?.code ?? (e ? 'arrêté' : 0), texte: out + err })),
    );
    redis.close();
    expect(connexions).toBe(0);
    expect(fin).toEqual({ code: 1, texte: expect.stringContaining('API refusée : api.exemple.test') });
    expect(readdirSync(path.dirname(sortie))).toEqual([]);
  });

  const ecouter = async (serveur: http.Server) => {
    await new Promise<void>((ok) => serveur.listen(0, '127.0.0.1', ok));
    return `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  };
  it('port déjà pris : refusé avant de rien lancer (P1b)', async () => {
    const { verifierPorts } = await charger('pile.mjs');
    const autre = http.createServer((_q, r) => r.end('ok'));
    const api = await ecouter(autre);
    await expect(verifierPorts!({ API: api })).rejects.toThrow(/^API : le port \d+ est déjà pris/);
    await new Promise((ok) => autre.close(ok));
    await expect(verifierPorts!({ API: api })).resolves.toBeUndefined();
    expect(texte(`${DOSSIER}/pile.mjs`)).toMatch(/async demarrer\(\) \{\s+await verifierPorts\(/);
  });
  it('API d’un autre programme : reconnue, même si elle répond à tout (P1b)', async () => {
    const { verifierIdentite } = await charger('pile.mjs');
    const jeton = 'j'.repeat(64);
    const essai = async (limite: (donne: string | undefined) => boolean) => {
      const s = http.createServer((q, r) => {
        if (limite(q.headers['x-wisal-internal'] as string | undefined)) r.setHeader('RateLimit', '"600"; r=599');
        r.end('{}');
      });
      const api = await ecouter(s);
      return verifierIdentite!(api, jeton).finally(() => s.close());
    };
    await expect(essai((donne) => donne !== jeton)).resolves.toBeUndefined();
    await expect(essai(() => true)).rejects.toThrow('n\'est pas l\'API lancée'); // autre Wisal : ne connaît pas le jeton
    await expect(essai(() => false)).rejects.toThrow('n\'est pas l\'API lancée'); // programme quelconque
    await expect(essai((donne) => !donne)).rejects.toThrow('n\'est pas l\'API lancée'); // accepte n'importe quel jeton
  });
  it('renvoi vers une autre adresse refusé : ni mot de passe ni compte n’y partent (P1b)', async () => {
    const recus: string[] = [];
    const ailleurs = http.createServer((q, r) => {
      recus.push(q.url!);
      r.end('{"csrfToken":"x"}');
    });
    const cible = await ecouter(ailleurs);
    const faux = http.createServer((q, r) => r.writeHead(307, { Location: cible + q.url }).end());
    const api = await ecouter(faux);
    const d = dossierTemporaire();
    Object.assign(process.env, { E2E_STATE: d, E2E_SHOTS: d });
    const env = '../e2e/e2e-env.mjs';
    const { apiClient } = (await import(env)) as { apiClient: Fonction };
    await expect(apiClient(api)('/api/auth/login', { body: { email: 'a@b.test', password: 'secret' } })).rejects.toThrow();
    ailleurs.close();
    faux.close();
    expect(recus).toEqual([]);
  });

  it('Chrome : seuls les services nommés échappent au relais fermé, port compris', async () => {
    const { argumentsReseau } = await charger('pile.mjs');
    expect(argumentsReseau!(['http://localhost:3000', 'http://localhost:4000/', 'http://localhost:3200'])).toEqual([
      '--proxy-server=http://127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>;localhost:3000;localhost:4000;localhost:3200',
    ]);
  });
});

describe('journaux masqués (N7)', () => {
  it.each([
    ['cookie', 'Cookie: wisal_rt=abcDEF123-xyz; wisal_at=opaque42', ['abcDEF123', 'opaque42']],
    ['Set-Cookie', '"set-cookie": "wisal_mfa=valeurOpaque9; Path=/; HttpOnly"', ['valeurOpaque9']],
    ['cookie hors en-tête', 'jar wisal_rt=abcDEF123-xyz fin', ['abcDEF123']],
    ['Bearer', 'Authorization: Bearer abc.DEF-123_x/y+z==', ['abc.DEF', 'y+z']],
    ['clé TOTP en paramètre', 'secret=JBSWY3DPEHPK3PXP', ['JBSWY3DP']],
    ['clé TOTP en JSON', '{"secret":"JBSWY3DPEHPK3PXP","x":1}', ['JBSWY3DP']],
    ['clé TOTP à l’écran', 'Clé : JBSW Y3DP EHPK 3PXP', ['JBSW', '3PXP']],
    ['adresse otpauth', 'otpauth://totp/Wisal:a?secret=JBSWY3DPEHPK3PXP&issuer=Wisal', ['JBSWY3DP', 'issuer']],
    ['mot de passe généré', 'saisi Parcours-0123456789abcdef017 ici', ['0123456789abcdef']],
    ['mot de passe en JSON', '{"password":"Autre-Secret9"}', ['Autre-Secret9']],
    ['lien d’invitation', 'http://localhost:3000/invitation#abcDEF123_-xyz', ['abcDEF123']],
    ['lien d’accord', 'http://localhost:3000/accords#eyJpZCI6MX0.c2ln', ['eyJpZCI6MX0', 'c2ln']],
    ['signature', '/api/files/x?exp=9&sig=a1b2c3d4', ['a1b2c3d4']],
    ['code espacé', 'Votre code : 123 456', ['123 456']],
    ['code, espace insécable', 'Votre code : 123\u00a0456', ['456']],
    ['code collé', 'code 123456.', ['123456']],
  ])('%s', async (_, brut, interdits) => {
    const { masquer } = await charger('pile.mjs');
    const masque = masquer!(brut) as string;
    for (const i of interdits) expect(masque).not.toContain(i);
    expect(masque).toMatch(/\[(masqué|jeton|code)\]/);
    expect(masquer!(masque)).toBe(masque);
  });

  it('retire partout un secret créé par un parcours', async () => {
    const { garderSecret, masquer } = await charger('pile.mjs');
    expect(garderSecret!('motdepasse-inhabituel')).toBe('motdepasse-inhabituel');
    expect(masquer!('<b>motdepasse-inhabituel</b>')).toBe('<b>[masqué]</b>');
    const donnees = texte(`${DOSSIER}/donnees.mjs`);
    expect(donnees).toMatch(/motDePasse = \(\) => garderSecret\(/);
    expect(donnees).toContain('garderSecret(secret);');
  });
  it('laisse lisibles une date, une adresse, une référence et un montant', async () => {
    const { masquer } = await charger('pile.mjs');
    const l = '2026-12-24T03:07:31.610Z http://localhost:3000/supply/panier WSL-2026-ABC123 80,00 MAD 401 POST /api/auth/refresh';
    expect(masquer!(l)).toBe(l);
  });
});
