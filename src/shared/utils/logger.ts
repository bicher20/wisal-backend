import { pino } from 'pino';
import { env, isProd, isTest } from '../../config/env.js';

/** Champs jamais écrits en clair dans les journaux (secrets, jetons, mots de passe). */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.code',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  '*.credential',
];

export const logger = pino({
  level: isTest ? 'silent' : isProd ? 'info' : 'debug',
  base: { service: 'wisal-backend', env: env.NODE_ENV },
  redact: { paths: REDACT_PATHS, censor: '[masqué]' },
  ...(isProd || isTest ? {} : { transport: { target: 'pino-pretty', options: { colorize: true } } }),
});
