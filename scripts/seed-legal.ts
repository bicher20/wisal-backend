/**
 * Amorce les projets de textes légaux (FR + AR) dans le CMS, en brouillon.
 * Sans effet sur les pages déjà présentes. À lancer une fois par environnement : npm run seed:legal
 * Les textes restent non publiés jusqu'à validation explicite du client (publication depuis l'admin).
 */
import { db, pool } from '../src/db/client.js';
import { seedLegalDrafts } from '../src/modules/cms/legal/seed.js';
import { closeSiteQueue } from '../src/shared/revalidate.js';

const r = await seedLegalDrafts(db);
process.stdout.write(`Textes légaux créés en brouillon : ${r.created.length ? r.created.join(', ') : 'aucun'}\nDéjà présents (inchangés) : ${r.skipped.length ? r.skipped.join(', ') : 'aucun'}\n`);
await closeSiteQueue(); // file de revalidation du site éventuellement ouverte
await pool.end();
