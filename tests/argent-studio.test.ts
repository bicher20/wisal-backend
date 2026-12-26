/**
 * Studio visuel, vrai worker devant un faux fournisseur d'images : une réponse illisible ou coupée est comptée, et un arrêt brutal
 * pendant l'appel ne laisse ni dépense non comptée, ni troisième appel.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { visuelGenerations } from '../src/db/schema.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { budgetDuMois, executerGeneration, lancerGeneration } from '../src/modules/visuels/visuels.service.js';
import { resetDb, staffAgent } from './helpers.js';
import { jusqua, lancer, redisReserve, type Processus } from './tools/processus.js';

type Mode = 'ok' | 'illisible' | 'coupe' | 'muet';
let mode: Mode = 'ok';
let appels = 0;
let serveur: Server;
let url: string;
let file: Queue;
let worker: Processus | undefined;
const e = env as unknown as Record<string, unknown>;
const avant = { ...e };

beforeAll(async () => {
  url = await redisReserve(11);
  file = new Queue('visuels', { connection: { url } });
  const image = (await sharp({ create: { width: 1536, height: 1024, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer()).toString('base64');
  serveur = createServer((req, res) => {
    req.resume().on('end', () => {
      appels++;
      if (mode === 'muet') return;
      if (mode === 'coupe') return void (res.writeHead(200, { 'content-type': 'application/json', 'content-length': '9999' }), res.write('{"data":'), setTimeout(() => req.socket.destroy(), 50));
      res.writeHead(200, { 'content-type': 'application/json' }).end(mode === 'illisible' ? '<html>' : JSON.stringify({ data: [{ b64_json: image }] }));
    });
  });
  await new Promise<void>((ok) => serveur.listen(0, '127.0.0.1', ok));
  Object.assign(e, { VISUELS_FOURNISSEUR: 'openai', OPENAI_API_KEY: 'faux', VISUELS_OPENAI_MODELE: 'modele-de-test', OPENAI_BASE_URL: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}` });
});
afterAll(async () => {
  for (const k of ['VISUELS_FOURNISSEUR', 'OPENAI_API_KEY', 'VISUELS_OPENAI_MODELE', 'OPENAI_BASE_URL']) e[k] = avant[k];
  await file.close();
  serveur.closeAllConnections();
  await new Promise((ok) => serveur.close(ok));
});
let equipe: string;
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table visuel_generations cascade`);
  await file.obliterate({ force: true });
  equipe = (await staffAgent('redaction@wisal.ma', 'editor')).id;
  await setSetting(db, 'visuels.budget', { plafondMensuel: 100, devise: 'USD', coutParImage: { factice: 1, sdcpp: 1, openai: 1 } }, equipe);
  appels = 0;
  mode = 'ok';
});
afterEach(async () => {
  await worker?.arreter();
  worker = undefined;
});
const demander = (planifier: (id: string) => Promise<void> = async () => undefined) => lancerGeneration(db, equipe, { modele: 'accueil', format: '16:9', variantes: 1 }, undefined, planifier);
const consomme = async () => (await budgetDuMois(db)).consomme;
const statut = async (id: string) => (await db.select().from(visuelGenerations).where(eq(visuelGenerations.id, id)))[0]!.statut;

describe('dépense comptée quoi qu’il arrive', () => {
  it.each(['illisible', 'coupe'] as const)('réponse %s aux deux essais : deux images comptées, échec', async (m) => {
    mode = m;
    const g = await demander();
    expect(await executerGeneration(db, g.id)).toBe('echec');
    expect([appels, await consomme()]).toEqual([2, 2]);
  });

  it('même génération exécutée deux fois en même temps : un seul résultat, chaque appel compté', async () => {
    const g = await demander();
    const r = await Promise.all([executerGeneration(db, g.id), executerGeneration(db, g.id)]);
    expect(r.filter((x) => x === 'proposee')).toHaveLength(1);
    expect(await statut(g.id)).toBe('proposee');
    expect(await consomme()).toBe(appels);
  });

  it('worker tué pendant l’appel, puis relancé : deuxième essai compté, jamais de troisième', async () => {
    const demarrer = () => (worker = lancer('src/worker.ts', { REDIS_URL: url, VISUELS_FOURNISSEUR: 'openai', OPENAI_API_KEY: 'faux', VISUELS_OPENAI_MODELE: 'modele-de-test', OPENAI_BASE_URL: String(e.OPENAI_BASE_URL) }));
    mode = 'muet';
    const g = await demander(async (id) => void (await file.add('generer', { generationId: id }, { jobId: `visuel-${id}`, attempts: 1 })));
    demarrer();
    await jusqua('appel en cours', () => appels === 1, 60_000);
    await worker!.arreter();
    expect([await statut(g.id), await consomme()]).toEqual(['en_cours', 1]);
    // Verrou de la tâche (15 minutes) : échu tout de suite
    const r = new Redis(url);
    expect(await r.del(`bull:visuels:visuel-${g.id}:lock`)).toBe(1);
    r.disconnect();
    mode = 'ok';
    demarrer();
    await jusqua('génération finie', async () => ['proposee', 'echec'].includes(await statut(g.id)), 120_000);
    expect([await statut(g.id), appels, await consomme()]).toEqual(['proposee', 2, 2]);
  }, 200_000);
});
