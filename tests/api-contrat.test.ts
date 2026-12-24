/** Contrat d'API (api.contrat.json) : à jour avec le code, complet, et comparaison qui voit les ruptures. */
import { readFileSync } from 'node:fs';

import express, { type RequestHandler } from 'express';
import { beforeAll, describe, expect, it } from 'vitest';

import { contratTexte, controlerRuptures, FICHIER_CONTRAT } from '../scripts/api-contrat.js';
import { releverRoutes } from '../scripts/contrat/generateur.js';
import { ruptures } from '../scripts/contrat/ruptures.js';

type Op = { security: unknown[]; 'x-wisal-acces': string; 'x-wisal-droits'?: string[]; requestBody?: { content: Record<string, { schema: Record<string, never> }> } };
let genere = '';
let paths: Record<string, Record<string, Op>> = {};
beforeAll(async () => {
  genere = await contratTexte();
  paths = (JSON.parse(genere) as { paths: typeof paths }).paths;
});

describe('relevé des routes (V7, V8)', () => {
  const garde: RequestHandler = (_req, _res, next) => next();
  const fin: RequestHandler = (_req, res) => void res.end();

  it('refuse une route masquée par une autre, déclarée avant elle', () => {
    const r = express.Router();
    r.get('/jobs/:slug', fin);
    r.get('/jobs/for-me', fin);
    r.get('/jobs/:slug/photos', fin);
    expect(releverRoutes(r).masquees).toEqual(['GET /jobs/for-me : masquée par GET /jobs/:slug']);
    const bon = express.Router();
    bon.get('/jobs/for-me', fin);
    bon.get('/jobs/:slug', fin);
    bon.post('/jobs/:slug', fin);
    expect(releverRoutes(bon).masquees).toEqual([]);
  });

  it('voit une garde posée sur un préfixe plus large que la route', () => {
    const r = express.Router();
    const sous = express.Router();
    sous.get('/y', fin);
    r.use('/admin', garde);
    r.use('/admin/x', sous);
    r.use('/administration', sous);
    const lues = releverRoutes(r).routes.map((x) => [x.chemin, x.communs.includes(garde as never)]);
    expect(lues).toEqual([
      ['/admin/x/y', true],
      ['/administration/y', false],
    ]);
  });

  it('décrit l’en-tête du panier d’un visiteur (V8)', () => {
    for (const [chemin, methode] of [['/api/supply/cart', 'get'], ['/api/supply/cart/items', 'post'], ['/api/supply/checkout', 'post'], ['/api/supply/checkout/totals', 'post']] as const) {
      const o = paths[chemin]![methode] as unknown as { parameters?: { name: string; in: string }[] };
      expect(o.parameters?.find((p) => p.in === 'header')?.name, chemin).toBe('X-Cart-Token');
    }
  });
});

describe('job « contrat » de la CI', () => {
  const ci = () => readFileSync('.github/workflows/ci.yml', 'utf8').replace(/\r/g, '');

  it('image publiée seulement si « qualite » et « contrat » réussissent (V5)', () => {
    expect(ci()).toMatch(/\n {2}image:\n {4}needs: \[qualite, contrat\]\n/);
  });
  it('PR : base de sa fusion d’essai ; ailleurs : commit choisi par contrat-reference.mjs (V12, C3, C4)', () => {
    const job = ci().slice(ci().indexOf('\n  contrat:'), ci().indexOf('\n  parcours:'));
    expect(job).toMatch(/if \[ "\$GITHUB_EVENT_NAME" = pull_request \]; then reference=HEAD\^1/);
    expect(job).toContain('node scripts/contrat-reference.mjs');
    expect(job).toMatch(/permissions:\n {6}contents: read\n {6}actions: read\n/);
    expect(job).not.toContain('FETCH_HEAD:');
  });
  it('fins de ligne fixes : un poste Windows ne juge pas le contrat périmé (V10)', () => {
    expect(readFileSync('.gitattributes', 'utf8')).toMatch(/^api\.contrat\.json text eol=lf\r?$/m);
  });
});

describe('version de main à comparer (C3)', () => {
  type Reference = (o: { depot: string; sha: string; surMain: boolean; lire: (chemin: string) => Promise<unknown> }) => Promise<string | null>;
  // Historique fictif de main : a (image publiée), b (contrat refusé), c (envoi suivant), d (branche à part)
  const image: Record<string, string> = { a: 'success', b: 'skipped', c: 'failure', d: 'success' };
  const ordre = ['a', 'b', 'c'];
  const lire = async (chemin: string): Promise<unknown> => {
    if (chemin.includes('/workflows/ci.yml/runs')) return { workflow_runs: ['d', 'c', 'b', 'a'].map((s) => ({ id: s, head_sha: s })) };
    const jobs = /runs\/(\w)\/jobs/.exec(chemin);
    if (jobs) return { jobs: [{ name: 'qualite', conclusion: 'success' }, { name: 'image', conclusion: image[jobs[1]!] }] };
    const [, avant, apres] = /compare\/(\w+)\.\.\.(\w+)/.exec(chemin)!;
    if (avant === 'main') return { merge_base_commit: { sha: 'b' } };
    const [i, j] = [ordre.indexOf(avant!), ordre.indexOf(apres!)];
    return { status: i < 0 ? 'diverged' : i < j ? 'ahead' : i === j ? 'identical' : 'behind' };
  };
  let reference: Reference;
  beforeAll(async () => {
    const fichier = '../scripts/contrat-reference.mjs';
    reference = ((await import(fichier)) as { trouverReference: Reference }).trouverReference;
  });

  it('après un envoi refusé, l’envoi suivant se compare à la dernière image publiée', async () => {
    expect(await reference({ depot: 'x/y', sha: 'c', surMain: true, lire })).toBe('a');
  });
  it('une relance de l’envoi refusé se compare à la même version, jamais à elle-même ni à une autre branche', async () => {
    expect(await reference({ depot: 'x/y', sha: 'b', surMain: true, lire })).toBe('a');
    expect(await reference({ depot: 'x/y', sha: 'a', surMain: true, lire })).toBeNull();
  });
  it('plus de 100 exécutions sans image : lit les pages suivantes, puis échoue au lieu de se rabattre sur le commit précédent (N5)', async () => {
    const pages = (vides: number) => async (chemin: string): Promise<unknown> => {
      if (!chemin.includes('/workflows/ci.yml/runs')) return lire(chemin);
      const page = Number(/[?&]page=(\d+)/.exec(chemin)?.[1] ?? 1);
      return { workflow_runs: page <= vides ? Array.from({ length: 100 }, (_, i) => ({ id: 'b', head_sha: `b${page}-${i}` })) : [{ id: 'a', head_sha: 'a' }] };
    };
    expect(await reference({ depot: 'x/y', sha: 'c', surMain: true, lire: pages(2) })).toBe('a');
    await expect(reference({ depot: 'x/y', sha: 'c', surMain: true, lire: pages(1000) })).rejects.toThrow('Aucune image publiée dans les 500 dernières exécutions');
  });
  it('lancement manuel sur une branche : point de départ de la branche', async () => {
    expect(await reference({ depot: 'x/y', sha: 'z', surMain: false, lire })).toBe('b');
  });
});

describe('dérogations (api.ruptures.json)', () => {
  it('refuse une rupture non déclarée ; une dérogation sans objet est un avis, pas un échec (C2)', () => {
    expect(controlerRuptures(['A'], { A: 'raison' }, {})).toEqual({ refusees: [], sansObjet: [] });
    expect(controlerRuptures(['A'], { B: 'raison' }, {})).toEqual({ refusees: ['A'], sansObjet: ['B'] });
    // Rupture déjà dans la version comparée : une PR sans rapport reste verte
    expect(controlerRuptures([], { A: 'raison' }, { A: 'raison' })).toEqual({ refusees: [], sansObjet: ['A'] });
  });
  it('une dérogation déjà utilisée ne sert plus : la même rupture, plus tard, se redéclare (V11, C2)', () => {
    expect(controlerRuptures(['A'], { A: '01/01' }, { A: '01/01' }).refusees).toEqual(['A']);
    expect(controlerRuptures(['A'], { A: '02/02, de nouveau' }, { A: '01/01' }).refusees).toEqual([]);
  });
});

describe('api.contrat.json', () => {
  it('est à jour (sinon : npx tsx scripts/api-contrat.ts --write)', () => {
    // Pas de toBe : l'écart de deux textes de 700 Ko serait illisible
    expect(readFileSync(FICHIER_CONTRAT, 'utf8') === genere).toBe(true);
  });

  it('lit la garde de chaque route dans l’application', () => {
    expect(paths['/api/auth/login']!.post!['x-wisal-acces']).toBe('public');
    expect(paths['/api/immo/listings/{id}/contact']!.post!['x-wisal-acces']).toBe('public, compte reconnu');
    expect(paths['/api/notifications']!.get!['x-wisal-acces']).toBe('compte');
    // Droit posé sur un sous-routeur, puis droit plus fin posé dessous
    expect(paths['/api/admin/crm/leads']!.get!['x-wisal-droits']).toEqual(['can_access_admin']);
    const admin = Object.entries(paths).filter(([p]) => p.startsWith('/api/admin/')).flatMap(([, ops]) => Object.values(ops));
    expect(admin.length).toBeGreaterThan(300);
    expect(admin.filter((o) => o['x-wisal-acces'] !== 'equipe')).toEqual([]);
  });

  it('décrit les deux corps d’une route ouverte aux visiteurs, et les fichiers', () => {
    const corps = paths['/api/leads']!.post!.requestBody!.content['application/json']!.schema as unknown as { anyOf: { title: string }[] };
    expect(corps.anyOf.map((v) => v.title)).toEqual(['compte', 'visiteur']);
    expect(Object.keys(paths['/api/career/jobs/{id}/apply']!.post!.requestBody!.content)).toEqual(['multipart/form-data', 'application/json']);
  });
});

describe('ruptures entre deux contrats', () => {
  const objet = (properties: object, required: string[] = []) => ({ type: 'object', properties, required });
  const contrat = (corps: object, reponse: object = objet({ id: { type: 'string' } }, ['id']), acces = 'public', chemin = '/api/x/{id}') => ({
    paths: { [chemin]: { post: { 'x-wisal-acces': acces, requestBody: { content: { 'application/json': { schema: corps } } }, responses: { 201: { content: { 'application/json': { schema: reponse } } } } } } },
  });
  const base = objet({ nom: { type: 'string' }, genre: { enum: ['a', 'b'] }, prix: { type: 'number' } }, ['nom']);
  const avant = contrat(base);

  it('ne signale ni un ajout facultatif ni un paramètre de chemin renommé', () => {
    const plus = objet({ ...base.properties, genre: { enum: ['a', 'b', 'c'] }, note: { type: 'string' } }, ['nom']);
    expect(ruptures(avant, contrat(plus, objet({ id: { type: 'string' }, ref: { type: 'string' } }, ['id', 'ref']), 'public', '/api/x/{slug}'))).toEqual([]);
  });

  it.each([
    ['route retirée', { paths: {} }, 'POST /api/x/{id} : route retirée'],
    ['champ retiré', contrat(objet({ nom: { type: 'string' }, genre: { enum: ['a', 'b'] } }, ['nom'])), 'POST /api/x/{id} : corps.prix : champ retiré'],
    ['champ devenu obligatoire', contrat({ ...base, required: ['nom', 'prix'] }), 'POST /api/x/{id} : corps.prix : devenu obligatoire'],
    ['nouveau champ obligatoire', contrat(objet({ ...base.properties, note: { type: 'string' } }, ['nom', 'note'])), 'POST /api/x/{id} : corps.note : devenu obligatoire'],
    ['valeur retirée', contrat(objet({ ...base.properties, genre: { enum: ['a'] } }, ['nom'])), 'POST /api/x/{id} : corps.genre : valeur "b" retirée'],
    ['type changé', contrat(objet({ ...base.properties, prix: { type: 'string' } }, ['nom'])), 'POST /api/x/{id} : corps.prix : type number refusé'],
    ['compte exigé', contrat(base, undefined, 'compte'), 'POST /api/x/{id} : accès restreint (compte)'],
    ['champ de réponse retiré', contrat(base, objet({})), 'POST /api/x/{id} : réponse 201.id : champ retiré'],
    ['champ de réponse parfois vide', contrat(base, objet({ id: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, ['id'])), 'POST /api/x/{id} : réponse 201.id : peut maintenant valoir null'],
  ])('%s', (_cas, apres, attendu) => {
    expect(ruptures(avant, apres)).toEqual([attendu]);
  });

  // Contre-expertise A21 (controles/B6.md) : V2, V3 et V4
  const op = (plus: object) => ({ paths: { '/api/x': { post: { 'x-wisal-acces': 'compte', ...plus } } } });
  const corps = (schema: object) => op({ requestBody: { content: { 'application/json': { schema } } } });
  const chaine = { type: 'string' };

  it('chaque champ du contrat réel, retiré un à un, est vu, à toute profondeur (V2)', () => {
    type Noeud = { [k: string]: unknown };
    const manques: string[] = [];
    let retires = 0;
    let projets = 0;
    for (const [chemin, ops] of Object.entries(paths)) {
      for (const [methode, o] of Object.entries(ops)) {
        const seul = (x: unknown) => ({ paths: { [chemin]: { [methode]: x } } }) as never;
        const copie = structuredClone(o) as unknown as { requestBody?: { content: Record<string, { schema: Noeud }> }; responses: Record<string, { content?: Record<string, { schema: Noeud }> }> };
        const visiter = (n: Noeud, ou: string) => {
          for (const cle of ['anyOf', 'oneOf', 'prefixItems']) for (const [i, v] of ((n[cle] as Noeud[] | undefined) ?? []).entries()) visiter(v, `${ou}|${i}`);
          for (const cle of ['items', 'additionalProperties']) if (n[cle] && typeof n[cle] === 'object') visiter(n[cle] as Noeud, `${ou}[]`);
          const props = (n.properties ?? {}) as Record<string, Noeud>;
          for (const nom of Object.keys(props)) {
            const garde = props[nom]!;
            delete props[nom];
            retires += 1;
            if (chemin === '/api/projects' && methode === 'post' && ou.startsWith('corps')) projets += 1;
            if (!ruptures(seul(o), seul(copie)).length) manques.push(`${methode} ${chemin} ${ou}.${nom}`);
            props[nom] = garde;
            visiter(garde, `${ou}.${nom}`);
          }
        };
        for (const c of Object.values(copie.requestBody?.content ?? {})) visiter(c.schema, 'corps');
        for (const [statut, r] of Object.entries(copie.responses)) for (const c of Object.values(r.content ?? {})) visiter(c.schema, `réponse ${statut}`);
      }
    }
    expect(manques).toEqual([]);
    expect(projets).toBeGreaterThanOrEqual(88);
    expect(retires).toBeGreaterThan(1600);
  }, 120_000);

  it('corps « compte » d’un projet remplacé en entier : signalé (V2)', () => {
    type Projet = { paths: Record<string, Record<string, { requestBody: { content: Record<string, { schema: { anyOf: { title: string }[] } }> } }>> };
    const avantProjet = { paths: { '/api/projects': paths['/api/projects'] } } as unknown as Projet;
    const apres = structuredClone(avantProjet);
    const choix = apres.paths['/api/projects']!.post!.requestBody.content['application/json']!.schema.anyOf;
    choix[choix.findIndex((v) => v.title === 'compte')] = { title: 'compte', oneOf: [objet({ tout: chaine }, ['tout'])] } as never;
    expect(ruptures(avantProjet, apres)).not.toEqual([]);
  });

  it('valeur discriminante, cases d’un tuple, valeurs d’un dictionnaire, paramètres : comparés (V2)', () => {
    const choix = (...v: object[]) => ({ anyOf: [{ oneOf: v }, { type: 'null' }] });
    const a = objet({ kind: { type: 'string', const: 'a' }, x: chaine }, ['kind']);
    const b = objet({ kind: { type: 'string', const: 'b' }, y: chaine }, ['kind']);
    expect(ruptures(corps(objet({ c: choix(a, b) })), corps(objet({ c: choix(b, a) })))).toEqual([]);
    expect(ruptures(corps(objet({ c: choix(a, b) })), corps(objet({ c: choix(a) })))).not.toEqual([]);
    const tuple = (t: string) => ({ type: 'array', prefixItems: [{ type: 'number' }, { type: t }] });
    expect(ruptures(corps(tuple('number')), corps(tuple('string')))).toEqual(['POST /api/x : corps[1] : type number refusé']);
    const dico = (v: object) => ({ type: 'object', additionalProperties: v });
    expect(ruptures(corps(dico(objet({ x: chaine }))), corps(dico(objet({}))))).toEqual(['POST /api/x : corps{}.x : champ retiré']);
    const param = (schema: object) => op({ parameters: [{ name: 'f', in: 'query', schema }] });
    expect(ruptures(param(choix(chaine, { type: 'number' })), param(choix(chaine)))).toEqual(['POST /api/x : requête.f : type number refusé']);
  });

  it('forme que le comparateur ne sait pas lire : signalée si elle change, jamais jugée compatible (V2)', () => {
    const inconnue = (t: string) => corps(objet({ x: { allOf: [{ type: t }] } }));
    expect(ruptures(inconnue('string'), inconnue('string'))).toEqual([]);
    expect(ruptures(inconnue('string'), inconnue('number'))).toEqual(['POST /api/x : corps.x : forme non comparée (allOf), à relire']);
    expect(ruptures(corps(objet({ x: chaine })), inconnue('string'))).toEqual(['POST /api/x : corps.x : forme non comparée (allOf), à relire']);
  });

  it.each([
    ['garde retirée', {}, { 'x-wisal-acces': 'public' }, 'garde affaiblie (compte → public)'],
    ['garde d’équipe réduite au compte', { 'x-wisal-acces': 'equipe', 'x-wisal-droits': ['can_moderate'] }, {}, 'garde affaiblie (equipe → compte)'],
    ['droit d’équipe retiré', { 'x-wisal-acces': 'equipe', 'x-wisal-droits': ['can_access_admin', 'can_moderate'] }, { 'x-wisal-acces': 'equipe', 'x-wisal-droits': ['can_access_admin'] }, 'garde affaiblie (droit can_moderate retiré)'],
    ['protection CSRF retirée', { 'x-wisal-csrf': true }, {}, 'garde affaiblie (jeton CSRF plus exigé)'],
  ])('%s : signalé (V3)', (_cas, a, b, attendu) => {
    expect(ruptures(op(a), op(b))).toEqual([`POST /api/x : ${attendu}`]);
  });

  it.each([
    ['compte qui n’est plus reconnu', op({ 'x-wisal-acces': 'public, compte reconnu' }), op({ 'x-wisal-acces': 'public' }), 'compte connecté plus reconnu'],
    ['jeton CSRF devenu exigé', op({}), op({ 'x-wisal-csrf': true }), 'accès restreint (jeton CSRF exigé)'],
    ['droit d’équipe ajouté', op({ 'x-wisal-acces': 'equipe', 'x-wisal-droits': ['a'] }), op({ 'x-wisal-acces': 'equipe', 'x-wisal-droits': ['a', 'b'] }), 'accès restreint (droit b)'],
    ['corps retiré en entier', corps(objet({ x: chaine })), op({}), 'corps retiré'],
    ['format imposé', corps(objet({ x: chaine })), corps(objet({ x: { type: 'string', format: 'email' } })), 'corps.x : format email imposé'],
    ['nombre d’éléments durci', corps({ type: 'array', items: chaine, maxItems: 10 }), corps({ type: 'array', items: chaine, maxItems: 5 }), 'corps : maxItems 10 → 5'],
    ['longueur durcie', corps(objet({ x: chaine })), corps(objet({ x: { type: 'string', minLength: 3 } })), 'corps.x : minLength 3 imposé'],
    ['champs en plus refusés', corps(objet({ x: chaine })), corps({ ...objet({ x: chaine }), additionalProperties: false }), 'corps : champs en plus refusés'],
    ['type imposé', corps(objet({ x: {} })), corps(objet({ x: chaine })), 'corps.x : type string imposé'],
    ['en-tête retiré', op({ parameters: [{ name: 'X-A', in: 'header', schema: chaine }] }), op({}), 'en-tête.X-A : champ retiré'],
  ])('%s : signalé (V4)', (_cas, a, b, attendu) => {
    expect(ruptures(a, b)).toEqual([`POST /api/x : ${attendu}`]);
  });

  const texte = (plus: object) => corps(objet({ x: { type: 'string', ...plus } }));
  const liste = (...v: unknown[]) => corps(objet({ x: { type: 'string', enum: v } }));
  const dico = (v: object, plus: object = {}) => corps(objet({ x: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: v, ...plus } }));
  const requete = (schema: object) => op({ parameters: [{ name: 'f', in: 'query', schema }] });
  it.each([
    ['liste remplacée par un texte contraint par un motif', liste('a', 'bb'), texte({ pattern: '^a' }), ['corps.x : valeur "bb" refusée (pattern)']],
    ['liste remplacée par un identifiant', liste('a'), texte({ format: 'uuid' }), ['corps.x : valeur "a" refusée (format uuid)']],
    ['liste remplacée par un texte court', liste('a', 'bbb'), texte({ maxLength: 2 }), ['corps.x : valeur "bbb" refusée (maxLength)']],
    ['valeur fixe au-delà du nouveau maximum', corps(objet({ x: { type: 'number', const: 5 } })), corps(objet({ x: { type: 'number', maximum: 3 } })), ['corps.x : valeur 5 refusée (maximum)']],
    ['paramètre', requete({ type: 'string', enum: ['a'] }), requete({ type: 'string', minLength: 2 }), ['requête.f : valeur "a" refusée (minLength)']],
    ['dictionnaire devenu objet simple', dico({ type: 'number' }), corps(objet({ x: objet({ a: { type: 'number' }, b: chaine }) })), ['corps.x : autres clés ignorées', 'corps.x.b : type number refusé']],
    ['objet libre devenu objet simple', corps(objet({ x: { type: 'object', properties: {}, additionalProperties: {} } })), corps(objet({ x: objet({ a: chaine }) })), ['corps.x : autres clés ignorées', 'corps.x.a : type string imposé']],
    ['valeur par défaut changée', texte({ default: 'a' }), texte({ default: 'b' }), ['corps.x : valeur par défaut "a" → "b"']],
    ['valeur par défaut retirée', texte({ default: 'a' }), texte({}), ['corps.x : valeur par défaut "a" → aucune']],
    ['champ commun durci puis redéclaré', corps({ type: 'object', properties: { x: { type: 'string', maxLength: 9 } }, anyOf: [{ properties: { x: { type: 'string' } } }] }), corps({ type: 'object', properties: { x: { type: 'string', maxLength: 3 } }, anyOf: [{ properties: { x: { type: 'string' } } }] }), ['corps.x : forme non comparée (allOf), à relire']],
  ])('%s : signalé (C1)', (_cas, a, b, attendus) => {
    expect(ruptures(a, b)).toEqual(attendus.map((x) => `POST /api/x : ${x}`));
  });

  it('corps facultatif devenu exigé : signalé (C1)', () => {
    const avec = (required: boolean) => op({ requestBody: { required, content: { 'application/json': { schema: objet({}) } } } });
    expect(ruptures(avec(false), avec(true))).toEqual(['POST /api/x : corps devenu obligatoire']);
  });

  it('dictionnaire d’une réponse : clés élargies ou champs d’un autre type (C1)', () => {
    const rep = (schema: object) => op({ responses: { 200: { content: { 'application/json': { schema } } } } });
    const parCle = (cles: object) => rep({ type: 'object', propertyNames: cles, additionalProperties: { type: 'number' } });
    expect(ruptures(parCle({ type: 'string', enum: ['a'] }), parCle({ type: 'string', enum: ['a', 'b'] }))).toEqual(['POST /api/x : réponse 200{nom} : peut maintenant valoir "b"']);
    expect(ruptures(parCle({ type: 'string' }), rep(objet({ a: { type: 'number' }, b: chaine })))).toEqual(['POST /api/x : réponse 200.b : peut maintenant valoir string']);
  });

  it.each([
    ['méthode ajoutée avec un autre nom de paramètre', { paths: { '/a/{id}': { get: {} } } }, { paths: { '/a/{id}': { get: {} }, '/a/{slug}': { patch: {} } } }],
    ['positif devenu positif ou nul', corps(objet({ x: { type: 'integer', exclusiveMinimum: 0 } })), corps(objet({ x: { type: 'integer', minimum: 0 } }))],
    ['minimum 1 écrit « strictement positif »', corps(objet({ x: { type: 'integer', minimum: 1 } })), corps(objet({ x: { type: 'integer', exclusiveMinimum: 0 } }))],
    ['liste écrite en plusieurs valeurs fixes', liste('a', 'b'), corps(objet({ x: { anyOf: [{ type: 'string', const: 'a' }, { type: 'string', const: 'b' }] } }))],
    ['valeurs fixes écrites en liste', corps(objet({ x: { anyOf: [{ type: 'string', const: 'a' }, { type: 'string', const: 'b' }] } })), liste('a', 'b')],
    ['[texte, null] écrit en choix', corps(objet({ x: { type: ['string', 'null'] } })), corps(objet({ x: { anyOf: [chaine, { type: 'null' }] } }))],
    ['annotation ajoutée', texte({}), texte({ examples: ['a'], deprecated: true })],
    ['valeur par défaut ajoutée', texte({}), texte({ default: 'a' })],
    ['liste remplacée par un texte libre assez long', liste('a'), texte({ maxLength: 10, pattern: '^[a-z]+$' })],
  ])('%s : pas une rupture (C4)', (_cas, a, b) => {
    expect(ruptures(a, b)).toEqual([]);
  });

  it('assouplir reste compatible', () => {
    const strict = corps({ ...objet({ x: { type: 'string', maxLength: 5, format: 'email' }, l: { type: 'array', items: chaine, maxItems: 2 } }, ['x']), additionalProperties: false });
    expect(ruptures(strict, corps(objet({ x: { type: 'string', maxLength: 9 }, l: { type: 'array', items: chaine } })))).toEqual([]);
    expect(ruptures(op({ 'x-wisal-acces': 'public' }), op({ 'x-wisal-acces': 'public, compte reconnu' }))).toEqual([]);
  });

  it('le contrat réel comparé à lui-même est compatible', () => {
    expect(ruptures(JSON.parse(genere), JSON.parse(genere))).toEqual([]);
  });
});
