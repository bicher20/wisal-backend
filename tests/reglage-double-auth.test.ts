import { beforeEach, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';

beforeEach(resetDb);

it('« double authentification obligatoire » : l’admin sait si elle est exigée ; un client ne reçoit pas ce réglage', async () => {
  const equipe = await staffAgent('amina@wisal.ma', 'super_admin');
  expect((await equipe.get('/api/auth/me')).body.mfaRequired).toBe(true);
  await setSetting(db, 'security.staffMfaRequired', false, equipe.id);
  expect((await equipe.get('/api/auth/me')).body.mfaRequired).toBe(false);
  const client = await registeredAgent();
  expect((await client.get('/api/auth/me')).body).not.toHaveProperty('mfaRequired');
});
