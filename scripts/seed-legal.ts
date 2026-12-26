/**
 * Amorce les textes légaux DÉFINITIFS (v1 du 21/12/2026, FR + AR : mentions légales, confidentialité, CGU, cookies, CGV)
 * dans le CMS, publiés et sans bandeau. Met aussi à niveau les pages encore marquées « version provisoire » ou « projet
 * préliminaire » (ancienne version gardée dans l'historique de la page). Les pages déjà validées ou corrigées dans
 * l'admin ne sont jamais modifiées. Option --brouillon : pages absentes créées en brouillon.
 * À lancer une fois par environnement (et après la mise à jour du 21/12/2026) :
 *   npm run seed:legal                       (développement)
 *   node dist/scripts/seed-legal.js          (conteneur api en production)
 */
import { db, pool } from '../src/db/client.js';
import { seedLegalDrafts } from '../src/modules/cms/legal/seed.js';
import { fermerProducteur } from '../src/shared/jobs/queues.js';
import { closeSiteQueue } from '../src/shared/revalidate.js';

const publish = !process.argv.includes('--brouillon');
const r = await seedLegalDrafts(db, { publish });
const list = (x: string[]) => (x.length ? x.join(', ') : 'aucun');
process.stdout.write(
  `Textes légaux créés ${publish ? 'et publiés' : 'en brouillon'} : ${list(r.created)}\nMis à niveau (version provisoire → version définitive) : ${list(r.upgraded)}\nDéjà validés ou modifiés dans l'admin (inchangés) : ${list(r.skipped)}\nSEED_LEGAL_OK\n`,
);
await closeSiteQueue(); // file de revalidation du site éventuellement ouverte
fermerProducteur(); // sans quoi la connexion à Redis reste ouverte et la commande ne se termine jamais
await pool.end();
