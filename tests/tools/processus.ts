/**
 * Outils des tests qui lancent les vrais processus (API, worker) sur la base et le Redis de test, NODE_ENV=development :
 * les raccourcis du mode test (e-mail envoyé directement, files ignorées) n'y sont pas actifs. Aucun e-mail réel : la clé
 * Resend est vide. Redis passe par un mandataire local, que le test coupe ou fige sans toucher au vrai Redis.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Redis } from 'ioredis';
import { HOTES_LOCAUX } from './base-test.js';

const racine = path.resolve(import.meta.dirname, '../..');

export const attendre = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Attend qu'une condition soit vraie ; échoue avec `quoi` au-delà du délai. */
export async function jusqua(quoi: string, condition: () => Promise<boolean> | boolean, delaiMs = 30_000, pasMs = 200): Promise<void> {
  const fin = Date.now() + delaiMs;
  for (;;) {
    if (await condition()) return;
    if (Date.now() > fin) throw new Error(`Délai dépassé (${delaiMs} ms) : ${quoi}`);
    await attendre(pasMs);
  }
}

/** Port libre à l'instant de l'appel. */
export const portLibre = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/**
 * Base Redis réservée à un fichier de test, vidée avant usage. Seulement sur cette machine, et seulement si elle est vide ou
 * porte notre marque : les files d'un poste de développement ou d'un autre outil ne sont jamais effacées.
 */
const MARQUE = 'wisal:tests:reserve';
export async function redisReserve(base: number, serveur = process.env.REDIS_URL!): Promise<string> {
  const u = new URL(serveur);
  if (!HOTES_LOCAUX.has(u.hostname)) throw new Error(`Tests refusés : le Redis « ${u.hostname} » n’est pas local (REDIS_URL).`);
  u.pathname = `/${base}`;
  const c = new Redis(u.toString(), { maxRetriesPerRequest: 1 });
  try {
    if ((await c.dbsize()) > 0 && !(await c.exists(MARQUE))) throw new Error(`Tests refusés : la base Redis ${base} n’est pas vide et n’a pas été remplie par les tests.`);
    await c.flushdb();
    await c.set(MARQUE, '1');
  } finally {
    c.disconnect();
  }
  return u.toString();
}

export type Mandataire = { url: string; couper: () => Promise<void>; figer: () => void; retablir: () => Promise<void>; fermer: () => Promise<void> };

/**
 * Mandataire TCP devant le Redis de test. `couper` : connexions fermées et refusées (Redis arrêté) ;
 * `figer` : connexions ouvertes mais plus aucune réponse (Redis bloqué) ; `retablir` : fonctionnement normal.
 */
export async function mandataireRedis(cible = process.env.REDIS_URL!): Promise<Mandataire> {
  const reel = new URL(cible);
  const port = await portLibre();
  let fige = false;
  let serveur: net.Server | undefined;
  const ouvertes = new Set<net.Socket>();
  const demarrer = () =>
    new Promise<void>((resolve, reject) => {
      serveur = net.createServer((client) => {
        const amont = net.connect(Number(reel.port || 6379), reel.hostname);
        for (const [a, b] of [[client, amont], [amont, client]] as const) {
          ouvertes.add(a);
          a.on('data', (d) => void (fige || b.destroyed || b.write(d)));
          a.on('error', () => undefined);
          a.on('close', () => {
            ouvertes.delete(a);
            b.destroy();
          });
        }
      });
      serveur.once('error', reject);
      serveur.listen(port, '127.0.0.1', () => resolve());
    });
  const arreter = async () => {
    const s = serveur;
    serveur = undefined;
    const ferme = s ? new Promise<void>((r) => s.close(() => r())) : Promise.resolve();
    for (const c of ouvertes) c.destroy();
    await ferme;
  };
  await demarrer();
  const u = new URL(cible);
  u.hostname = '127.0.0.1';
  u.port = String(port);
  return {
    url: u.toString(),
    couper: arreter,
    figer: () => void (fige = true),
    retablir: async () => {
      fige = false;
      // Les connexions figées ont perdu des octets : elles sont rouvertes par les clients
      for (const c of ouvertes) c.destroy();
      if (!serveur) await demarrer();
    },
    fermer: arreter,
  };
}

export type Processus = { p: ChildProcess; journal: () => string; sorti: () => number | null | undefined; tmp: string; arreter: () => Promise<void> };

/** Lance un point d'entrée du dépôt (src/server.ts, src/worker.ts) avec l'environnement de test. */
export function lancer(entree: string, env: Record<string, string> = {}): Processus {
  const tmp = mkdtempSync(path.join(tmpdir(), 'wisal-processus-'));
  const p = spawn(process.execPath, ['--import', 'tsx', entree], {
    cwd: racine,
    env: { ...process.env, NODE_ENV: 'development', RESEND_API_KEY: '', TMPDIR: tmp, TEMP: tmp, TMP: tmp, ...env },
    windowsHide: true,
  });
  let sortie = '';
  let code: number | null | undefined;
  const lire = (d: Buffer) => (sortie = (sortie + d.toString('utf8')).slice(-200_000));
  p.stdout.on('data', lire);
  p.stderr.on('data', lire);
  p.on('exit', (c) => (code = c));
  return {
    p,
    journal: () => sortie,
    sorti: () => code,
    tmp,
    arreter: async () => {
      if (code !== undefined) return;
      const fin = new Promise((r) => p.once('exit', r));
      p.kill('SIGKILL');
      await fin;
    },
  };
}

/** Lance l'API et attend qu'elle réponde. */
export async function lancerApi(env: Record<string, string> = {}): Promise<Processus & { base: string }> {
  const port = await portLibre();
  const api = lancer('src/server.ts', { PORT: String(port), ...env });
  const base = `http://127.0.0.1:${port}`;
  await jusqua('API démarrée', async () => {
    if (api.sorti() !== undefined) throw new Error(`API arrêtée au démarrage :\n${api.journal().slice(-3000)}`);
    return fetch(`${base}/health`).then((r) => r.ok, () => false);
  }, 90_000).catch(async (err: unknown) => {
    await api.arreter();
    throw new Error(`${String(err)}\n${api.journal().slice(-3000)}`, { cause: err });
  });
  return { ...api, base };
}

/** Visiteur sans compte : cookies et jeton CSRF d'une API lancée par `lancerApi`. */
export async function visiteur(base: string) {
  const r = await fetch(`${base}/api/auth/csrf`);
  const { csrfToken } = (await r.json()) as { csrfToken: string };
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return (url: string, corps: object, signal = AbortSignal.timeout(15_000)) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken, Cookie: cookie }, body: JSON.stringify(corps), signal });
}
