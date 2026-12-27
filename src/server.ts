import type { ServerResponse } from 'node:http';
import { env } from './config/env.js';
import { createApp } from './app.js';
import { bornerRequetes, db, pool } from './db/client.js';
import { startCacheRefresh } from './modules/taxonomy/taxonomy.service.js';
import { closeQueues, fermerProducteur } from './shared/jobs/queues.js';
import { closeLeadsQueue } from './modules/leads/leads.jobs.js';
import { logCmiState } from './modules/payments/cmi.js';
import { closeVisuelsQueue } from './modules/visuels/visuels.jobs.js';
import { redis } from './shared/jobs/redis.js';
import { closeSiteQueue } from './shared/revalidate.js';
import { logger } from './shared/utils/logger.js';

bornerRequetes();

const pret = (err?: Error) => {
  // Express 5 remet ici l'échec d'écoute (port pris, HOST inconnu) au lieu de l'émettre
  if (err) throw err;
  logCmiState();
  logger.info(`API Wisal démarrée sur ${env.HOST ? `${env.HOST}, ` : ''}le port ${env.PORT}`);
};
const server = env.HOST ? createApp().listen(env.PORT, env.HOST, pret) : createApp().listen(env.PORT, pret);
// Traefik garde une connexion inactive 90 s et y renvoie ensuite une requête ; Node la fermait après 5 s. Un envoi parti à cet instant
// recevait une erreur 502, jamais rejouée (seules les lectures le sont). L'API ferme donc toujours après le proxy.
server.keepAliveTimeout = 95_000;
// Catégories gérées dans l'admin : cache des codes actifs (validation et listes /meta)
startCacheRefresh(db);

// Réponses en cours : à l'arrêt, chacune annonce la fermeture de sa connexion
const enCours = new Set<ServerResponse>();
let arret = false;
server.prependListener('request', (_req, res: ServerResponse) => {
  if (arret) res.setHeader('Connection', 'close');
  enCours.add(res);
  res.once('close', () => enCours.delete(res));
});

/**
 * Arrêt propre : on termine les requêtes en cours avant de fermer les connexions. Traefik, le site et l'admin gardent les leurs ouvertes et y
 * enchaînent les requêtes : sans `Connection: close`, elles n'étaient jamais libres, l'arrêt durait quinze secondes puis coupait des écritures.
 */
function shutdown(signal: string) {
  if (arret) return;
  arret = true;
  logger.info({ signal }, 'Arrêt en cours');
  for (const res of enCours) if (!res.headersSent) res.setHeader('Connection', 'close');
  // Réponse déjà commencée au signal (téléchargement) : sa connexion est fermée une fois libre
  setInterval(() => server.closeIdleConnections(), 200).unref();
  server.close(async () => {
    await Promise.allSettled([closeQueues(), closeLeadsQueue(), closeVisuelsQueue(), closeSiteQueue(), pool.end(), redis.quit()]);
    fermerProducteur();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 15_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
