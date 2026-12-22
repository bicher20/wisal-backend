import 'dotenv/config';
import { z } from 'zod';

import { envSchema } from './env.schema.js';

/**
 * Variables d'environnement validées au démarrage (schéma : ./env.schema.ts).
 * Une variable manquante ou invalide arrête le processus immédiatement.
 */
const schema = envSchema;

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Le logger dépend de cette config : sortie brute volontaire.
  process.stderr.write(`Configuration invalide :\n${z.prettifyError(parsed.error)}\n`);
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
