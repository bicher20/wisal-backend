/**
 * Publication automatique et idempotente du modèle d'autorisation OpenFGA (authz/model.json).
 *
 * Appelée au démarrage de l'API et du worker en production (dépôt wisal-deploy, dokploy/docker-compose.yml, script
 * scripts/authz-sync.ts) : plus aucune étape manuelle « authz:bootstrap + recopier OPENFGA_MODEL_ID ».
 * - Store : OPENFGA_STORE_ID s'il est fourni, sinon le store nommé « wisal » (créé s'il n'existe pas ;
 *   refus s'il en existe plusieurs, pour ne jamais choisir au hasard).
 * - Modèle : si le dernier modèle du store a le même contenu que authz/model.json, on le réutilise ;
 *   sinon on publie une nouvelle version (OpenFGA garde l'historique : un retour arrière du code republie
 *   simplement l'ancien contenu comme nouvelle version).
 * Ce module ne lit pas la configuration de l'application (config/env) : il est utilisable avant son chargement.
 */
import { CredentialsMethod, OpenFgaClient } from '@openfga/sdk';

export type ModelSyncOptions = {
  apiUrl: string;
  token?: string;
  storeId?: string;
  storeName?: string;
  // Modèle au format JSON de l'API OpenFGA (sortie de `fga model transform`)
  model: Record<string, unknown>;
};

export type ModelSyncResult = {
  storeId: string;
  modelId: string;
  storeCreated: boolean;
  modelWritten: boolean;
};

/** Identifiants OpenFGA : ULID (26 caractères Crockford base 32). */
export const OPENFGA_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Retire les valeurs vides que le serveur peut ajouter ou omettre (métadonnées, listes vides). */
function nettoyer(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(nettoyer);
  if (v && typeof v === 'object') {
    const sortie: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const n = nettoyer((v as Record<string, unknown>)[k]);
      const vide =
        n === undefined || n === null || n === '' ||
        (Array.isArray(n) && n.length === 0) ||
        (typeof n === 'object' && !Array.isArray(n) && Object.keys(n as object).length === 0);
      if (!vide) sortie[k] = n;
    }
    return sortie;
  }
  return v;
}

/** Empreinte de contenu d'un modèle : seules les parties qui définissent les droits comptent. */
export function modelSignature(m: Record<string, unknown>): string {
  return JSON.stringify(
    nettoyer({ schema_version: m.schema_version, type_definitions: m.type_definitions, conditions: m.conditions }),
  );
}

async function storesNamed(racine: OpenFgaClient, nom: string): Promise<string[]> {
  const ids: string[] = [];
  let suite: string | undefined;
  do {
    const page = await racine.listStores({ pageSize: 100, ...(suite ? { continuationToken: suite } : {}) });
    for (const s of page.stores ?? []) if (s.name === nom) ids.push(s.id);
    suite = page.continuation_token || undefined;
  } while (suite);
  return ids;
}

export async function syncAuthorizationModel(opts: ModelSyncOptions): Promise<ModelSyncResult> {
  const auth = opts.token
    ? { credentials: { method: CredentialsMethod.ApiToken as const, config: { token: opts.token } } }
    : {};
  const nom = opts.storeName ?? 'wisal';
  let storeId = opts.storeId;
  let storeCreated = false;

  if (!storeId) {
    const racine = new OpenFgaClient({ apiUrl: opts.apiUrl, ...auth });
    const trouves = await storesNamed(racine, nom);
    if (trouves.length > 1) {
      throw new Error(`Plusieurs stores OpenFGA nommés « ${nom} » : renseigner OPENFGA_STORE_ID pour choisir.`);
    }
    if (trouves.length === 1) {
      storeId = trouves[0];
    } else {
      const cree = (await racine.createStore({ name: nom })).id;
      // Démarrages simultanés (API et worker, tech-09) : chacun a pu créer « son » store. Tri déterministe : le plus
      // ancien (identifiant ULID le plus petit) gagne ; le perdant supprime le store vide qu'il vient de créer.
      const memes = (await storesNamed(racine, nom)).sort();
      storeId = memes[0] ?? cree;
      if (storeId !== cree) {
        await racine.deleteStore({ storeId: cree }).catch(() => undefined);
      } else {
        storeCreated = true;
      }
    }
  }

  const client = new OpenFgaClient({ apiUrl: opts.apiUrl, storeId, ...auth });
  let dernier: { id: string } & Record<string, unknown> | undefined;
  try {
    dernier = (await client.readLatestAuthorizationModel()).authorization_model as typeof dernier;
  } catch {
    dernier = undefined; // store sans modèle
  }
  if (dernier?.id && modelSignature(dernier) === modelSignature(opts.model)) {
    return { storeId: storeId!, modelId: dernier.id, storeCreated, modelWritten: false };
  }
  const ecrit = await client.writeAuthorizationModel(opts.model as never);
  return { storeId: storeId!, modelId: ecrit.authorization_model_id, storeCreated, modelWritten: true };
}
