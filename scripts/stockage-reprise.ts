/**
 * Reprise des fichiers existants pour le stockage léger (docs/rubriques/stockage.md).
 *
 *   npx tsx scripts/stockage-reprise.ts              simulation : affiche ce qui serait fait, ne modifie rien
 *   npx tsx scripts/stockage-reprise.ts --appliquer  applique (idempotent : relancer ne change plus rien)
 *   en production : node dist/scripts/stockage-reprise.js --appliquer (terminal du service API dans Dokploy)
 *
 * Faire une sauvegarde (wisal-sauvegarde) avant le premier passage en production.
 */
import path from 'node:path';
import { env } from '../src/config/env.js';
import { db, pool } from '../src/db/client.js';
import { reprise } from '../src/modules/stockage/stockage.reprise.js';

const apply = process.argv.includes('--appliquer');
const report = await reprise(db, { root: path.resolve(env.STORAGE_LOCAL_ROOT), apply });
// eslint-disable-next-line no-console -- rapport du script, lu dans le terminal
console.log(JSON.stringify({ mode: apply ? 'appliqué' : 'simulation', ...report }, null, 2));
await pool.end();
