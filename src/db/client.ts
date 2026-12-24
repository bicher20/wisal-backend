import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../shared/utils/logger.js';
import * as schema from './schema.js';

// Sans compilation à la volée (JIT) : nos requêtes courtes la payaient sans en profiter. Tri du CRM par délai de réponse, 30 000 demandes :
// 769 ms avec, 186 ms sans ; aucune route plus lente sans elle (mesures du 24/12/2026, docs/00-decisions.md)
export const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10, options: '-c jit=off' });
// Connexion au repos coupée (redémarrage de PostgreSQL, réseau) : le pool la remplace. Sans écouteur, Node arrêterait le processus
pool.on('error', (err) => logger.error({ err }, 'Connexion PostgreSQL au repos coupée'));
// Connexion coupée pendant une transaction ou une requête : le pool ne l'écoute plus à ce moment-là. L'appelant reçoit l'erreur
// de sa requête, le pool retire la connexion ; cet écouteur évite seulement l'arrêt du processus
pool.on('connect', (c) => c.on('error', (err) => logger.error({ err }, 'Connexion PostgreSQL coupée')));
export const db = drizzle(pool, { schema, casing: 'snake_case' });

export type Db = NodePgDatabase<typeof schema>;
/** Transaction ou client : les services acceptent l'un ou l'autre. */
export type DbOrTx = Db | Parameters<Parameters<Db['transaction']>[0]>[0];
