/**
 * Contrat de l'API au format OpenAPI 3.1, lu dans l'application elle-même : routes d'Express, schémas Zod des `validate`,
 * gardes d'accès. Rien n'est écrit à la main sauf complements.ts (entrées non lisibles) et reponses.ts (réponses vérifiées par
 * tests/api-reponses.test.ts). Une réponse sans schéma vérifié est marquée comme telle, jamais devinée.
 */
import multer from 'multer';
import { z } from 'zod';

import type { Schemas } from '../../src/shared/middlewares/validate.js';

type Methode = 'get' | 'post' | 'put' | 'patch' | 'delete';
export type Json = Record<string, unknown>;
type Fonction = (...args: unknown[]) => unknown;
type Couche = { rawPath?: string | string[]; route?: { path: string | string[]; stack: { method?: string; handle: Fonction }[] }; handle: Fonction & { stack?: Couche[] } };
type Champs = { name: string; maxCount?: number }[];

// Noms des champs de fichier : multer ne les expose pas, ils sont notés à la création (avant l'import de l'application)
const champsFichier = new WeakMap<object, Champs>();
const proto = Object.getPrototypeOf(multer()) as { _makeMiddleware: (champs: Champs, strategie: string) => object };
const creer = proto._makeMiddleware;
proto._makeMiddleware = function (champs, strategie) {
  const middleware = creer.call(this, champs, strategie);
  champsFichier.set(middleware, champs);
  return middleware;
};

const METHODES = new Set(['get', 'post', 'put', 'patch', 'delete']);
/** `/:id/*reste` d'Express → `/{id}/{reste}` d'OpenAPI. */
const cheminOpenApi = (p: string) => p.replace(/[:*](\w+)/g, '{$1}').replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

function schemaJson(schema: z.ZodType, io: 'input' | 'output' = 'input'): Json {
  const { $schema: _, ...json } = z.toJSONSchema(schema, {
    io,
    unrepresentable: 'any',
    // Bruit sans valeur de contrat : bornes des entiers JavaScript, expression rationnelle d'un format déjà nommé
    override: ({ zodSchema, jsonSchema: j }) => {
      if (zodSchema._zod.def.type === 'date') Object.assign(j, { type: 'string', format: 'date-time' });
      if (j.minimum === Number.MIN_SAFE_INTEGER) delete j.minimum;
      if (j.maximum === Number.MAX_SAFE_INTEGER) delete j.maximum;
      if (j.format) delete j.pattern;
      // Une réponse peut contenir des champs que le contrat ne garantit pas
      if (io === 'output' && j.additionalProperties === false) delete j.additionalProperties;
    },
  }) as Json;
  if (JSON.stringify(json).includes('"$ref"')) throw new Error('Schéma récursif : non pris en charge par le contrat');
  return json;
}

function parametres(ou: 'path' | 'query' | 'header', schema: z.ZodType | undefined, noms: string[] = []): Json[] {
  const json = schema ? schemaJson(schema) : {};
  const proprietes = (json.properties ?? {}) as Record<string, Json>;
  const requis = new Set((json.required as string[] | undefined) ?? []);
  const liste = ou === 'path' ? noms : Object.keys(proprietes);
  return liste.map((name) => ({ name, in: ou, required: ou === 'path' || requis.has(name), schema: proprietes[name] ?? { type: 'string' } }));
}

export type RouteLue = { methode: Methode; chemin: string; communs: Fonction[]; propres: Fonction[] };

/**
 * Routes dans l'ordre d'Express, avec les middlewares montés avant elles sur leur chemin ou sur un préfixe. `masquees` : routes
 * qu'une autre, déclarée plus tôt, empêche d'être atteintes.
 */
export function releverRoutes(racine: unknown): { routes: RouteLue[]; masquees: string[] } {
  const routes: RouteLue[] = [];
  const masquees: string[] = [];
  const joindre = (a: string, b: string) => `${a}/${b}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
  const couvre = (large: string, chemin: string) => {
    const [l, c] = [large.split('/').slice(1), chemin.split('/').slice(1)];
    return (l.at(-1)?.startsWith('*') ? c.length >= l.length : c.length === l.length) && l.every((x, i) => x.startsWith('*') || (x.startsWith(':') ? !c[i]!.startsWith('*') : x === c[i]));
  };
  function parcourir(pile: Couche[], prefixe: string, herites: Fonction[]) {
    const poses: { sur: string; middleware: Fonction }[] = [];
    const pour = (p: string) => [...herites, ...poses.filter(({ sur }) => sur === '/' || p === sur || p.startsWith(`${sur}/`)).map((x) => x.middleware)];
    for (const couche of pile) {
      const points = [couche.route?.path ?? couche.rawPath ?? '/'].flat();
      if (points.some((p) => typeof p !== 'string')) throw new Error(`Chemin non textuel sous ${prefixe}`);
      for (const point of points.map((p) => joindre('', p))) {
        if (couche.route) {
          for (const methode of new Set(couche.route.stack.map((c) => c.method))) {
            const chemin = joindre(prefixe, point);
            if (!methode || !METHODES.has(methode)) throw new Error(`Méthode non prise en charge : ${methode} ${chemin}`);
            const avant = routes.find((r) => r.methode === methode && couvre(r.chemin, chemin));
            if (avant) masquees.push(`${methode.toUpperCase()} ${chemin} : masquée par ${methode.toUpperCase()} ${avant.chemin}`);
            routes.push({ methode: methode as Methode, chemin, communs: pour(point), propres: couche.route.stack.filter((c) => c.method === methode).map((c) => c.handle) });
          }
        } else if (Array.isArray(couche.handle.stack)) parcourir(couche.handle.stack, joindre(prefixe, point), pour(point));
        else poses.push({ sur: point, middleware: couche.handle });
      }
    }
  }
  parcourir((racine as { stack: Couche[] }).stack, '', []);
  return { routes, masquees };
}

export async function genererContrat(): Promise<Json> {
  // Import tardif : après la pose du relevé des fichiers, et après les variables d'environnement du script
  const [{ createApp }, { schemasDe }, auth, { droitDe }, { csrfProtection }, { cleEnvoi, enteteCle }, { COMPLEMENTS }, { REPONSES }] = await Promise.all([
    import('../../src/app.js'),
    import('../../src/shared/middlewares/validate.js'),
    import('../../src/shared/middlewares/auth.js'),
    import('../../src/modules/authz/authz.service.js'),
    import('../../src/shared/middlewares/csrf.js'),
    import('../../src/shared/envoi-unique.js'),
    import('./complements.js'),
    import('./reponses.js'),
  ]);
  const erreurs: string[] = [];
  const chemins: Record<string, Json> = {};
  const vus = new Set<string>();

  function ajouter(methode: Methode, brut: string, communs: Fonction[], propres: Fonction[]) {
    const chemin = cheminOpenApi(brut);
    const chaine = [...communs, ...propres];
    const cle = `${methode.toUpperCase()} ${chemin}`;
    vus.add(cle);
    const schemas = chaine.reduce<Schemas>((s, h) => ({ ...s, ...schemasDe(h) }), {});
    const extra = COMPLEMENTS[cle];
    const code = propres.filter((h) => !schemasDe(h) && !champsFichier.has(h)).map((h) => Function.prototype.toString.call(h)).join('\n');
    for (const nom of extra?.cite ?? []) if (!new RegExp(`\\b${nom}\\b`).test(code)) erreurs.push(`${cle} : la route ne cite plus ${nom} (complements.ts)`);
    if (!extra && !schemas.body && /\breq\.body\b|\{[^{}]*\bbody\b[^{}]*\}\s*=\s*req\b/.test(code)) erreurs.push(`${cle} : req.body lu sans schéma ni complément`);
    if (!extra && !schemas.query && /\breq\.query\b|\{[^{}]*\bquery\b[^{}]*\}\s*=\s*req\b/.test(code)) erreurs.push(`${cle} : req.query lu sans schéma ni complément`);

    const droits = [...new Set(chaine.map((h) => droitDe(h)).filter((d) => d !== undefined))];
    const compte = chaine.includes(auth.requireAuth as Fonction);
    const facultatif = !compte && chaine.includes(auth.optionalAuth as Fonction);
    const op: Json = {
      operationId: cle.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/_$/, ''),
      tags: [chemin.split('/').filter((s) => s && s !== 'api').slice(0, chemin.startsWith('/api/admin/') ? 2 : 1).join('/')],
      security: compte ? [{ session: [] }] : facultatif ? [{}, { session: [] }] : [],
      'x-wisal-acces': droits.length ? 'equipe' : compte ? 'compte' : facultatif ? 'public, compte reconnu' : 'public',
    };
    if (droits.length) op['x-wisal-droits'] = droits;
    if (methode !== 'get' && chaine.includes(csrfProtection as Fonction)) op['x-wisal-csrf'] = true;
    if (extra?.note) op['x-wisal-note'] = extra.note;

    const noms = [...chemin.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    const deChemin = parametres('path', schemas.params, noms).map((p) => (brut.includes(`*${p.name as string}`) ? { ...p, 'x-wisal-plusieurs-segments': true } : p));
    // Clé d'envoi : route qui rend la première réponse à un second envoi
    const unique = chaine.includes(cleEnvoi as Fonction);
    if (/\benvoiUnique\b/.test(code) !== unique) erreurs.push(`${cle} : envoiUnique et le middleware cleEnvoi vont ensemble`);
    const params = [...deChemin, ...parametres('query', schemas.query ?? extra?.requete), ...parametres('header', extra?.entetes), ...parametres('header', unique ? enteteCle : undefined)];
    if (params.length) op.parameters = params;

    let corps = schemas.body ? schemaJson(schemas.body) : extra?.corps ? schemaJson(extra.corps) : undefined;
    if (extra?.compte && extra.visiteur) corps = { anyOf: [{ title: 'compte', ...schemaJson(extra.compte) }, { title: 'visiteur', ...schemaJson(extra.visiteur) }] };
    const fichiers = chaine.flatMap((h) => champsFichier.get(h) ?? [...Function.prototype.toString.call(h).matchAll(/\.single\(['"](\w+)['"]\)/g)].map((m) => ({ name: m[1]!, maxCount: 1 })));
    if (fichiers.length) {
      const facultatifs = chaine.some((h) => /multipart\/form-data/.test(Function.prototype.toString.call(h)));
      const binaire = Object.fromEntries(fichiers.map((f) => [f.name, f.maxCount === 1 ? { type: 'string', format: 'binary' } : { type: 'array', maxItems: f.maxCount, items: { type: 'string', format: 'binary' } }]));
      const multipart = { ...corps, type: 'object', properties: { ...(corps?.properties as Json | undefined), ...binaire } };
      op.requestBody = { content: { 'multipart/form-data': { schema: multipart }, ...(facultatifs && corps ? { 'application/json': { schema: corps } } : {}) } };
    } else if (corps) op.requestBody = { required: true, content: { 'application/json': { schema: corps } } };

    const reponses = REPONSES[cle];
    op.responses = reponses
      ? Object.fromEntries(Object.entries(reponses).map(([statut, s]) => [statut, { description: 'Vérifiée par tests/api-reponses.test.ts', content: { 'application/json': { schema: schemaJson(s, 'output') } } }]))
      : { default: { description: 'Réponse sans schéma vérifié' } };
    ((chemins[chemin] ??= {}) as Json)[methode] = op;
  }

  const { routes, masquees } = releverRoutes((createApp() as unknown as { router: unknown }).router);
  erreurs.push(...masquees);
  for (const r of routes) ajouter(r.methode, r.chemin, r.communs, r.propres);
  for (const [nom, table] of [['complements.ts', COMPLEMENTS], ['reponses.ts', REPONSES]] as const) for (const cle of Object.keys(table)) if (!vus.has(cle)) erreurs.push(`${cle} : route inconnue (${nom})`);
  if (erreurs.length) throw new Error(`Contrat d'API incomplet :\n- ${erreurs.join('\n- ')}`);

  return {
    openapi: '3.1.0',
    info: {
      title: 'API Wisal (généré par scripts/api-contrat.ts, ne pas modifier)',
      version: '1',
      description:
        'Accès : « equipe » exige en plus chaque droit de x-wisal-droits sur la plateforme ; un contrôle plus fin fait dans le service (propriétaire, membre d’une structure) n’apparaît pas ici. Réponses : seules celles vérifiées par un test ont un schéma ; elles peuvent contenir des champs en plus. Erreurs : { code, message, details? }.',
    },
    paths: Object.fromEntries(Object.entries(chemins).sort(([a], [b]) => (a < b ? -1 : 1))),
    components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'wisal_at' } } },
  };
}
