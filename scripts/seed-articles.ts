/**
 * Installe les articles rédigés pour le site (Actualités et guides), avec leurs photos sous licence libre. Relançable : un article déjà présent n'est
 * jamais modifié. Option --brouillon : à relire dans l'admin avant publication.
 *   npm run seed:articles                    (développement)
 *   node dist/scripts/seed-articles.js       (conteneur api, après la création du super admin)
 */
import { db, pool } from '../src/db/client.js';
import { seedArticles } from '../src/modules/media/redaction/seed.js';
import { fermerProducteur } from '../src/shared/jobs/queues.js';
import { closeSiteQueue } from '../src/shared/revalidate.js';

const publish = !process.argv.includes('--brouillon');
const r = await seedArticles(db, { publish });
process.stdout.write(`Articles créés ${publish ? 'et publiés' : 'en brouillon'} : ${r.created.join(', ') || 'aucun'}\nDéjà présents (inchangés) : ${r.skipped.join(', ') || 'aucun'}\nSEED_ARTICLES_OK\n`);
await closeSiteQueue(); // file de revalidation du site
fermerProducteur(); // sans quoi la connexion à Redis reste ouverte et la commande ne se termine jamais
await pool.end();
