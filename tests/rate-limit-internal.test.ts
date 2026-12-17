import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createGlobalLimiter, isInternalRequest } from '../src/shared/middlewares/rateLimit.js';

const TOKEN = 'x'.repeat(40);

/** Mini-application : même limiteur, même « trust proxy » qu'en production (1 proxy : Caddy). */
function appWith(limit: number) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(createGlobalLimiter(limit, TOKEN));
  app.get('/ip', (req, res) => res.json({ ip: req.ip, internal: isInternalRequest(req, TOKEN) }));
  return app;
}

describe('limite globale et requêtes internes du site', () => {
  it('les requêtes du serveur du site avec le bon jeton ne sont jamais bridées', async () => {
    const app = appWith(3);
    for (let i = 0; i < 10; i++) {
      const r = await request(app).get('/ip').set('X-Wisal-Internal', TOKEN);
      expect(r.status).toBe(200);
      expect(r.body.internal).toBe(true);
    }
  });

  it('un mauvais jeton (ou sans jeton) est compté comme un visiteur ordinaire', async () => {
    const app = appWith(3);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await request(app).get('/ip').set('X-Wisal-Internal', 'y'.repeat(40))).status);
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.slice(3)).toEqual([429, 429]);
    // Jeton de mauvaise longueur : refusé sans erreur
    expect(isInternalRequest({ get: () => 'court' } as never, TOKEN)).toBe(false);
    // Aucun jeton configuré : rien n'est interne
    expect(isInternalRequest({ get: () => TOKEN } as never, undefined)).toBe(false);
  });

  it("un X-Forwarded-For forgé par le visiteur ne change pas la clé : seule l'IP ajoutée par Caddy compte", async () => {
    const app = appWith(2);
    // Caddy ajoute l'IP réelle (203.0.113.7) à droite de ce que le client a envoyé
    const send = (forged: string) => request(app).get('/ip').set('X-Forwarded-For', `${forged}, 203.0.113.7`);
    const first = await send('1.1.1.1');
    expect(first.body.ip).toBe('203.0.113.7');
    expect((await send('2.2.2.2')).status).toBe(200);
    // 3e requête du même visiteur malgré une fausse IP différente : bridée
    expect((await send('3.3.3.3')).status).toBe(429);
  });
});
