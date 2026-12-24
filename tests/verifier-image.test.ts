import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const SHA = 'a'.repeat(40);
const bash = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';
let dir = '';

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'wisal-docker-'));
  // Faux docker : refuse tout lancement sans --rm ni point d'entrée remplacé, puis répond comme l'image décrite par le test
  writeFileSync(path.join(dir, 'docker'), '#!/usr/bin/env bash\n[ "$1 $2 $3 $5" = "run --rm --entrypoint img" ] || exit 64\ncase "$4" in\n  cat) [ -n "$FAUX_VERSION" ] || exit 1; echo "$FAUX_VERSION" ;;\n  find) printf "%s" "$FAUX_RESTES" ;;\n  *) exit 64 ;;\nesac\n');
  chmodSync(path.join(dir, 'docker'), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (FAUX_VERSION: string, FAUX_RESTES = '', attendu = SHA) => {
  const PATH = `${dir}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const r = spawnSync('bash', ['scripts/verifier-image.sh', 'img', attendu], { cwd: ROOT, encoding: 'utf8', env: { ...env, PATH, FAUX_VERSION, FAUX_RESTES } as unknown as NodeJS.ProcessEnv });
  return { code: r.status, out: r.stdout };
};

describe.skipIf(!bash)('Contrôle de l’image construite (A12-10)', () => {
  it('bon commit, aucun reste de Git : réussi', () => {
    expect(run(SHA)).toMatchObject({ code: 0 });
  });
  it.each([['autre commit', 'b'.repeat(40), ''], ['« inconnu »', 'inconnu', ''], ['fichier absent', '', ''], ['dossier .git', SHA, '/app/.git']])('%s : échec', (_cas, version, restes) => {
    expect(run(version, restes).code).not.toBe(0);
  });
  it('commit attendu vide ou abrégé : échec, jamais une comparaison trompeuse', () => {
    expect(run('abc', '', 'abc').code).not.toBe(0);
  });
});

describe('Job « image » de la CI', () => {
  const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r/g, '');
  const job = ci.slice(ci.indexOf('\n  image:'));
  const steps = job.split(/\n {6}- /).slice(1);
  const builds = steps.filter((x) => x.includes('docker/build-push-action@'));
  const check = steps.findIndex((x) => x.includes('scripts/verifier-image.sh'));

  it('image construite et chargée, contrôlée, puis seulement publiée (S7)', () => {
    expect(builds).toHaveLength(2);
    const [load, push] = builds as [string, string];
    expect(load).toContain('load: true');
    expect(load).not.toContain('push:');
    expect(push).toContain('push: true');
    expect(push).toMatch(/^if: github\.ref == 'refs\/heads\/main'/);
    expect(steps.indexOf(load)).toBeLessThan(check);
    expect(check).toBeLessThan(steps.indexOf(push));
    // Mêmes entrées : la publication reprend les couches déjà contrôlées
    for (const b of builds) expect(b).toMatch(/build-args: \|\n\s+WISAL_COMMIT=\$\{\{ github\.sha \}\}/);
    expect(steps[check]).toContain('run: bash scripts/verifier-image.sh "$IMAGE" "$GITHUB_SHA"');
    // Étiquette de contrôle propre à l'exécution (serveur partagé), et image locale retirée quoi qu'il arrive (T4)
    expect(job).toMatch(/\n {4}env:\n(?: +#.*\n)* +IMAGE: wisal-image:\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}\n/);
    expect(load).toContain('tags: ${{ env.IMAGE }}');
    expect(steps.at(-1)).toMatch(/^if: always\(\)[\s\S]*docker image rm "\$IMAGE"/);
  });
  it('droits et étiquettes publiées inchangés', () => {
    expect(job).toMatch(/permissions:\n\s+contents: read\n\s+packages: write\n\s+steps:/);
    expect(builds.at(-1)).toContain("ghcr.io/bicher20/wisal-backend:${{ github.sha }}\n            ${{ steps.main.outputs.dernier == 'oui' && 'ghcr.io/bicher20/wisal-backend:latest' || '' }}");
    expect(job.match(/ghcr\.io\/bicher20\/wisal-backend:latest/g)).toHaveLength(1);
  });
});
