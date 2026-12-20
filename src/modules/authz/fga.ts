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
/**
 * Normalise un changement de droits : doublons retirés, et un tuple à la fois retiré et ajouté (ex. lead réattribué à la
 * même personne) n'est qu'ajouté — OpenFGA refuse sinon la requête entière (« cannot_allow_duplicate_tuples_in_one_request »)
 * et le message d'outbox restait bloqué en reprise (constaté pendant les correctifs du 19/12).
 */
export function normalizeTuples(writes: Tuple[], deletes: Tuple[]): { writes: Tuple[]; deletes: Tuple[] } {
  const key = (t: Tuple) => `${t.user}|${t.relation}|${t.object}`;
  const uniq = (list: Tuple[]) => [...new Map(list.map((t) => [key(t), t])).values()];
  const w = uniq(writes);
  const written = new Set(w.map(key));
  return { writes: w, deletes: uniq(deletes).filter((t) => !written.has(key(t))) };
}

export async function writeTuples(rawWrites: Tuple[], rawDeletes: Tuple[]): Promise<void> {
  const { writes, deletes } = normalizeTuples(rawWrites, rawDeletes);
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
