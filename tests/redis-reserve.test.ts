import { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import { redisReserve } from './tools/processus.js';

/** La réserve Redis d'un test est vidée : seulement en local, et seulement si elle est vide ou à nous (controles/B3.md, E6). */
describe('base Redis réservée aux tests', () => {
  it('hôte distant : refusé sans connexion', async () => {
    await expect(redisReserve(11, 'redis://redis.exemple.ma:6379/0')).rejects.toThrow('n’est pas local');
  });

  it('base déjà remplie par quelqu’un d’autre : refusée et intacte ; la nôtre est vidée', async () => {
    const url = await redisReserve(11);
    const c = new Redis(url);
    try {
      await c.flushdb();
      await c.set('bull:emails:1', 'à garder');
      await expect(redisReserve(11)).rejects.toThrow('n’est pas vide');
      expect(await c.get('bull:emails:1')).toBe('à garder');
      await c.flushdb();
      await redisReserve(11);
      await c.set('bull:emails:1', 'à nous');
      await redisReserve(11);
      expect(await c.get('bull:emails:1')).toBeNull();
    } finally {
      await c.flushdb();
      c.disconnect();
    }
  });
});
