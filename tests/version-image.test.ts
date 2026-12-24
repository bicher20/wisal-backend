import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const SHA = 'a'.repeat(40);
let dir = '';
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
const version = (commit = '') => execFileSync(process.execPath, [path.join(ROOT, 'scripts/version-image.mjs')], { cwd: dir, env: { ...process.env, WISAL_COMMIT: commit }, encoding: 'utf8' }).trim();

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'wisal-version-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('Commit inscrit dans l’image (/app/VERSION, A12-10)', () => {
  it('lit la branche construite, le commit détaché ou les références groupées', () => {
    put('.git/HEAD', `${SHA}\n`);
    expect(version()).toBe(SHA);
    put('.git/HEAD', 'ref: refs/heads/production\n');
    put('.git/packed-refs', `# pack-refs with: peeled\n${'b'.repeat(40)} refs/heads/main\n${SHA} refs/heads/production\n`);
    expect(version()).toBe(SHA);
    put('.git/refs/heads/production', `${'c'.repeat(40)}\n`);
    expect(version()).toBe('c'.repeat(40));
  });

  it('argument WISAL_COMMIT prioritaire ; valeur illisible ou absente : « inconnu », jamais un échec de construction', () => {
    expect(version()).toBe('inconnu');
    put('.git/HEAD', 'ref: ../../secret\n');
    expect(version()).toBe('inconnu');
    expect(version(SHA)).toBe(SHA);
    expect(version('main')).toBe('inconnu');
  });

  it('argument en majuscules accepté ; abrégé : références Git', () => {
    put('.git/HEAD', `${SHA}\n`);
    expect(version('B'.repeat(40))).toBe('b'.repeat(40));
    expect(version('abc1234')).toBe(SHA);
  });

  it('argument ignoré : signalé dans le journal de construction, jamais dans /app/VERSION ; rien à dire sinon (E18)', () => {
    put('.git/HEAD', `${SHA}\n`);
    const lancer = (commit: string) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/version-image.mjs')], { cwd: dir, env: { ...process.env, WISAL_COMMIT: commit }, encoding: 'utf8' });
    const court = lancer('abc1234');
    expect([court.status, court.stdout.trim()]).toEqual([0, SHA]);
    expect(court.stderr).toContain('WISAL_COMMIT ignoré');
    expect(court.stderr).toContain('abc1234');
    expect(court.stderr).toContain(SHA);
    for (const bon of ['', SHA, 'B'.repeat(40)]) expect(lancer(bon).stderr).toBe('');
    // Une valeur sur plusieurs lignes ne peut pas imiter une autre ligne du journal
    expect(lancer('abc\nfaux').stderr.trim().split('\n')).toHaveLength(1);
  });

  it('Dockerfile : fichier créé puis copié dans l’image finale ; le contexte ne laisse passer que les références Git', () => {
    const docker = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
    expect(docker).toMatch(/RUN cd version && node \.\.\/scripts\/version-image\.mjs > \.\.\/VERSION/);
    expect(docker).toMatch(/COPY --from=build .*\/app\/VERSION \.\/VERSION/);
    const rules = readFileSync(path.join(ROOT, '.dockerignore'), 'utf8').split(/\r?\n/).filter((l) => l.includes('.git'));
    expect(rules).toEqual(['.git/*', '!.git/HEAD', '!.git/packed-refs', '!.git/refs', '.github']);
  });
});
