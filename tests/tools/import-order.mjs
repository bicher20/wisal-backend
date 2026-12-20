/**
 * Contrôle de l'ordre de chargement des modules (constats tech-02 / parcours-02 / admin-01 du 19/12/2026).
 *
 * Un import circulaire ne plante que si un module du cycle lit, AU CHARGEMENT, une valeur d'un module du cycle
 * pas encore initialisé (« Cannot access 'X' before initialization »). Le serveur peut démarrer alors qu'un
 * script (seed-legal, seed:demo…) qui entre dans le cycle par un autre module plante.
 *
 * Méthode : graphe des imports statiques de src/ et scripts/, composantes fortement connexes (Tarjan) ; chaque
 * module d'un cycle est chargé EN PREMIER dans un processus neuf (toutes les entrées possibles du cycle), et chaque
 * script de scripts/ est chargé avec ses propres imports, dans son ordre, sans exécuter son corps.
 * Sortie : « IMPORT_ORDER_OK <n> » si tout se charge, sinon la liste des échecs (code 1).
 * Usage : node tests/tools/import-order.mjs [--list]
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const walk = (d) => readdirSync(d).flatMap((f) => {
  const p = path.join(d, f);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') && !p.endsWith('.d.ts') ? [p] : [];
});
const files = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'scripts'))];

/** Imports statiques relatifs (valeurs) d'un fichier, dans l'ordre du source. */
const IMPORT_RE = /^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm;
const depsOf = (file) => {
  const src = readFileSync(file, 'utf8');
  const out = [];
  for (const m of src.matchAll(IMPORT_RE)) {
    if (m[1]) continue; // import type : effacé à la compilation
    const target = path.resolve(path.dirname(file), m[2]).replace(/\.js$/, '.ts');
    const cand = [target, `${target}.ts`, path.join(target, 'index.ts')].find((c) => existsSync(c) && statSync(c).isFile());
    if (cand) out.push(cand);
  }
  return out;
};
const graph = new Map(files.map((f) => [f, depsOf(f)]));

// Tarjan (itératif sur la pile d'appels JS : profondeur modeste ici)
let index = 0;
const idx = new Map(), low = new Map(), onStack = new Set(), stack = [], sccs = [];
const strong = (v) => {
  idx.set(v, index); low.set(v, index); index++; stack.push(v); onStack.add(v);
  for (const w of graph.get(v) ?? []) {
    if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
    else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
  }
  if (low.get(v) === idx.get(v)) {
    const c = [];
    let w;
    do { w = stack.pop(); onStack.delete(w); c.push(w); } while (w !== v);
    if (c.length > 1) sccs.push(c);
  }
};
for (const f of files) if (!idx.has(f)) strong(f);

const tmp = mkdtempSync(path.join(tmpdir(), 'ordre-imports-'));
const entries = [];
for (const c of sccs) for (const f of c) if (f.startsWith(path.join(ROOT, 'src'))) entries.push({ label: path.relative(ROOT, f), imports: [f] });
for (const f of files.filter((x) => x.startsWith(path.join(ROOT, 'scripts')))) entries.push({ label: `${path.relative(ROOT, f)} (imports du script)`, imports: graph.get(f) });

if (process.argv.includes('--list')) {
  console.log(`${sccs.length} cycle(s), ${entries.length} entrée(s)`);
  for (const e of entries) console.log(' -', e.label);
  process.exit(0);
}

const env = {
  ...process.env,
  NODE_ENV: 'test',
  WEB_URL: 'http://localhost:3000', ADMIN_URL: 'http://localhost:3001', API_PUBLIC_URL: 'http://localhost:4000',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:5432/wisal_test',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  JWT_SECRET: 'ordre-imports-ordre-imports-ordre-imports-0000', TOKEN_PEPPER: 'ordre-imports-ordre-imports-ordre-imports-0000',
  OPENFGA_API_URL: 'http://127.0.0.1:1', OPENFGA_STORE_ID: '01H0000000000000000000000', OPENFGA_MODEL_ID: '01H0000000000000000000000',
  MEDIA_PUBLIC_URL: 'http://localhost:4000/media', STORAGE_LOCAL_ROOT: path.join(tmp, 'stockage'),
  RESEND_API_KEY: '', GOOGLE_CLIENT_ID: 'ordre-imports.apps.googleusercontent.com', CMI_CLIENT_ID: '600000000', CMI_STORE_KEY: 'CLE',
};
const run = (e, i) => new Promise((resolve) => {
  const entry = path.join(tmp, `entree-${i}.mts`);
  writeFileSync(entry, `${e.imports.map((f) => `import ${JSON.stringify(pathToFileURL(f).href)};`).join('\n')}\nconsole.log('IMPORT_OK');\nprocess.exit(0);\n`);
  const child = spawn(process.execPath, ['--import', 'tsx', entry], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  child.on('close', (code) => { clearTimeout(timer); resolve({ ...e, ok: code === 0 && out.includes('IMPORT_OK'), out }); });
});

const results = [];
let next = 0;
const workers = Array.from({ length: Math.max(1, Math.min(4, cpus().length)) }, async () => {
  while (next < entries.length) { const i = next++; results.push(await run(entries[i], i)); }
});
await Promise.all(workers);
const failed = results.filter((r) => !r.ok);
for (const r of failed) {
  const line = r.out.split('\n').find((l) => /Error|before initialization/.test(l)) ?? r.out.slice(0, 300);
  console.error(`ÉCHEC ${r.label} : ${line.trim()}`);
}
if (failed.length) process.exit(1);
console.log(`IMPORT_ORDER_OK ${results.length} entrées (${sccs.length} cycles)`);
