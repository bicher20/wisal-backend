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
    expect([...w.matchAll(/runs-on: (.*)/g)].map((m) => m[1])).toEqual(['ubuntu-latest']);
    // Une saisie n'entre jamais directement dans une commande
    expect(w.split('\n').filter((l) => l.includes('inputs.')).every((l) => /^\s+(ECHELLE|DUREE): \$\{\{ inputs\.\w+ \}\}$/.test(l))).toBe(true);
  });
});
