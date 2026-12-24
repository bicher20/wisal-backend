/** Petits réglages des postes de développement : adresse d'écoute de l'API, articles de démonstration marqués « exemple ». */
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';

import { inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { db } from '../src/db/client.js';
import { cmsPages } from '../src/db/schema.js';
import { resetDb } from './helpers.js';

beforeAll(resetDb);

const portLibre = () =>
  new Promise<number>((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });
const repond = (hote: string, port: number) => fetch(`http://${hote}:${port}/health/live`).then((r) => r.ok, () => false);

/** Lance l'API, attend qu'elle réponde sur 127.0.0.1, rend ce que donne une autre adresse du poste. */
async function autreAdresse(HOST: string): Promise<boolean> {
  const port = await portLibre();
  const api = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { env: { ...process.env, PORT: String(port), HOST }, stdio: 'ignore' });
  try {
    const fin = Date.now() + 60_000;
    while (!(await repond('127.0.0.1', port))) {
      if (api.exitCode !== null || Date.now() > fin) throw new Error(`API non démarrée (code ${api.exitCode})`);
      await new Promise((r) => setTimeout(r, 200));
    }
    return await repond('127.0.0.2', port);
  } finally {
    const arret = new Promise((r) => api.once('exit', r));
    api.kill();
    await arret;
  }
}

describe('HOST (adresse d’écoute de l’API)', () => {
  it('vide : toutes les interfaces, comme avant ; 127.0.0.1 : ce poste seulement', async () => {
    expect(await autreAdresse('')).toBe(true);
    expect(await autreAdresse('127.0.0.1')).toBe(false);
  }, 150_000);
});

describe('seed:media', () => {
  it('articles marqués « exemple », y compris ceux déjà chargés sans la marque', async () => {
    const charger = () => {
      const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/seed-media.ts'], { encoding: 'utf8', env: process.env });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    };
    expect(charger()).toContain('3 contenu(s) créé(s)');
    const marques = async () => (await db.select({ id: cmsPages.id, isExample: cmsPages.isExample }).from(cmsPages)).map((p) => p.isExample);
    expect(await marques()).toEqual([true, true, true]);
    const pages = await db.select({ id: cmsPages.id }).from(cmsPages);
    await db.update(cmsPages).set({ isExample: false }).where(inArray(cmsPages.id, pages.map((p) => p.id)));
    expect(charger()).toContain('3 déjà présent(s)');
    expect(await marques()).toEqual([true, true, true]);
  }, 150_000);

  it('seed:fictif-dev le lance sans npx, qui n’est pas exécutable ainsi sous Windows', () => {
    expect(readFileSync('scripts/seed-fictif.ts', 'utf8')).not.toMatch(/execFileSync\('npx'/);
  });
});
