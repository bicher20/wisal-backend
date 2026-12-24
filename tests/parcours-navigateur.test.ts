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

  it('saisie effacée par un formulaire recréé : prise sur le fait ; autre page : ignorée', async () => {
    const champ = (value: string, isConnected = true) => ({ evaluate: async (f: Fonction) => f({ isConnected, value, checkVisibility: () => true }) });
    const saisie = { champ: champ('Samir', false), chercher: async () => champ(''), chemin: '/supply/panier', valeur: 'Samir', nom: 'Prénom' };
    const page = (chemin: string) => ({ url: () => `http://localhost:3000${chemin}` });
    await expect(relireSaisies(page('/supply/panier'), [saisie])).rejects.toThrow(/Saisie perdue : « Prénom » contenait 5 caractères, le site en garde 0, champ recréé/);
    await expect(relireSaisies(page('/supply/commande/S-1'), [saisie])).resolves.toBeUndefined();
    await expect(relireSaisies(page('/supply/panier'), [{ ...saisie, champ: champ('Samir') }])).resolves.toBeUndefined();
  });
});

describe('effet d’un clic qui écrit', () => {
  let attendreEnvoi: Fonction;
  beforeAll(async () => {
    attendreEnvoi = (await charger('gestes.mjs')).attendreEnvoi!;
  });
  const ID = '40e3fdc1-f41f-4518-828e-acb04626a72d';
  const envoie = 'POST /api/admin/cms/pages/*/draft/publish';
  const essai = (requetes: string[], messages: string[][] = [], depuis = 0) =>
    attendreEnvoi({ nom: 'Publier', envoie, requetes, depuis, delai: 60, pas: 5, lireEcran: async () => ({ messages: messages.shift() ?? [], fenetres: [] }) });

  it('réussit dès que la requête attendue est partie', async () => {
    const requetes = [`PUT /api/admin/cms/pages/${ID}/draft`];
    setTimeout(() => requetes.push(`POST /api/admin/cms/pages/${ID}/draft/publish`), 20);
    await expect(essai(requetes)).resolves.toBeUndefined();
  });
  it('échoue sinon, avec les autres écritures et un message déjà effacé', async () => {
    await expect(essai([`PUT /api/admin/cms/pages/${ID}/draft`, 'GET /api/auth/me'], [['Corrigez les champs signalés.']])).rejects.toThrow(
      `Clic sur « Publier » sans effet : « ${envoie} » n'est pas partie en 0 s. Autres écritures : « PUT /api/admin/cms/pages/${ID}/draft ». Messages vus : « Corrigez les champs signalés. ». Fenêtre ouverte : aucun`,
    );
  });
  it('une requête d’avant le clic, ou d’une route voisine, ne compte pas', async () => {
    await expect(essai([`POST /api/admin/cms/pages/${ID}/draft/publish`], [], 1)).rejects.toThrow('sans effet');
    await expect(essai([`POST /api/admin/cms/pages/${ID}/draft/publish/autre`, `POST /api/admin/cms/pages/a/b/draft/publish`])).rejects.toThrow('sans effet');
  });
  it('chaque requête attendue existe dans le contrat de l’API', () => {
    const { paths } = JSON.parse(texte('api.contrat.json')) as { paths: Record<string, Record<string, unknown>> };
    const routes = new Set(Object.entries(paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p.replace(/\{[^}]+\}/g, '*')}`)));
    const attendues = readdirSync(DOSSIER).filter((f) => /^\d/.test(f)).flatMap((f) => [...texte(`${DOSSIER}/${f}`).matchAll(/'((?:GET|POST|PUT|PATCH|DELETE) \/api\/[^']+)'/g)].map((m) => m[1]!));
    expect(attendues.length).toBeGreaterThan(25);
    expect(attendues.filter((a) => !routes.has(a))).toEqual([]);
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
    return { api: d, site: d };
  };
  const ROUTES = ['/api/consents/partners', '/api/consents/professionals'];

  it('lus dans le contrat de l’API et le code du site', async () => {
    const { accordsNommes } = await charger('accords.mjs');
    expect(accordsNommes!(depots([], 'partnerConsent: true'))).toEqual({ partenaires: { api: false, site: false }, professionnels: { api: false, site: false } });
    expect(accordsNommes!(depots(ROUTES, 'partnerConsent: true', "'/api/consents/partners'"))).toEqual({ partenaires: { api: true, site: false }, professionnels: { api: true, site: false } });
    expect(accordsNommes!(depots(ROUTES, "get('/api/consents/partners')"))).toEqual({ partenaires: { api: true, site: true }, professionnels: { api: true, site: false } });
    expect(() => accordsNommes!({ ...depots(ROUTES, ''), site: dossierTemporaire() })).toThrow('Code du site introuvable');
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
  type Attendus = Record<string, { etapes: string[]; tolerables?: Record<string, string> }>;
  let ATTENDUS: Attendus, fichiersAttendus: Fonction, suivreEtapes: Fonction;
  beforeAll(async () => {
    const m = await charger('attendus.mjs');
    ATTENDUS = m.ATTENDUS as unknown as Attendus;
    fichiersAttendus = m.fichiersAttendus!;
    suivreEtapes = m.suivreEtapes!;
  });

  it('les onze parcours sont là, avec leurs étapes dans l’ordre', () => {
    expect(fichiersAttendus(DOSSIER)).toHaveLength(11);
    for (const [f, { etapes, tolerables = {} }] of Object.entries(ATTENDUS)) {
      const source = texte(`${DOSSIER}/${f}`);
      const constantes = Object.fromEntries([...source.matchAll(/const (\w+) = '([^']+)';/g)].map((m) => [m[1]!, m[2]!]));
      const ecrites = [...source.matchAll(/\betape\((?:'([^']+)'|(\w+))/g)].map((m) => m[1] ?? constantes[m[2]!]);
      expect(ecrites, f).toEqual(etapes);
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
  it('la CI joue tout, sans option', () => {
    const job = texte('.github/workflows/ci.yml').split('\n  parcours:')[1]!.split('\n  image:')[0]!;
    expect(job).toContain('run: node parcours/lancer.mjs\n');
    expect(job).not.toContain('continue-on-error');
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
