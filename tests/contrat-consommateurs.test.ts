/** Contrôle croisé des appels du site et de l'admin (scripts/contrat-consommateurs.mjs) sur un petit site fictif. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type Releve = { chemin: string; methodes: string[] | null; ou: string; mention?: boolean };
type Script = { relever: (racine: string) => { releves: Releve[]; nonLus: string[] }; comparer: (contrat: object, releves: Releve[]) => { absents: { chemin: string; raison: string }[]; sansMethode: number } };
let script: Script;
let racine = '';
beforeAll(async () => {
  // Nom variable : ce script JavaScript n'a pas de déclaration de types
  const fichier = '../scripts/contrat-consommateurs.mjs';
  script = (await import(fichier)) as Script;
  racine = mkdtempSync(path.join(tmpdir(), 'wisal-appels-'));
  mkdirSync(path.join(racine, 'src'));
});
afterAll(() => rmSync(racine, { recursive: true, force: true }));

const op = (...params: object[]) => ({ parameters: params });
const contrat = {
  paths: {
    '/api/jobs': { get: op(), post: op() },
    '/api/jobs/for-me': { get: op() },
    '/api/jobs/{slug}': { get: op(), patch: op(), delete: op() },
    '/api/jobs/{id}/archive': { post: op() },
    '/api/jobs/{id}/photos': { post: op() },
    '/api/pages/{slug}': { get: op({ 'x-wisal-plusieurs-segments': true }) },
  },
};
const controler = (code: string, avec: object = contrat) => {
  writeFileSync(path.join(racine, 'src', 'page.tsx'), code);
  const { releves, nonLus } = script.relever(racine);
  return { ...script.comparer(avec, releves), releves, nonLus };
};
const raisons = (code: string, avec?: object) => controler(code, avec).absents.map((a) => `${a.chemin} ${a.raison}`);

describe('appels d’API relevés dans le site et l’admin', () => {
  it('chemin et méthode suivis à travers constantes, conditions, fonctions et composants', () => {
    const code = `
      const BASE = '/api/jobs';
      const L = '/api/jobs?page=';
      export const a = (id: string, neuf: boolean) => clientFetch(neuf ? BASE : \`\${BASE}/\${id}\`, { method: neuf ? 'POST' : 'PATCH', body: {} });
      export const b = (page: number) => serverGet(L + page);
      function useActions(base: string) { return (id: string, action: 'archive' | 'renew') => clientFetch(\`\${base}/\${id}/\${action}\`, { method: 'POST' }); }
      export const c = useActions('/api/jobs');
      function Photos({ endpoint }: { endpoint: string }) { return () => clientFetch(\`\${endpoint}/photos\`, { form: new FormData() }); }
      export const d = (id: string) => <Photos endpoint={\`/api/jobs/\${id}\`} />;
      export const e = (id: string) => <a href={\`\${API}/api/jobs/\${id}?x=1\`}>x</a>;
      export const f = () => serverGet('/api/pages/guide/ouvrir');`;
    const r = controler(code);
    expect(r.absents).toEqual([]);
    expect(r.nonLus).toEqual([]);
    const vus = r.releves.filter((x) => !x.mention).map((x) => `${x.methodes?.join('/')} ${x.chemin}`);
    expect(vus).toEqual(expect.arrayContaining(['GET /api/jobs?page={}', 'POST /api/jobs/{}/{archive|renew}', 'POST /api/jobs/{}/photos', 'GET /api/pages/guide/ouvrir']));
  });

  it.each([
    ['route inconnue', `clientFetch('/api/emplois')`, '/api/emplois chemin inconnu'],
    ['méthode inconnue', `clientFetch('/api/jobs', { method: 'DELETE' })`, '/api/jobs méthode DELETE inconnue (GET, POST)'],
    ['corps envoyé : POST', `clientFetch('/api/jobs/for-me', { body: {} })`, '/api/jobs/for-me méthode POST inconnue (GET, PATCH, DELETE)'],
    ['aucune valeur du type n’a de route', `const f = (id: string, a: 'x' | 'y') => clientFetch(\`/api/jobs/\${id}/\${a}\`, { body: {} })`, '/api/jobs/{}/{x|y} chemin inconnu'],
    ['lien', `const a = <a href={\`\${API}/api/jobs/1/export.csv\`}>x</a>`, '/api/jobs/1/export.csv chemin inconnu'],
  ])('signale : %s', (_cas, code, attendu) => {
    expect(raisons(code)).toEqual([attendu]);
  });

  it('deux fichiers ont chacun leur fonction du même nom : leurs appels ne se mélangent pas', () => {
    const autre = path.join(racine, 'src', 'autre.tsx');
    writeFileSync(autre, "const post = (action: string) => clientFetch(`/api/jobs/1/${action}`, { body: {} });\nexport const g = () => post('archive');");
    try {
      const code = (route: string) => `function post(chemin: string) { return fetch(chemin, { method: 'POST' }); }\nexport const f = () => post('${route}');`;
      const r = controler(code('/api/jobs/1/photos'));
      expect(r.absents).toEqual([]);
      expect(r.releves.some((x) => x.chemin === '/api/jobs/1/archive' && x.methodes?.join() === 'POST')).toBe(true);
      // Une vraie erreur reste vue (l'appel, et le texte de l'adresse relevé à part)
      expect([...new Set(raisons(code('/api/emplois')))]).toEqual(['/api/emplois chemin inconnu']);
    } finally {
      rmSync(autre);
    }
  });

  it('fonction déclarée dans un composant : ses appels ne passent pas à celle d’un autre fichier, ses erreurs restent vues', () => {
    const autre = path.join(racine, 'src', 'autre.tsx');
    writeFileSync(autre, "const post = (action: string) => clientFetch(`/api/jobs/1/${action}`, { body: {} });\nexport const g = () => post('archive');");
    try {
      const code = (route: string) => `export function Formulaire() { const envoyer = () => { const post = (b: object) => clientFetch('${route}', { body: b }); return post({ a: 1 }); }; return envoyer; }`;
      expect(raisons(code('/api/jobs'))).toEqual([]);
      expect(raisons(code('/api/emplois'))).toEqual(['/api/emplois chemin inconnu']);
      // Même chose sous useCallback, où la fonction garde aussi ses propres valeurs de paramètre
      const memo = (route: string, valeur: string) => `export function Formulaire() { const post = useCallback(async (x: string) => clientFetch(\`${route}/\${x}\`, { body: {} }), []); return () => post('${valeur}'); }`;
      expect(raisons(memo('/api/jobs/2', 'photos'))).toEqual([]);
      expect(raisons(memo('/api/jobs/2', 'oublie'))).toEqual(['/api/jobs/2/oublie chemin inconnu']);
      // Sans fonction à elle, la page appelle bien celle de l'autre fichier
      expect(raisons("import { post } from './autre';\nexport const f = () => post('oublie');")).toEqual(['/api/jobs/1/oublie chemin inconnu']);
    } finally {
      rmSync(autre);
    }
  });

  it.each([
    ['exportée à part', `const envoyer = (action: string) => clientFetch(\`/api/jobs/1/\${action}\`, { body: {} });\nexport const g = () => envoyer('archive');\nexport default envoyer;`, `import envoyer from './autre';\nexport const f = () => envoyer('oublie');`],
    ['rendue par un hook', `export function useEnvoi() { const envoyer = (action: string) => clientFetch(\`/api/jobs/1/\${action}\`, { body: {} }); void envoyer('archive'); return { envoyer }; }`, `const { envoyer } = useEnvoi();\nexport const f = () => envoyer('oublie');`],
  ])('fonction %s : une adresse fausse demandée par un autre fichier est vue', (_cas, definition, appel) => {
    const autre = path.join(racine, 'src', 'autre.tsx');
    writeFileSync(autre, definition);
    try {
      expect(raisons(appel)).toEqual(['/api/jobs/1/oublie chemin inconnu']);
    } finally {
      rmSync(autre);
    }
  });

  it('une route retirée est vue même si une route voisine au nom fixe existe', () => {
    const { '/api/jobs/{slug}': _retiree, ...reste } = contrat.paths;
    expect(raisons('const f = (slug: string) => serverGet(`/api/jobs/${slug}`)', { paths: reste })).toEqual(['/api/jobs/{} chemin inconnu']);
  });

  it('un chemin illisible est compté, jamais donné pour vérifié', () => {
    expect(controler('const f = (o: { path: string }) => api(o.path)').nonLus).toHaveLength(1);
    // V9 : fetch compris ; une adresse entièrement lue, hors de l'API, n'est pas comptée
    expect(controler('const f = (u: string) => fetch(u)').nonLus).toHaveLength(1);
    expect(controler(`const f = () => fetch('https://tiles.example.ma/style.json')`).nonLus).toEqual([]);
  });
});
