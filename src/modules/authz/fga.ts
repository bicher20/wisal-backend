import {
  ClientWriteRequestOnDuplicateWrites,
  ClientWriteRequestOnMissingDeletes,
  CredentialsMethod,
  OpenFgaClient,
} from '@openfga/sdk';
import { env } from '../../config/env.js';

export type Tuple = { user: string; relation: string; object: string };

let client: OpenFgaClient | undefined;

export function fga(): OpenFgaClient {
  if (!env.OPENFGA_STORE_ID || !env.OPENFGA_MODEL_ID) {
    throw new Error('OPENFGA_STORE_ID et OPENFGA_MODEL_ID sont requis (lancer `npm run authz:bootstrap`).');
  }
  client ??= new OpenFgaClient({
    apiUrl: env.OPENFGA_API_URL,
    storeId: env.OPENFGA_STORE_ID,
    authorizationModelId: env.OPENFGA_MODEL_ID,
    // Clé partagée entre l'API et OpenFGA (OpenFGA n'est jamais exposé sur Internet)
    ...(env.OPENFGA_API_TOKEN
      ? { credentials: { method: CredentialsMethod.ApiToken, config: { token: env.OPENFGA_API_TOKEN } } }
      : {}),
  });
  return client;
}

/** Écriture idempotente : rejouer un message de l'outbox ne provoque pas d'erreur. */
export async function writeTuples(writes: Tuple[], deletes: Tuple[]): Promise<void> {
  if (writes.length === 0 && deletes.length === 0) return;
  await fga().write(
    { writes, deletes },
    {
      conflict: {
        onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
        onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
      },
    },
  );
}

/** Réinitialise le client (tests). */
export function resetFgaClient(): void {
  client = undefined;
}
