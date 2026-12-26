import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db } from '../src/db/client.js';

/** Garde-fous et calculs des mesures de performance (e2e/mesures). Les mesures elles-mêmes ne tournent que sur une machine GitHub. */
type Fonction = (...a: any[]) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
const DOSSIER = 'e2e/mesures';
const charger = async (nom: string) => (await import(`../${DOSSIER}/${nom}`)) as Record<string, Fonction>;
const texte = (f: string) => readFileSync(f, 'utf8').replace(/\r/g, '');

describe('mesures de performance', () => {
  it('remplit seulement une base locale dont le nom contient « mesures »', async () => {
    const { verifierBaseMesures } = await charger('commun.mjs');
    for (const u of ['postgresql://postgres@127.0.0.1:5432/wisal_mesures', 'postgresql://postgres@localhost/wisal_mesures_essai']) expect(verifierBaseMesures!(u)).toBe(u);
    for (const u of [
      undefined,
      'pas une adresse',
      'postgresql://postgres@127.0.0.1:5432/wisal',
      'postgresql://postgres@db.exemple.test/wisal_mesures',
      'postgresql://mesures@127.0.0.1:5432/wisal',
      'postgresql://postgres@127.0.0.1/wisal_mesures?host=db.exemple.test',
      'postgresql://postgres@127.0.0.1/wisal?x=mesures',
    ])
      expect(() => verifierBaseMesures!(u), String(u)).toThrow('Base refusée');
  });

  it('le SQL refuse lui-même une autre base', async () => {
    await expect(db.transaction((tx) => tx.execute(sql.raw(texte(`${DOSSIER}/donnees.sql`))))).rejects.toMatchObject({ cause: { message: expect.stringContaining('Base refusée') } });
  });

  it('un centile est une valeur mesurée, absente s’il y a trop peu de mesures', async () => {
    const { centile, centileSur } = await charger('commun.mjs');
    const cent = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect([50, 95, 99].map((p) => centileSur!(cent, p))).toEqual([50, 95, 99]);
    expect(centileSur!(cent.slice(0, 99), 99)).toBeNull();
    expect(centileSur!([1, 2], 95)).toBeNull();
    expect(centile!([], 50)).toBeNull();
  });

  it('un objectif sans mesure n’est jamais atteint', async () => {
    const { verdict } = await charger('objectifs.mjs');
    expect([verdict!(null, 300), verdict!(undefined, 300), verdict!(300, 300), verdict!(301, 300)]).toEqual(['non mesuré', 'non mesuré', 'atteint', 'NON atteint']);
  });

  it('écrans : avertissements de Next par page, temps bloquant après le premier affichage, 75e centile', async () => {
    const { avertissementsCache, tempsBloquant, resumerEcran } = await charger('ecrans.outils.mjs');
    const avis = (p: string) => `Error: Route "${p}": Unexpected cache miss after cache warming phase during prerendering.`;
    expect(avertissementsCache!(['ok', avis('/campus'), avis('/supply'), avis('/campus')].join('\n'))).toEqual({ '/campus': 2, '/supply': 1 });
    // Avant l'affichage (1 000 ms) : rien ; à cheval : 100 ms après, donc 50 ; courte : rien ; longue : 150
    expect(tempsBloquant!([[100, 400], [900, 200], [1500, 40], [2000, 200]], 1000)).toBe(200);
    const essais = [1000, 3000, 2000, 4000].map((lcp) => ({ lcp, inp: null }));
    expect(resumerEcran!(essais)).toMatchObject({ lcp: 3000, inp: null, js: null });
  });

  it('même graine, mêmes requêtes', async () => {
    const { hasard } = await charger('routes.mjs');
    const suite = (g: number) => { const r = hasard!(g); return Array.from({ length: 5 }, () => r()); };
    expect(suite(7)).toEqual(suite(7));
    expect(suite(7)).not.toEqual(suite(8));
  });

  it('le workflow part à la main seulement, en lecture seule, sans secret, sur une machine GitHub', () => {
    const w = texte('.github/workflows/mesures.yml');
    expect(w.slice(w.indexOf('\non:\n'), w.indexOf('\npermissions:'))).toMatch(/^\non:\n {2}workflow_dispatch:\n( {4}.*\n)*$/);
    expect(w).toContain('\npermissions:\n  contents: read\n');
    expect(w).not.toMatch(/secrets[.[]|: write|self-hosted/);
    expect([...w.matchAll(/runs-on: (.*)/g)].map((m) => m[1])).toEqual(['ubuntu-latest', 'ubuntu-latest', 'ubuntu-latest']);
    // Une saisie libre n'entre dans une commande que par une variable ; « mesure » est une liste fermée
    const autres = w.split('\n').filter((l) => l.includes('inputs.') && !/^\s+(ECHELLE|DUREE|COMPARER|AVEC|ROUTES|ref): \$\{\{ inputs\.\w+ \}\}$/.test(l));
    expect(autres.every((l) => /^\s+(if|mesure|appli|group|timeout-minutes): /.test(l) && [...l.matchAll(/inputs\.(\w+)/g)].every((m) => m[1] === 'mesure')), autres.join('\n')).toBe(true);
  });
});
