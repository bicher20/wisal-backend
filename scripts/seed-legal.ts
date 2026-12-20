/**
 * Amorce les textes légaux (FR + AR : mentions légales, confidentialité, CGU, cookies, CGV) dans le CMS.
 * Par défaut (J0, guide docs/09 §9) : PUBLIÉS en version provisoire, avec le bandeau « Version provisoire — en cours de
 * validation juridique » (décision du 19/12/2026) ; l'équipe retire le bandeau dans l'admin après validation du conseil.
 * Option --brouillon : projets non publiés (bandeau « projet préliminaire »), publication ensuite depuis l'admin.
 * Sans effet sur les pages déjà présentes. À lancer une fois par environnement :
 *   npm run seed:legal                       (développement)
 *   node dist/scripts/seed-legal.js          (conteneur api en production)
 */
import { db, pool } from '../src/db/client.js';
import { seedLegalDrafts } from '../src/modules/cms/legal/seed.js';
import { closeSiteQueue } from '../src/shared/revalidate.js';

const publish = !process.argv.includes('--brouillon');
const r = await seedLegalDrafts(db, { publish });
process.stdout.write(
  `Textes légaux créés ${publish ? 'et publiés (version provisoire, en cours de validation juridique)' : 'en brouillon'} : ${r.created.length ? r.created.join(', ') : 'aucun'}\nDéjà présents (inchangés) : ${r.skipped.length ? r.skipped.join(', ') : 'aucun'}\nSEED_LEGAL_OK\n`,
);
await closeSiteQueue(); // file de revalidation du site éventuellement ouverte
await pool.end();
