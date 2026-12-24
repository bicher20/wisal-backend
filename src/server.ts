import { env } from './config/env.js';
import { createApp } from './app.js';
import { db, pool } from './db/client.js';
import { startCacheRefresh } from './modules/taxonomy/taxonomy.service.js';
import { closeQueues, fermerProducteur } from './shared/jobs/queues.js';
import { closeLeadsQueue } from './modules/leads/leads.jobs.js';
import { closeVisuelsQueue } from './modules/visuels/visuels.jobs.js';
import { redis } from './shared/jobs/redis.js';
import { closeSiteQueue } from './shared/revalidate.js';
import { logger } from './shared/utils/logger.js';

const server = createApp().listen(env.PORT, () => {
  logger.info(`API Wisal démarrée sur le port ${env.PORT}`);
});
// Catégories gérées dans l'admin : cache des codes actifs (validation et listes /meta)
startCacheRefresh(db);

// Arrêt propre : on termine les requêtes en cours avant de fermer les connexions
function shutdown(signal: string) {
  logger.info({ signal }, 'Arrêt en cours');
  server.close(async () => {
    await Promise.allSettled([closeQueues(), closeLeadsQueue(), closeVisuelsQueue(), closeSiteQueue(), pool.end(), redis.quit()]);
    fermerProducteur();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 15_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
