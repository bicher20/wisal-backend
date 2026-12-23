/**
 * Structures : retire les droits restés à d'anciens membres (A03-2, A15-2, docs/00-decisions.md du 23/12/2026).
 * Droit de recruteur supprimé ; annonces publiées pour la structure remises à son responsable. Aucune donnée supprimée.
 * `transferees` : annonces remises (ou qui le seraient). `aDecider` : cas douteux (cession, personne qui possède une autre
 * structure, structure sans responsable actif), jamais modifiés, à trancher par l'équipe. À lire avant `--appliquer`.
 *
 *   npx tsx scripts/structures-reprise.ts                simulation : liste chaque annonce sans rien écrire
 *   npx tsx scripts/structures-reprise.ts --appliquer    corrige (les droits OpenFGA suivent par l'outbox du worker)
 *   en production : node dist/scripts/structures-reprise.js --appliquer (terminal du service API dans Dokploy)
 *
 * À lancer une fois après la mise en ligne de l'API. Idempotent : relancer ne change rien.
 */
import { db, pool } from '../src/db/client.js';
import { repairDepartedMembers } from '../src/modules/organizations/organizations.members.js';

const apply = process.argv.includes('--appliquer');
const report = await repairDepartedMembers(db, { apply });
// eslint-disable-next-line no-console -- rapport du script, lu dans le terminal
console.log(JSON.stringify({ mode: apply ? 'appliqué' : 'simulation', ...report }, null, 2));
await pool.end();
