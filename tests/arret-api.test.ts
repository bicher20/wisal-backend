import http from 'node:http';
import { afterAll, expect, it } from 'vitest';
import { attendre, jusqua, lancerApi } from './tools/processus.js';

/** Mise en ligne : l'API reçoit SIGTERM pendant que Traefik et le site enchaînent des requêtes sur des connexions gardées ouvertes. */
let api: Awaited<ReturnType<typeof lancerApi>> | undefined;
afterAll(() => api?.arreter());

it('connexion inactive : gardée plus longtemps que par Traefik (90 s), un envoi qui la réutilise n’est pas coupé', async () => {
  api = await lancerApi();
  const { port } = new URL(api.base);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const appeler = (method: 'GET' | 'POST') =>
    new Promise<{ statut: number; reprise: boolean; garde: string }>((ok, ko) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/health/live', method, agent }, (res) => {
        res.resume().on('end', () => ok({ statut: res.statusCode!, reprise: req.reusedSocket, garde: String(res.headers['keep-alive']) }));
      });
      req.on('error', ko).end();
    });
  const premier = await appeler('GET');
  expect(Number(/timeout=(\d+)/.exec(premier.garde)?.[1])).toBeGreaterThan(90);
  await attendre(7000); // au-delà des 5 s de Node par défaut
  expect(await appeler('POST')).toMatchObject({ reprise: true });
  agent.destroy();
  await api.arreter();
}, 60_000);

// Windows n'a pas de SIGTERM
it.skipIf(process.platform === 'win32')('SIGTERM : sortie propre en quelques secondes, aucune requête acceptée puis coupée', async () => {
  api = await lancerApi();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 8 });
  const { port } = new URL(api.base);
  const lire = () =>
    new Promise<string>((ok) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/immo/listings', agent }, (res) => {
        res.resume();
        res.on('end', () => ok(String(res.statusCode))).on('error', (e) => ok(`réponse coupée ${e.message}`));
      });
      req.on('error', (e: NodeJS.ErrnoException) => ok(e.code ?? e.message));
    });
  let stop = false;
  const vus: string[] = [];
  const boucles = Array.from({ length: 8 }, async () => {
    while (!stop) {
      const r = await lire();
      vus.push(r);
      if (r === 'ECONNREFUSED') await attendre(50);
    }
  });
  await jusqua('trafic établi', () => vus.length > 50, 20_000, 20);
  const debut = Date.now();
  api.p.kill('SIGTERM');
  await jusqua('sortie', () => api!.sorti() !== undefined, 30_000, 50);
  const ms = Date.now() - debut;
  stop = true;
  await Promise.all(boucles);
  agent.destroy();
  expect(api.sorti(), api.journal().slice(-1500)).toBe(0);
  expect(ms).toBeLessThan(10_000); // délai de Docker avant de tuer le processus
  // Une connexion libre fermée à l'instant où une requête y part ne se distingue pas d'une coupure : une par connexion au plus
  const coupees = vus.filter((v) => !['200', '429', 'ECONNREFUSED'].includes(v));
  expect(coupees.length, coupees.join(', ')).toBeLessThanOrEqual(8);
}, 180_000);
