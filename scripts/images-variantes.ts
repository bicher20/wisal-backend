/**
 * Variantes de largeur des photos déjà stockées (L-IMG-VARIANTES, docs/00-decisions.md du 22/12/2026).
 * Lancé à la demande uniquement : aucune tâche planifiée ne l'appelle.
 *
 *   npx tsx scripts/images-variantes.ts                        simulation : compte et encode sans rien écrire
 *   npx tsx scripts/images-variantes.ts --appliquer            écrit les variantes manquantes et renseigne `variants`
 *   npx tsx scripts/images-variantes.ts --appliquer --max 200  au plus 200 photos par catégorie (passages progressifs)
 *   en production : node dist/scripts/images-variantes.js --appliquer (terminal du service API dans Dokploy)
 *
 * Idempotent : une photo déjà traitée (colonne `variants` renseignée) n'est jamais retraitée ; relancer ne change rien.
 * Compter ~1 à 2 s de calcul par photo (un cœur). Faire une sauvegarde (wisal-sauvegarde) avant le premier passage.
 */
import { env } from '../src/config/env.js';
import { db, pool } from '../src/db/client.js';
import { repriseVariantes } from '../src/modules/uploads/variantes.reprise.js';
import { LocalStorageDriver } from '../src/shared/storage/storage.js';

const apply = process.argv.includes('--appliquer');
const i = process.argv.indexOf('--max');
const limit = i > 0 ? Number(process.argv[i + 1]) : undefined;
const report = await repriseVariantes(db, new LocalStorageDriver(env.STORAGE_LOCAL_ROOT), { apply, limit: limit && limit > 0 ? limit : undefined });
// eslint-disable-next-line no-console -- rapport du script, lu dans le terminal
console.log(JSON.stringify({ mode: apply ? 'appliqué' : 'simulation', ...report }, null, 2));
await pool.end();
