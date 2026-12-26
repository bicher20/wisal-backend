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
pool.on('connect', (c) => {
  c.on('error', (err) => logger.error({ err }, 'Connexion PostgreSQL coupée'));
  fermerSiFigee(c);
});

/**
 * Délai dépassé sans réponse : la requête occupe toujours la connexion. Fermée tout de suite : l'annulation de la transaction n'attend
 * pas un second délai, et le pool ne prête pas une connexion bloquée à la requête suivante.
 */
function fermerSiFigee(c: pg.PoolClient): void {
  const query = c.query.bind(c) as (...args: unknown[]) => unknown;
  (c as { query: unknown }).query = (...args: unknown[]) => {
    const r = query(...args);
    if (r instanceof Promise) r.catch((err: Error) => err.message === 'Query read timeout' && void (c as unknown as pg.Client).end().catch(() => undefined));
    return r;
  };
}

/**
 * Délais de l'API (T4) : une base figée rend 503 au lieu de laisser la requête sans réponse. À appeler avant la première connexion. Ni le
 * worker (rapports, nettoyage de la base) ni les migrations ne sont bornés. PostgreSQL arrête lui-même la requête juste avant.
 */
export function bornerRequetes(ms = env.DATABASE_TIMEOUT_MS): void {
  Object.assign(pool.options, { connectionTimeoutMillis: ms, query_timeout: ms, statement_timeout: Math.max(1, ms - 500) });
}
export const db = drizzle(pool, { schema, casing: 'snake_case' });

export type Db = NodePgDatabase<typeof schema>;
/** Transaction ou client : les services acceptent l'un ou l'autre. */
export type DbOrTx = Db | Parameters<Parameters<Db['transaction']>[0]>[0];
