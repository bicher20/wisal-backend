import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { OpenFgaClient } from '@openfga/sdk';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import http from 'node:http';
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose';
import { verifierBaseDeTest } from './tools/base-test.js';

/**
 * Prépare un environnement de test réel :
 * - base PostgreSQL de test remise à zéro puis migrée ;
 * - serveur OpenFGA en mémoire (binaire officiel) avec le modèle du dépôt.
 * Si OPENFGA_API_URL est déjà fourni (CI avec conteneur), il est utilisé tel quel.
 */
let fgaProcess: ChildProcess | undefined;
let jwksServer: http.Server | undefined;

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(url: string, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* pas encore prêt */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`OpenFGA ne répond pas sur ${url}`);
}

export async function setup() {
  const dbUrl = verifierBaseDeTest(process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:5432/wisal_test');
  const pool = new pg.Pool({ connectionString: dbUrl });
  await pool.query('drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;');
  await migrate(drizzle(pool), { migrationsFolder: path.resolve('drizzle') });
  await pool.end();

  let apiUrl = process.env.OPENFGA_API_URL;
  if (!apiUrl) {
    const bin = process.env.OPENFGA_BIN ?? ['/opt/fga/openfga', 'bin/openfga'].find((p) => existsSync(p));
    if (!bin) throw new Error('Binaire OpenFGA introuvable : définir OPENFGA_BIN ou OPENFGA_API_URL.');
    const [http, grpc] = [await freePort(), await freePort()];
    fgaProcess = spawn(bin, ['run', '--datastore-engine', 'memory', '--http-addr', `127.0.0.1:${http}`, '--grpc-addr', `127.0.0.1:${grpc}`, '--playground-enabled=false', '--metrics-enabled=false', '--log-level', 'error'], { stdio: 'ignore' });
    apiUrl = `http://127.0.0.1:${http}`;
  }
  await waitFor(`${apiUrl}/healthz`);

  const model = JSON.parse(await readFile(path.resolve('authz/model.json'), 'utf8'));
  const store = await new OpenFgaClient({ apiUrl }).createStore({ name: `wisal-test-${Date.now()}` });
  const res = await new OpenFgaClient({ apiUrl, storeId: store.id }).writeAuthorizationModel(model);

  // Faux fournisseur Google : clés publiques servies localement, clé privée transmise aux tests
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const jwksPort = await freePort();
  jwksServer = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((r) => jwksServer!.listen(jwksPort, '127.0.0.1', () => r()));
  process.env.GOOGLE_JWKS_URL = `http://127.0.0.1:${jwksPort}/certs`;
  process.env.TEST_GOOGLE_PRIVATE_KEY = await exportPKCS8(privateKey);

  process.env.OPENFGA_API_URL = apiUrl;
  process.env.OPENFGA_STORE_ID = store.id;
  process.env.OPENFGA_MODEL_ID = res.authorization_model_id;
}

export async function teardown() {
  fgaProcess?.kill('SIGTERM');
  jwksServer?.close();
}
