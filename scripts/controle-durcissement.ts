/**
 * Avant la migration de durcissement (A08-6) : compte les lignes que chaque nouvelle contrainte refuserait. Ne modifie rien
 * (transaction en lecture seule) et n'affiche que des identifiants. Code de sortie 1 s'il reste des lignes fautives : elles se
 * corrigent une à une, à la main (un jour et un mois ont pu être inversés).
 *
 *   npx tsx scripts/controle-durcissement.ts
 *   en production : node dist/scripts/controle-durcissement.js (terminal du service API dans Dokploy)
 */
import { db, pool } from '../src/db/client.js';
import { compterFautives } from '../src/db/durcissement.js';

const rapport = await compterFautives(db);
// eslint-disable-next-line no-console -- rapport du script, lu dans le terminal
console.log(JSON.stringify({ total: rapport.reduce((n, r) => n + r.fautives, 0), regles: rapport }, null, 2));
if (rapport.some((r) => r.fautives)) process.exitCode = 1;
await pool.end();
