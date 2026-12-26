import {
  ClientWriteRequestOnDuplicateWrites,
  ClientWriteRequestOnMissingDeletes,
  CredentialsMethod,
  OpenFgaClient,
  type ClientRequestOpts,
  type UserClientConfigurationParams,
} from '@openfga/sdk';
import { env } from '../../config/env.js';

export type Tuple = { user: string; relation: string; object: string };
export const tupleKey = (t: Tuple) => `${t.user}|${t.relation}|${t.object}`;

let client: OpenFgaClient | undefined;
let writer: OpenFgaClient | undefined;

/**
 * Bornes d'une lecture : quelqu'un attend la réponse. Trois essais (0,6 à 1,2 s d'attente en tout) passent une coupure brève, un 429 ou un 5xx.
 * Un essai dure plus que les 3 s qu'OpenFGA s'accorde. La limite totale couvre aussi un OpenFGA figé et un « Retry-After » long, que le SDK
 * suivrait jusqu'à 30 minutes. Par défaut, le SDK faisait attendre 2 s par contrôle OpenFGA arrêté, et 42 s figé.
 */
const LECTURE = { retryParams: { maxRetry: 2, minWaitInMs: 100 }, essaiMs: 4_000, totalMs: 6_000 };

/** Client des lectures. Dans une requête : `lireFga`, qui ajoute la limite totale. */
export function fga(): OpenFgaClient {
  return (client ??= createClient({ retryParams: LECTURE.retryParams, baseOptions: { timeout: LECTURE.essaiMs } }));
}

/**
 * Lecture bornée dans son ensemble. Au-delà, elle échoue (jamais de réponse par défaut) : à l'appelant d'en faire un 503.
 * `options` est à passer à l'appel du SDK : son signal, transmis à la requête HTTP, arrête aussi l'essai en cours.
 */
export async function lireFga<T>(lecture: (client: OpenFgaClient, options: ClientRequestOpts) => Promise<T>): Promise<T> {
  const arret = new AbortController();
  let minuterie: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_resolve, reject) => {
    minuterie = setTimeout(() => {
      reject(new Error(`OpenFGA : pas de réponse en ${LECTURE.totalMs} ms`));
      arret.abort();
    }, LECTURE.totalMs);
  });
  const options: ClientRequestOpts & { signal: AbortSignal } = { signal: arret.signal };
  try {
    return await Promise.race([lecture(fga(), options), limite]);
  } finally {
    clearTimeout(minuterie);
  }
}

/**
 * Client de l'outbox : un seul essai borné, la reprise est faite par l'outbox. Avec les reprises du SDK, une panne coûtait
 * plus de deux secondes par message et une écriture abandonnée pouvait encore partir après un message plus récent.
 */
function fgaWriter(): OpenFgaClient {
  return (writer ??= createClient({ retryParams: { maxRetry: 0 }, baseOptions: { timeout: 10_000 } }));
}

function createClient(options: Pick<UserClientConfigurationParams, 'retryParams' | 'baseOptions'> = {}): OpenFgaClient {
  if (!env.OPENFGA_STORE_ID || !env.OPENFGA_MODEL_ID) {
    throw new Error('OPENFGA_STORE_ID et OPENFGA_MODEL_ID sont requis (lancer `npm run authz:bootstrap`).');
  }
  return new OpenFgaClient({
    ...options,
    apiUrl: env.OPENFGA_API_URL,
    storeId: env.OPENFGA_STORE_ID,
    authorizationModelId: env.OPENFGA_MODEL_ID,
    // Clé partagée entre l'API et OpenFGA (OpenFGA n'est jamais exposé sur Internet)
    ...(env.OPENFGA_API_TOKEN
      ? { credentials: { method: CredentialsMethod.ApiToken, config: { token: env.OPENFGA_API_TOKEN } } }
      : {}),
  });
}

/**
 * Normalise un changement de droits : doublons retirés, et un tuple à la fois retiré et ajouté (ex. lead réattribué à la
 * même personne) n'est qu'ajouté — OpenFGA refuse sinon la requête entière (« cannot_allow_duplicate_tuples_in_one_request »)
 * et le message d'outbox restait bloqué en reprise (constaté pendant les correctifs du 19/12).
 */
export function normalizeTuples(writes: Tuple[], deletes: Tuple[]): { writes: Tuple[]; deletes: Tuple[] } {
  const uniq = (list: Tuple[]) => [...new Map(list.map((t) => [tupleKey(t), t])).values()];
  const w = uniq(writes);
  const written = new Set(w.map(tupleKey));
  return { writes: w, deletes: uniq(deletes).filter((t) => !written.has(tupleKey(t))) };
}

/** Nombre de droits accepté par OpenFGA dans une requête. */
export const MAX_TUPLES = 100;
export const lots = <T>(liste: T[]): T[][] => Array.from({ length: Math.ceil(liste.length / MAX_TUPLES) }, (_, i) => liste.slice(i * MAX_TUPLES, (i + 1) * MAX_TUPLES));

/** Écriture idempotente : rejouer un message de l'outbox ne provoque pas d'erreur. */
export async function writeTuples(rawWrites: Tuple[], rawDeletes: Tuple[]): Promise<void> {
  const { writes, deletes } = normalizeTuples(rawWrites, rawDeletes);
  if (writes.length === 0 && deletes.length === 0) return;
  // Trop gros pour une seule requête (ancien message d'outbox) : les retraits d'abord, puis les octrois
  if (writes.length + deletes.length > MAX_TUPLES) {
    for (const lot of lots(deletes)) await ecrire([], lot);
    for (const lot of lots(writes)) await ecrire(lot, []);
    return;
  }
  await ecrire(writes, deletes);
}

async function ecrire(writes: Tuple[], deletes: Tuple[]): Promise<void> {
  await fgaWriter().write(
    { writes, deletes },
    {
      conflict: {
        onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
        onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
      },
    },
  );
}

/**
 * Santé : le magasin de Wisal est lisible avec la clé de l'API. Contrairement à `/healthz`, voit aussi une clé refusée ou un magasin
 * absent. Lecture directe : le client du SDK réessaierait au-delà du délai.
 */
export async function magasinLisible(ms: number): Promise<boolean> {
  if (!env.OPENFGA_STORE_ID) return false;
  const res = await fetch(`${env.OPENFGA_API_URL.replace(/\/+$/, '')}/stores/${encodeURIComponent(env.OPENFGA_STORE_ID)}`, {
    headers: env.OPENFGA_API_TOKEN ? { Authorization: `Bearer ${env.OPENFGA_API_TOKEN}` } : {},
    signal: AbortSignal.timeout(ms),
  });
  await res.body?.cancel();
  return res.ok;
}

/** Réinitialise le client (tests). */
export function resetFgaClient(): void {
  client = undefined;
  writer = undefined;
}
