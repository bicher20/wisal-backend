import { pino } from 'pino';
import { env, isProd, isTest } from '../../config/env.js';

export const logger = pino({
  level: isTest ? 'silent' : isProd ? 'info' : 'debug',
  base: { service: 'wisal-backend', env: env.NODE_ENV },
  // Jamais de secrets ni de mots de passe dans les logs
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.code',
      '*.token',
    ],
    censor: '[masqué]',
  },
  ...(isProd || isTest ? {} : { transport: { target: 'pino-pretty', options: { colorize: true } } }),
});
