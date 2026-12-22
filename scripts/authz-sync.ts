/**
 * Publie le modèle d'autorisation s'il a changé et affiche les identifiants à utiliser, sous forme de lignes
 * « export OPENFGA_STORE_ID=… » / « export OPENFGA_MODEL_ID=… » (seule sortie standard ; le journal va sur stderr).
 *
 * Production (dépôt wisal-deploy, dokploy/docker-compose.yml) : l'API et le worker démarrent par
 *   eval "$(node dist/scripts/authz-sync.js)" && … && exec node dist/src/server.js
 * Idempotent : sans changement de authz/model.json, rien n'est écrit.
 * Variables lues : OPENFGA_API_URL, OPENFGA_API_TOKEN, OPENFGA_STORE_ID (facultatif), OPENFGA_STORE_NAME (défaut wisal).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { OPENFGA_ID, syncAuthorizationModel } from '../src/modules/authz/model-sync.js';

const apiUrl = process.env.OPENFGA_API_URL;
if (!apiUrl) {
  process.stderr.write('authz-sync : OPENFGA_API_URL manquant\n');
  process.exit(1);
}
const storeIdEnv = process.env.OPENFGA_STORE_ID?.trim() || undefined;
if (storeIdEnv && !OPENFGA_ID.test(storeIdEnv)) {
  process.stderr.write('authz-sync : OPENFGA_STORE_ID invalide (identifiant de 26 caractères attendu)\n');
  process.exit(1);
}

try {
  const model = JSON.parse(await readFile(path.resolve('authz/model.json'), 'utf8')) as Record<string, unknown>;
  const r = await syncAuthorizationModel({
    apiUrl,
    token: process.env.OPENFGA_API_TOKEN || undefined,
    storeId: storeIdEnv,
    storeName: process.env.OPENFGA_STORE_NAME || 'wisal',
    model,
  });
  if (!OPENFGA_ID.test(r.storeId) || !OPENFGA_ID.test(r.modelId)) throw new Error('identifiant OpenFGA inattendu');
  process.stderr.write(
    `authz-sync : store ${r.storeId}${r.storeCreated ? ' (créé)' : ''}, modèle ${r.modelId}` +
      `${r.modelWritten ? ' (nouvelle version publiée)' : ' (inchangé)'}\n`,
  );
  process.stdout.write(`export OPENFGA_STORE_ID=${r.storeId}\nexport OPENFGA_MODEL_ID=${r.modelId}\n`);
} catch (e) {
  process.stderr.write(`authz-sync : échec de la publication du modèle OpenFGA : ${(e as Error).message}\n`);
  process.exit(1);
}
