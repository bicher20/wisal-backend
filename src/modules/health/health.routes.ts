import { Router, type Response } from 'express';
import { checkHealth, type HealthOptions, type HealthReport } from './health.service.js';

function send(res: Response, report: HealthReport) {
  // Jamais mis en cache (Traefik, navigateur) : chaque sonde doit voir l'état du moment
  res.set('Cache-Control', 'no-store');
  res.status(report.ok ? 200 : 503).json({ status: report.ok ? 'ok' : 'degraded', checks: report.checks });
}

/** Routes de santé ; `opts` permet aux tests d'injecter des sondes bouchonnées et des seuils. */
export function createHealthRouter(opts: HealthOptions = {}) {
  const router = Router();

  /** Vivant : le processus répond (sonde de vie Docker). Ne vérifie volontairement aucune dépendance. */
  router.get('/live', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ status: 'ok' });
  });

  /** Base et Redis joignables (doctor, vérification manuelle) : 200 ou 503. */
  router.get('/', async (_req, res) => {
    send(res, await checkHealth(false, opts));
  });

  /** Prêt : base, Redis et outbox OpenFGA à jour (supervision Gatus) : 200 ou 503. */
  router.get('/ready', async (_req, res) => {
    send(res, await checkHealth(true, opts));
  });

  return router;
}

export const healthRouter = createHealthRouter();
