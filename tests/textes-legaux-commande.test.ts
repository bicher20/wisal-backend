import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { resetDb } from './helpers.js';

/** `seed-legal` publie des pages, donc prévient le site par une file Redis : la connexion laissée ouverte empêchait la commande de finir (RESTAU-4). */
it('la commande des textes légaux se termine seule, au premier passage comme au second', async () => {
  await resetDb();
  const lancer = () => promisify(execFile)('npx', ['tsx', 'scripts/seed-legal.ts'], { env: { ...process.env, NODE_ENV: 'development', SITE_REVALIDATE_URL: 'http://127.0.0.1:9/api/revalidate', REVALIDATE_TOKEN: 'essai-revalidation-essai-revalidation-1' }, timeout: 40_000 });
  const premier = await lancer();
  expect(premier.stdout).toMatch(/créés et publiés : (?!aucun)/);
  expect(premier.stdout).toContain('SEED_LEGAL_OK');
  expect((await lancer()).stdout).toMatch(/créés et publiés : aucun/);
}, 90_000);
