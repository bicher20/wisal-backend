// Ordre de chargement des modules et des scripts (constats tech-02, parcours-02, admin-01 du 19/12/2026) :
// un import circulaire faisait planter seed-legal, seed:demo, seed-media, seed-fictif, email-render et email-test-send
// (« Cannot access 'FORMATS' before initialization ») alors que le serveur démarrait.
// Repris des tests proposés par VERIF-TECH (scripts-imports) et VERIF-ADMIN (seed-import-order).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');

describe('ordre des imports (scripts et cycles de modules)', () => {
  it('chaque module d’un cycle peut être chargé en premier, chaque script charge ses imports', () => {
    const r = spawnSync(process.execPath, ['tests/tools/import-order.mjs'], { cwd: root, encoding: 'utf8', timeout: 300_000 });
    expect(r.stderr).not.toMatch(/ÉCHEC|before initialization/);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/IMPORT_ORDER_OK/);
  }, 300_000);

  it('academy.schema.ts peut être le premier module importé (seed:demo)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ordre-import-'));
    const f = path.join(dir, 'entree.mts');
    writeFileSync(f, `import '${pathToFileURL(path.join(root, 'src/modules/academy/academy.schema.ts')).href}';\nconsole.log('IMPORT_OK');\nprocess.exit(0);\n`);
    const out = execFileSync(process.execPath, ['--import', 'tsx', f], { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } });
    expect(out).toContain('IMPORT_OK');
  }, 60_000);

  it('les registres du dictionnaire n’importent que des fichiers de constantes (aucun schéma, aucun service)', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const dir = path.join(root, 'src/modules/content');
    for (const f of readdirSync(dir).filter((x) => x.startsWith('content.registry'))) {
      const src = readFileSync(path.join(dir, f), 'utf8');
      for (const m of src.matchAll(/from '(\.\.\/[^']+)'/g)) expect(m[1], `${f} importe ${m[1]}`).toMatch(/\.constants\.js$/);
    }
  });
});
