/**
 * Crée le store OpenFGA et y écrit le modèle d'autorisation (authz/model.json).
 * À lancer une fois par environnement, puis à chaque modification du modèle :
 *   npm run authz:bootstrap            → nouveau store + modèle
 *   npm run authz:bootstrap -- --store <id>  → nouvelle version du modèle dans un store existant
 * Affiche les identifiants à reporter dans .env (OPENFGA_STORE_ID, OPENFGA_MODEL_ID).
 */
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { CredentialsMethod, OpenFgaClient } from '@openfga/sdk';

const apiUrl = process.env.OPENFGA_API_URL ?? 'http://localhost:8080';
const token = process.env.OPENFGA_API_TOKEN;
const auth = token ? { credentials: { method: CredentialsMethod.ApiToken as const, config: { token } } } : {};
const storeArg = process.argv.indexOf('--store');
let storeId = storeArg > -1 ? process.argv[storeArg + 1] : undefined;

const model = JSON.parse(await readFile(path.resolve('authz/model.json'), 'utf8'));
if (!storeId) {
  const store = await new OpenFgaClient({ apiUrl, ...auth }).createStore({ name: 'wisal' });
  storeId = store.id;
}
const res = await new OpenFgaClient({ apiUrl, storeId, ...auth }).writeAuthorizationModel(model);
process.stdout.write(`OPENFGA_STORE_ID=${storeId}\nOPENFGA_MODEL_ID=${res.authorization_model_id}\n`);
