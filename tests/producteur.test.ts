import { Redis } from 'ioredis';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { borner, fermerProducteur, FileIndisponible, FileProductrice } from '../src/shared/jobs/producteur.js';
import { mandataireRedis, redisReserve, type Mandataire } from './tools/processus.js';

/** Coupe-circuit des mises en file : il ne réagit qu'à une vraie panne de Redis (controles/B3.md, E3). */
let proxy: Mandataire;
const origine = env.REDIS_URL;
beforeAll(async () => {
  proxy = await mandataireRedis(await redisReserve(12));
  (env as { REDIS_URL: string }).REDIS_URL = proxy.url;
  fermerProducteur();
  return async () => {
    (env as { REDIS_URL: string }).REDIS_URL = origine;
    fermerProducteur();
    await proxy.fermer();
  };
});
afterEach(() => proxy.retablir());

describe('coupe-circuit des mises en file', () => {
  it('erreur propre à une tâche : rendue telle quelle, les mises en file suivantes passent', async () => {
    const file = new FileProductrice('essai', {});
    await expect(borner(() => Promise.reject(new Error('argument invalide')))).rejects.toThrow('argument invalide');
    // Refusée par BullMQ, puis par Redis lui-même
    const err = await file.ajouter('t', {}, { jobId: '123' }).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(FileIndisponible);
    const direct = new Redis(proxy.url);
    await direct.set('chaine', 'x');
    await expect(borner(() => direct.hset('chaine', { a: 1 }))).rejects.toThrow('WRONGTYPE');
    direct.disconnect();
    await file.ajouter('t', {});
    expect(await file.get().getWaitingCount()).toBe(1);
    await file.fermer();
  });

  it('Redis arrêté ou figé : `FileIndisponible`, puis refus immédiat', async () => {
    for (const panne of [() => proxy.couper(), async () => proxy.figer()]) {
      expect(await borner(async () => 1)).toBe(1);
      const file = new FileProductrice('essai-panne', {});
      await panne();
      await expect(file.ajouter('t', {})).rejects.toBeInstanceOf(FileIndisponible);
      const debut = Date.now();
      await expect(borner(async () => 1)).rejects.toBeInstanceOf(FileIndisponible);
      expect(Date.now() - debut).toBeLessThan(100);
      await proxy.retablir();
      fermerProducteur();
      await new Promise((r) => setTimeout(r, 5100)); // fin de la coupure
    }
  });
});
