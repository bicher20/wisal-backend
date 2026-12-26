import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import express from 'express';
import multer from 'multer';
import { afterEach, describe, expect, it } from 'vitest';
import { serverEventsMiddleware } from '../src/modules/stats/stats.collect.js';
import { errorHandler } from '../src/shared/middlewares/errorHandler.js';
import { memoireBornee } from '../src/shared/middlewares/reception.js';
import { FileAttente } from '../src/shared/utils/file-attente.js';
import { attendre, jusqua } from './tools/processus.js';

/** Fichiers reçus en mémoire : budget commun à l'API (lot « pannes », 26/12/2026). Quarante envois de 24 Mo montaient l'API à 1,7 Go. */
const Mo = 1024 * 1024;
let serveur: http.Server | undefined;
afterEach(() => {
  serveur?.closeAllConnections();
  serveur?.close();
});

/** API d'essai : budget de `capacite` Mo ; chaque envoi est traité quand `suite` est appelée. */
async function lancer(capacite: number, attenteMs = 5000, bloquer = false) {
  const file = new FileAttente(capacite);
  const app = express();
  const etat = { traites: 0, suites: [] as (() => void)[], recus: [] as Buffer[][] };
  app.post('/', multer({ storage: memoireBornee(file, attenteMs), limits: { fileSize: 2 * Mo, files: 10 } }).array('f', 10), async (req, res) => {
    etat.recus.push((req.files as Express.Multer.File[]).map((f) => f.buffer));
    etat.traites++;
    if (bloquer) await new Promise<void>((r) => etat.suites.push(r));
    res.status(201).json({ tailles: (req.files as Express.Multer.File[]).map((f) => f.size) });
  });
  app.use(errorHandler);
  serveur = app.listen(0, '127.0.0.1');
  await new Promise((r) => serveur!.once('listening', r));
  const { port } = serveur.address() as AddressInfo;
  const envoyer = (fichiers: Buffer[], signal?: AbortSignal) => {
    const f = new FormData();
    fichiers.forEach((b, i) => f.append('f', new Blob([new Uint8Array(b)]), `${i}.bin`));
    return fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: f, ...(signal ? { signal } : {}) });
  };
  return { etat, envoyer, port, libre: () => file.executer(async () => true, capacite, 0).then(() => true, () => false) };
}

describe('réception des fichiers', () => {
  it('contenu identique : petits et gros fichiers d’un même envoi, fichier vide compris', async () => {
    const { etat, envoyer, libre } = await lancer(30);
    for (const tailles of [[10, 0, 300, 7], [Mo, 5, 2 * Mo - 1, 100_000, 3]]) {
      const envoi = tailles.map((n) => randomBytes(n));
      const r = await envoyer(envoi);
      expect([r.status, await r.json()]).toEqual([201, { tailles }]);
      expect(etat.recus.at(-1)!.map((b, i) => b.equals(envoi[i]!))).toEqual(tailles.map(() => true));
    }
    expect(await libre()).toBe(true);
  });

  it('budget plein : les suivants attendent sans être lus, puis passent ; jamais plus que le budget', async () => {
    const { etat, envoyer, libre } = await lancer(3.5, 20_000, true);
    const envois = Array.from({ length: 6 }, () => envoyer([randomBytes(Mo)]));
    for (let fait = 0; fait < 6; fait += 3) {
      await jusqua('trois envois reçus', () => etat.traites === fait + 3, 10_000, 20);
      await attendre(200);
      expect(etat.traites).toBe(fait + 3);
      etat.suites.splice(0).forEach((f) => f());
    }
    expect((await Promise.all(envois)).map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(await libre()).toBe(true);
  });

  it('toujours plein : 503 et un message clair ; place rendue après un envoi abandonné ou trop lourd', async () => {
    const { etat, envoyer, port, libre } = await lancer(1.5, 300, true);
    const premier = envoyer([randomBytes(Mo)]);
    await jusqua('premier reçu', () => etat.traites === 1, 10_000, 20);
    const refuse = await envoyer([randomBytes(Mo)]);
    expect([refuse.status, ((await refuse.json()) as { code: string }).code]).toEqual([503, 'SERVICE_BUSY']);
    etat.suites.splice(0).forEach((f) => f());
    expect((await premier).status).toBe(201);
    expect(await libre()).toBe(true);

    // Connexion coupée au milieu de l'envoi
    const req = http.request({ port, host: '127.0.0.1', method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': Mo } });
    req.on('error', () => undefined);
    req.write('--x\r\nContent-Disposition: form-data; name="f"; filename="a"\r\n\r\ndebut');
    await jusqua('place prise', async () => !(await libre()), 5000, 20);
    req.destroy();
    await jusqua('place rendue', libre, 5000, 20);

    const lourd = await envoyer([randomBytes(2 * Mo + 1)]);
    expect([lourd.status, ((await lourd.json()) as { code: string }).code]).toEqual([400, 'UPLOAD_ERROR']);
    expect(await libre()).toBe(true);
    expect(etat.traites).toBe(1);
  });

  it('réponse faite : la requête et ses fichiers sont libérés, même si une connexion ouverte pendant ce temps reste ouverte', async () => {
    setFlagsFromString('--expose-gc');
    const ramasser = runInNewContext('gc') as () => void;
    const app = express();
    let vue: WeakRef<express.Request> | undefined;
    let ouverte: NodeJS.Timeout | undefined;
    app.post('/', serverEventsMiddleware, (req, res) => {
      vue = new WeakRef(req);
      ouverte = setInterval(() => undefined, 60_000); // comme une connexion du pool : garde le contexte asynchrone de la requête
      res.status(201).end();
    });
    serveur = app.listen(0, '127.0.0.1');
    await new Promise((r) => serveur!.once('listening', r));
    expect((await fetch(`http://127.0.0.1:${(serveur.address() as AddressInfo).port}/`, { method: 'POST', headers: { connection: 'close' } })).status).toBe(201);
    try {
      await jusqua('requête libérée', () => (ramasser(), vue!.deref() === undefined), 5000, 50);
    } finally {
      clearInterval(ouverte);
    }
  });

  it('aucune route ne reçoit de fichier hors de ce budget', () => {
    const src = path.resolve('src');
    // Chaque appel, pas seulement un par fichier de routes
    const hors = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && /\bmulter\((?!\{ storage: memoireBornee\(\))/.test(readFileSync(path.join(src, f), 'utf8')));
    expect(hors).toEqual([]);
  });
});
