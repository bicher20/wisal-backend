import { Router } from 'express';
import { db } from '../../db/client.js';
import { publicSiteInfo } from './site.service.js';

/** Public : identité de l'éditeur, contact et boutons WhatsApp (mis en cache par le site, revalidé après un réglage). */
export const siteRouter = Router();

siteRouter.get('/info', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await publicSiteInfo(db));
});
