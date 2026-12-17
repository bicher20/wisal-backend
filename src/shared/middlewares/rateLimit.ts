import { ipKeyGenerator, rateLimit, type Options } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { isTest } from '../../config/env.js';
import { redis } from '../jobs/redis.js';

function store(prefix: string): Options['store'] | undefined {
  if (isTest) return undefined; // mémoire en test
  return new RedisStore({
    prefix: `rl:${prefix}:`,
    sendCommand: (command: string, ...args: string[]) =>
      redis.call(command, ...args) as Promise<RedisReply>,
  });
}

const message = { code: 'TOO_MANY_REQUESTS', message: 'Trop de tentatives. Réessayez plus tard.' };

/** Limite globale sur toute l'API. */
export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('global'),
});

/** Limite renforcée : connexion, inscription, OTP, mot de passe oublié. Clé = IP + email. */
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: isTest ? 1000 : 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message,
  store: store('auth'),
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
    return `${ipKeyGenerator(req.ip ?? '')}|${email}`;
  },
});
