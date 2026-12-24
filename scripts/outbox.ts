/**
 * Droits d'accès non appliqués : échecs définitifs de l'outbox (docs/00-decisions.md, 23/12/2026).
 *
 *   npx tsx scripts/outbox.ts lister
 *   npx tsx scripts/outbox.ts rejouer <numéro> --par <e-mail>
 *   npx tsx scripts/outbox.ts acquitter <numéro> --par <e-mail> --motif "<raison>"
 *   en production : node dist/scripts/outbox.js … (terminal du service API dans Dokploy)
 *
 * --par : compte de l'équipe responsable de l'action (journal d'audit). Rejouer est sans danger, même longtemps après : un
 * droit changé depuis n'est pas touché. Acquitter classe l'échec sans l'appliquer ; refusé si un accès à retirer est
 * toujours ouvert.
 */
import { and, eq } from 'drizzle-orm';
import { db, pool } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { acquitter, listerEchecs, rejouer } from '../src/modules/outbox/outbox.service.js';
import { AppError } from '../src/shared/utils/AppError.js';

const [action, numero] = process.argv.slice(2);
const option = (nom: string) => {
  const i = process.argv.indexOf(`--${nom}`);
  return i > -1 ? process.argv[i + 1]?.trim() : undefined;
};
const USAGE = 'Usage : outbox lister | rejouer <numéro> --par <e-mail> | acquitter <numéro> --par <e-mail> --motif "<raison>"';
// eslint-disable-next-line no-console -- sortie du script, lue dans le terminal
const dire = (texte: string) => console.log(texte);

async function membre(): Promise<string> {
  const email = option('par')?.toLowerCase();
  const [u] = email ? await db.select({ id: users.id }).from(users).where(and(eq(users.email, email), eq(users.kind, 'staff'), eq(users.status, 'active'))) : [];
  if (!u) throw new AppError(400, 'UNKNOWN_STAFF', '--par : e-mail d’un compte actif de l’équipe attendu.');
  return u.id;
}

async function main() {
  if (action === 'lister') {
    const echecs = await listerEchecs(db);
    for (const e of echecs) dire(JSON.stringify({ numero: e.id, gravite: e.gravite, cree: e.createdAt, essais: e.attempts, erreur: e.lastError, contenu: e.payload }));
    dire(`${echecs.length} échec(s) à traiter`);
    return;
  }
  const id = Number(numero);
  if ((action !== 'rejouer' && action !== 'acquitter') || !Number.isSafeInteger(id) || id <= 0) throw new AppError(400, 'USAGE', USAGE);
  const actorId = await membre();
  if (action === 'rejouer') {
    await rejouer(db, id, actorId);
    dire(`Message ${id} remis en attente : le worker l'applique dans les secondes qui suivent.`);
    return;
  }
  const motif = option('motif');
  if (!motif) throw new AppError(400, 'USAGE', USAGE);
  await acquitter(db, id, { actorId, motif });
  dire(`Message ${id} acquitté.`);
}

try {
  await main();
} catch (err) {
  process.stderr.write(`outbox : ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
