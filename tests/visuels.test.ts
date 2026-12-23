import { readdirSync, existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { eq, like, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { auditLogs, mediaAssets, visuelGenerations } from '../src/db/schema.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { construirePrompt, MODELES_PROMPT, termeInterdit } from '../src/modules/visuels/modeles.js';
import { catalogue, executerGeneration, lancerGeneration, rejeterGeneration, validerGeneration } from '../src/modules/visuels/visuels.service.js';
import { SETTINGS } from '../src/modules/settings/settings.service.js';
import { storage } from '../src/shared/storage/storage.js';
import express from 'express';
import request from 'supertest';
import { balayerGenerations } from '../src/modules/visuels/visuels.reprise.js';
import { errorHandler } from '../src/shared/middlewares/errorHandler.js';
import { createVisuelsLimiter } from '../src/shared/middlewares/rateLimit.js';
import { agent, resetDb, staffAgent } from './helpers.js';

/**
 * Studio visuel (lot L-MEDIA). Fournisseur « factice » (sharp, aucun appel réseau) et faux serveur stable-diffusion.cpp
 * monté dans le test (échec, délai, mauvais format). Aucune API externe n'est appelée.
 */

// Valeurs sentinelles (pas de vraies clés) : elles ne doivent apparaître dans aucune réponse de l'API.
const CLE_SDCPP = 'sentinelle-sdcpp-0123456789abcdef';
const CLE_OPENAI = 'sentinelle-openai-0123456789abcdef';
type EnvMutable = Record<string, unknown>;
const e = env as unknown as EnvMutable;
const sauvegarde = { ...e };
const reponses: string[] = [];

// ------------------------------------------------------------------ Faux serveur stable-diffusion.cpp
type Mode = 'ok' | 'uniforme-4e' | 'erreur-4e' | 'erreur' | 'lent' | 'mauvaise-taille' | 'uniforme' | 'pas-image';
let mode: Mode = 'ok';
const appels: { auth: string | undefined; corps: Record<string, unknown> }[] = [];
let serveur: Server;

const bruit = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
const lire = (req: IncomingMessage) =>
  new Promise<string>((ok) => {
    let s = '';
    req.on('data', (c: Buffer) => (s += c.toString()));
    req.on('end', () => ok(s));
  });

beforeAll(async () => {
  serveur = createServer(async (req, res) => {
    const corps = JSON.parse(await lire(req)) as { width: number; height: number; batch_size: number };
    appels.push({ auth: req.headers.authorization, corps });
    // Faux OpenAI : une image par appel ; la quatrième de chaque essai est uniforme ou refusée selon le mode
    if (req.url?.endsWith('/images/generations')) {
      const quatrieme = appels.length % 4 === 0;
      if (mode === 'erreur-4e' && quatrieme) return void res.writeHead(500).end('panne');
      const img = mode === 'uniforme-4e' && quatrieme ? await sharp({ create: { width: 1536, height: 1024, channels: 3, background: '#000000' } }).png().toBuffer() : await bruit(1536, 1024);
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: img.toString('base64') }] }));
    }
    const envoyer = (images: string[]) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ images }));
    };
    const n = corps.batch_size;
    if (mode === 'erreur') {
      res.writeHead(500);
      res.end('panne');
    } else if (mode === 'lent') {
      setTimeout(async () => {
        if (!res.destroyed) envoyer([(await bruit(corps.width, corps.height)).toString('base64')]);
      }, 3000);
    } else if (mode === 'mauvaise-taille') {
      envoyer(await Promise.all(Array.from({ length: n }, async () => (await bruit(512, 512)).toString('base64'))));
    } else if (mode === 'uniforme') {
      const plat = await sharp({ create: { width: corps.width, height: corps.height, channels: 3, background: '#000000' } }).png().toBuffer();
      envoyer(Array.from({ length: n }, () => plat.toString('base64')));
    } else if (mode === 'pas-image') {
      envoyer(Array.from({ length: n }, () => Buffer.from('<html>pas une image</html>').toString('base64')));
    } else {
      envoyer(await Promise.all(Array.from({ length: n }, async () => `data:image/png;base64,${(await bruit(corps.width, corps.height)).toString('base64')}`)));
    }
  });
  await new Promise<void>((ok) => serveur.listen(0, '127.0.0.1', ok));
  e.SDCPP_API_KEY = CLE_SDCPP;
  e.OPENAI_API_KEY = CLE_OPENAI;
});
afterAll(async () => {
  for (const k of ['OPENAI_BASE_URL', 'VISUELS_FOURNISSEUR', 'SDCPP_URL', 'SDCPP_API_KEY', 'OPENAI_API_KEY', 'VISUELS_OPENAI_MODELE']) e[k] = sauvegarde[k];
  serveur.closeAllConnections();
  await new Promise((ok) => serveur.close(ok));
  // Aucune réponse de l'API ne contient une clé de fournisseur
  const tout = reponses.join('\n');
  expect(tout.length).toBeGreaterThan(1000);
  expect(tout).not.toContain(CLE_SDCPP);
  expect(tout).not.toContain(CLE_OPENAI);
});
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table media_assets, visuel_generations cascade`);
  e.VISUELS_FOURNISSEUR = 'factice';
  e.SDCPP_URL = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  e.OPENAI_BASE_URL = e.SDCPP_URL;
  e.VISUELS_OPENAI_MODELE = undefined;
  mode = 'ok';
  appels.length = 0;
});

type Ed = Awaited<ReturnType<typeof staffAgent>>;
type Rep = { status: number; body: unknown; text: string };
/** Garde le texte de chaque réponse pour le contrôle final des clés. */
const garder = <T extends Rep>(r: T): T => {
  reponses.push(r.text ?? JSON.stringify(r.body));
  return r;
};
const lancer = async (ed: Ed, body: Record<string, unknown>) => garder(await ed.post('/api/admin/visuels', body));
const lireGen = async (ed: Ed, id: string) => garder(await ed.get(`/api/admin/visuels/${id}`));

describe('studio visuel : modèles de prompt et termes interdits', () => {
  it('aucun modèle de prompt ne contient de terme interdit ; mots entiers, accents et pluriels', () => {
    const termes = SETTINGS['visuels.termesInterdits'].default;
    for (const m of MODELES_PROMPT) expect(termeInterdit(construirePrompt(m), termes)).toBeNull();
    expect(termeInterdit('Un PATIENT souriant', termes)).toBe('patient');
    expect(termeInterdit('photos avant/après du sourire', termes)).toBe('avant/après');
    expect(termeInterdit('avec des logos', termes)).toBe('logo');
    expect(termeInterdit('une marque connue', termes)).toBe('marque');
    expect(termeInterdit('un fauteuil remarquable', termes)).toBeNull();
    expect(termeInterdit('témoignage client', termes)).toBe('témoignage');
  });
});

describe('studio visuel : API', () => {
  it('droits : sans session 401, sans can_edit_content 403 (lancer, lire, aperçu, valider)', async () => {
    const { a } = await agent();
    expect((await a.get('/api/admin/visuels/modeles')).status).toBe(401);
    const commercial = await staffAgent('commercial@wisal.ma', 'sales');
    expect((await commercial.get('/api/admin/visuels/modeles')).status).toBe(403);
    expect((await commercial.post('/api/admin/visuels', { modele: 'accueil', format: '16:9', variantes: 1 })).status).toBe(403);
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const g = await lancer(ed, { modele: 'accueil', format: '16:9', variantes: 1 });
    expect(g.status).toBe(202);
    await executerGeneration(db, g.body.id);
    expect((await commercial.get(`/api/admin/visuels/${g.body.id}`)).status).toBe(403);
    expect((await commercial.get(`/api/admin/visuels/${g.body.id}/variantes/1/apercu`)).status).toBe(403);
    expect((await a.get(`/api/admin/visuels/${g.body.id}/variantes/1/apercu`)).status).toBe(401);
    expect((await commercial.post(`/api/admin/visuels/${g.body.id}/valider`, { numero: 1, alt: 'Accueil lumineux' })).status).toBe(403);
    expect((await commercial.post(`/api/admin/visuels/${g.body.id}/rejeter`, { motif: 'Pas adapté' })).status).toBe(403);
  });

  it('validation des entrées : modèle de la liste, format, 1 à 4 variantes, précisions bornées, champs inconnus refusés', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const cat = garder(await ed.get('/api/admin/visuels/modeles'));
    expect(cat.status).toBe(200);
    expect(cat.body).toMatchObject({ formats: ['16:9', '4:3', '1:1', '9:16'], variantesMax: 4, fournisseur: 'factice', disponible: true });
    expect(cat.body.modeles.length).toBeGreaterThanOrEqual(5);
    expect(cat.body.modeles[0]).toEqual(expect.objectContaining({ id: expect.any(String), version: expect.any(Number), libelle: expect.any(String) }));
    for (const body of [
      { modele: 'inconnu', format: '16:9', variantes: 1 },
      { modele: 'accueil', format: '3:2', variantes: 1 },
      { modele: 'accueil', format: '16:9', variantes: 0 },
      { modele: 'accueil', format: '16:9', variantes: 5 },
      { modele: 'accueil', format: '16:9', variantes: 1, precisions: 'x'.repeat(301) },
      { modele: 'accueil', format: '16:9', variantes: 1, prompt: 'prompt libre' },
    ]) expect((await lancer(ed, body)).status).toBe(400);
    expect(await db.select().from(visuelGenerations)).toHaveLength(0);
  });

  it('termes interdits : refus net, rien n’est généré', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    for (const precisions of ['un patient dans le fauteuil', 'résultat avant/après', 'avec le logo du fournisseur']) {
      const r = await lancer(ed, { modele: 'salle-soins', format: '4:3', variantes: 1, precisions });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('VISUELS_TERME_INTERDIT');
    }
    expect(await db.select().from(visuelGenerations)).toHaveLength(0);
    expect((await lancer(ed, { modele: 'salle-soins', format: '4:3', variantes: 1, precisions: 'plante verte remarquable près de la fenêtre' })).status).toBe(202);
  });

  it('budget mensuel : refus au-delà du plafond ; coût OpenAI non renseigné = refus, sans appel', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await setSetting(db, 'visuels.budget', { plafondMensuel: 3, devise: 'USD', coutParImage: { factice: 1, sdcpp: 0, openai: null } }, ed.id);
    expect((await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 2 })).status).toBe(202);
    const refus = await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 2 });
    expect(refus.status).toBe(409);
    expect(refus.body.code).toBe('VISUELS_BUDGET_EPUISE');
    expect((await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 1 })).status).toBe(202);
    const cat = garder(await ed.get('/api/admin/visuels/modeles'));
    expect(cat.body.budget).toMatchObject({ plafond: 3, consomme: 3, restant: 0, devise: 'USD' });
    expect((await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 1 })).body.code).toBe('VISUELS_BUDGET_EPUISE');

    // OpenAI : clé présente (sentinelle) mais modèle absent → fournisseur indisponible ; modèle présent mais coût non renseigné → refus
    e.VISUELS_FOURNISSEUR = 'openai';
    expect((await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 1 })).body.code).toBe('VISUELS_FOURNISSEUR_INDISPONIBLE');
    e.VISUELS_OPENAI_MODELE = 'modele-de-test';
    const cout = await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 1 });
    expect(cout.status).toBe(409);
    expect(cout.body.code).toBe('VISUELS_COUT_NON_CONFIGURE');
  });

  it('parcours factice : file, variantes privées, aperçu réservé, validation → media_asset origine ia avec texte alternatif', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const g = await lancer(ed, { modele: 'salle-soins', format: '16:9', variantes: 2, precisions: 'plante verte' });
    expect(g.status).toBe(202);
    expect(g.body).toMatchObject({ statut: 'en_attente', fournisseur: 'factice', modelePrompt: 'salle-soins@1', format: '16:9', nbVariantes: 2, variantes: [] });
    expect(g.body.prompt).toContain('plante verte');
    expect(await executerGeneration(db, g.body.id)).toBe('proposee');
    const d = await lireGen(ed, g.body.id);
    expect(d.body.statut).toBe('proposee');
    expect(d.body.modele).toBe('factice-1');
    expect(d.body.variantes).toHaveLength(2);
    expect(d.body.variantes[0]).toMatchObject({ numero: 1, largeur: 1024, hauteur: 576 });

    // Brouillon : zone privée uniquement, jamais d'adresse publique ni de fichier public
    const cle = `visuels/brouillons/${g.body.id}/1.webp`;
    expect(await storage.exists('private', cle)).toBe(true);
    expect(await storage.exists('public', cle)).toBe(false);
    expect(existsSync(path.resolve(env.STORAGE_LOCAL_ROOT, 'public', 'visuels'))).toBe(false);
    expect(JSON.stringify(d.body)).not.toContain(env.MEDIA_PUBLIC_URL);
    const { a } = await agent();
    expect((await a.get(`/media/${cle}`)).status).toBe(404);
    const apercu = await ed.a.get(`/api/admin/visuels/${g.body.id}/variantes/2/apercu`).buffer(true);
    expect(apercu.status).toBe(200);
    expect(apercu.headers['content-type']).toBe('image/webp');
    expect(apercu.headers['cache-control']).toBe('private, no-store');
    expect((await sharp(apercu.body as Buffer).metadata()).format).toBe('webp');
    expect((await ed.get(`/api/admin/visuels/${g.body.id}/variantes/3/apercu`)).status).toBe(404);

    // Validation : texte alternatif obligatoire
    expect((await ed.post(`/api/admin/visuels/${g.body.id}/valider`, { numero: 2 })).status).toBe(400);
    expect((await ed.post(`/api/admin/visuels/${g.body.id}/valider`, { numero: 2, alt: '' })).status).toBe(400);
    const v = garder(await ed.post(`/api/admin/visuels/${g.body.id}/valider`, { numero: 2, alt: 'Salle de soins lumineuse, fauteuil près de la fenêtre' }));
    expect(v.status).toBe(201);
    expect(v.body.generation).toMatchObject({ statut: 'validee', varianteValidee: 2, mediaAssetId: v.body.media.id });
    expect(v.body.media).toMatchObject({ kind: 'image', alt: 'Salle de soins lumineuse, fauteuil près de la fenêtre' });
    const [m] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, v.body.media.id));
    expect(m).toMatchObject({ origine: 'ia', fournisseur: 'factice', modele: 'factice-1', alt: 'Salle de soins lumineuse, fauteuil près de la fenêtre' });
    expect(m!.prompt).toContain('dental treatment room');
    expect(m!.parametres).toMatchObject({ modelePrompt: 'salle-soins@1', variante: 2 });
    expect(m!.droits).toContain('Image générée par IA');
    expect(await storage.exists('public', `${m!.key}-lg.webp`)).toBe(true);
    // Variantes de largeur (L-IMG-VARIANTES) : même pipeline que la médiathèque (uploadAsset → processImage)
    expect(m!.variants).toMatchObject({ avif: true });
    expect(await storage.exists('public', `${m!.key}-lg.avif`)).toBe(true);
    for (const w of m!.variants!.widths) expect(await storage.exists('public', `${m!.key}-w${w}.webp`)).toBe(true);
    expect(v.body.media.variants.at(-1)).toMatchObject({ type: 'image/webp', url: v.body.media.large });
    const fiche = garder(await ed.get(`/api/admin/mediatheque/${m!.id}`));
    expect(fiche.body.origine).toBe('ia');
    // Un média envoyé à la main reste « televerse »
    const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#0b5fa5' } }).png().toBuffer();
    const up = await ed.a.post('/api/admin/mediatheque').set('X-CSRF-Token', ed.csrf).attach('file', png, 'bleu.png').expect(201);
    expect((await db.select().from(mediaAssets).where(eq(mediaAssets.id, up.body.id)))[0]!.origine).toBe('televerse');

    // Une seule validation ; rejet impossible ensuite
    expect((await ed.post(`/api/admin/visuels/${g.body.id}/valider`, { numero: 1, alt: 'Autre variante' })).body.code).toBe('VISUELS_STATUT');
    expect((await ed.post(`/api/admin/visuels/${g.body.id}/rejeter`, { motif: 'Trop tard' })).status).toBe(409);
    const actions = (await db.select().from(auditLogs).where(like(auditLogs.action, 'visuels.%'))).map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['visuels.generation', 'visuels.validee']));
    const liste = garder(await ed.get('/api/admin/visuels?statut=validee'));
    expect(liste.body).toMatchObject({ total: 1 });
  });

  it('rejet avec motif obligatoire, journalisé ; une génération rejetée ne peut plus être validée', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const g = await lancer(ed, { modele: 'mains-gantees', format: '9:16', variantes: 1 });
    expect((await ed.post(`/api/admin/visuels/${g.body.id}/rejeter`, { motif: 'Encore en attente' })).status).toBe(409);
    await executerGeneration(db, g.body.id);
    expect((await lireGen(ed, g.body.id)).body.variantes[0]).toMatchObject({ largeur: 576, hauteur: 1024 });
    expect((await ed.post(`/api/admin/visuels/${g.body.id}/rejeter`, {})).status).toBe(400);
    expect((await ed.post(`/api/admin/visuels/${g.body.id}/rejeter`, { motif: 'x' })).status).toBe(400);
    const r = garder(await ed.post(`/api/admin/visuels/${g.body.id}/rejeter`, { motif: 'Mains déformées' }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ statut: 'rejetee', motif: 'Mains déformées' });
    expect((await ed.post(`/api/admin/visuels/${g.body.id}/valider`, { numero: 1, alt: 'Mains gantées' })).status).toBe(409);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'visuels.rejetee')))).toHaveLength(1);
    expect(await db.select().from(mediaAssets)).toHaveLength(0);
  });

  it('production : fournisseur factice interdit sans activation explicite (indisponible, aucun lancement, aucune validation)', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    // Une proposition factice préparée avant le passage en production (ex. données copiées de la recette)
    const avant = await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 1 });
    expect(await executerGeneration(db, avant.body.id)).toBe('proposee');
    const enAttente = await lancer(ed, { modele: 'bureau', format: '16:9', variantes: 1 });
    const nodeEnv = e.NODE_ENV;
    const autorise = e.VISUELS_FACTICE_AUTORISE;
    try {
      // Appels directs au service : NODE_ENV=production ne doit pas changer les cookies de session du test
      e.NODE_ENV = 'production';
      e.VISUELS_FACTICE_AUTORISE = false;
      expect(await catalogue(db)).toMatchObject({ fournisseur: 'factice', disponible: false });
      await expect(lancerGeneration(db, ed.id, { modele: 'accueil', format: '1:1', variantes: 1 })).rejects.toMatchObject({ status: 503, code: 'VISUELS_FOURNISSEUR_INDISPONIBLE' });
      // Une génération déjà en file n'est pas exécutée par le worker : échec avec motif
      expect(await executerGeneration(db, enAttente.body.id)).toBe('echec');
      // Une proposition factice ne peut pas être validée, donc jamais publiée
      await expect(validerGeneration(db, avant.body.id, { numero: 1, alt: 'Accueil lumineux' }, ed.id)).rejects.toMatchObject({ status: 409, code: 'VISUELS_FACTICE_INTERDIT' });
      expect(await db.select().from(mediaAssets)).toHaveLength(0);
      const [g] = await db.select().from(visuelGenerations).where(eq(visuelGenerations.id, avant.body.id));
      expect(g).toMatchObject({ statut: 'proposee', varianteValidee: null, mediaAssetId: null });
      // Le rejet reste possible pour faire le ménage
      expect(await rejeterGeneration(db, avant.body.id, 'Image factice', ed.id)).toMatchObject({ statut: 'rejetee' });

      // Activation explicite (recette) : le studio factice redevient disponible
      e.VISUELS_FACTICE_AUTORISE = true;
      expect(await catalogue(db)).toMatchObject({ fournisseur: 'factice', disponible: true });
      // Un fournisseur réel configuré reste disponible en production, sans activation
      e.VISUELS_FACTICE_AUTORISE = false;
      e.VISUELS_FOURNISSEUR = 'sdcpp';
      expect(await catalogue(db)).toMatchObject({ fournisseur: 'sdcpp', disponible: true });
      e.SDCPP_URL = undefined;
      expect(await catalogue(db)).toMatchObject({ fournisseur: 'sdcpp', disponible: false });
    } finally {
      e.NODE_ENV = nodeEnv;
      e.VISUELS_FACTICE_AUTORISE = autorise;
    }
    // Hors production, le factice reste le défaut de développement et de CI
    e.VISUELS_FOURNISSEUR = 'factice';
    expect(await catalogue(db)).toMatchObject({ fournisseur: 'factice', disponible: true });
  });

  it('stable-diffusion.cpp (faux serveur local) : appel conforme avec clé Bearer, puis variantes proposées', async () => {
    e.VISUELS_FOURNISSEUR = 'sdcpp';
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const g = await lancer(ed, { modele: 'laboratoire', format: '4:3', variantes: 2 });
    expect(g.body.fournisseur).toBe('sdcpp');
    expect(await executerGeneration(db, g.body.id, { delaiMs: 10_000 })).toBe('proposee');
    expect(appels).toHaveLength(1);
    expect(appels[0]!.auth).toBe(`Bearer ${CLE_SDCPP}`);
    expect(appels[0]!.corps).toMatchObject({ width: 1024, height: 768, batch_size: 2, steps: 4, cfg_scale: 1, sampler_name: 'euler', seed: expect.any(Number) });
    expect(String(appels[0]!.corps.prompt)).toContain('prosthesis laboratory');
    expect(String(appels[0]!.corps.negative_prompt)).toContain('logos');
    const d = await lireGen(ed, g.body.id);
    expect(d.body).toMatchObject({ statut: 'proposee', modele: 'stable-diffusion.cpp' });
    expect(d.body.variantes).toHaveLength(2);
    expect(JSON.stringify(d.body)).not.toContain(CLE_SDCPP);
  });

  it('échec du fournisseur (500) : 2 essais puis statut echec avec motif ; non compté dans le budget', async () => {
    e.VISUELS_FOURNISSEUR = 'sdcpp';
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await setSetting(db, 'visuels.budget', { plafondMensuel: 1, devise: 'USD', coutParImage: { factice: 0, sdcpp: 1, openai: null } }, ed.id);
    mode = 'erreur';
    const g = await lancer(ed, { modele: 'bureau', format: '16:9', variantes: 1 });
    expect(await executerGeneration(db, g.body.id, { delaiMs: 5000 })).toBe('echec');
    expect(appels).toHaveLength(2);
    const d = await lireGen(ed, g.body.id);
    expect(d.body).toMatchObject({ statut: 'echec', variantes: [] });
    expect(d.body.motif).toContain('500');
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'visuels.echec')))).toHaveLength(1);
    // Le budget n'est pas consommé par un échec : une nouvelle demande passe
    mode = 'ok';
    expect((await lancer(ed, { modele: 'bureau', format: '16:9', variantes: 1 })).status).toBe(202);
  });

  it('délai dépassé : appel interrompu à chaque essai, statut echec', async () => {
    e.VISUELS_FOURNISSEUR = 'sdcpp';
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    mode = 'lent';
    const g = await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 1 });
    const debut = Date.now();
    expect(await executerGeneration(db, g.body.id, { delaiMs: 300 })).toBe('echec');
    expect(Date.now() - debut).toBeLessThan(2500);
    expect(appels).toHaveLength(2);
    expect((await lireGen(ed, g.body.id)).body.motif).toContain('Délai dépassé');
  }, 15_000);

  it('mauvais format : taille non conforme, image uniforme ou fichier non image → echec, rien en stockage', async () => {
    e.VISUELS_FOURNISSEUR = 'sdcpp';
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const attendus: [Mode, string][] = [
      ['mauvaise-taille', 'non conformes'],
      ['uniforme', 'uniforme'],
      ['pas-image', 'pas une image'],
    ];
    for (const [m, motif] of attendus) {
      mode = m;
      const g = await lancer(ed, { modele: 'accueil', format: '16:9', variantes: 1 });
      expect(await executerGeneration(db, g.body.id, { delaiMs: 5000 })).toBe('echec');
      const d = await lireGen(ed, g.body.id);
      expect(d.body.motif).toContain(motif);
      expect(await storage.exists('private', `visuels/brouillons/${g.body.id}/1.webp`)).toBe(false);
    }
    const dossier = path.resolve(env.STORAGE_LOCAL_ROOT, 'public');
    expect(existsSync(dossier) ? readdirSync(dossier).includes('visuels') : false).toBe(false);
  });
});

describe('studio visuel : tout essai compte dans le budget (A11-2)', () => {
  const regler = (ed: Ed, plafondMensuel: number) => setSetting(db, 'visuels.budget', { plafondMensuel, devise: 'USD', coutParImage: { factice: 1, sdcpp: 1, openai: 1 } }, ed.id);
  const consomme = async () => (await catalogue(db)).budget.consomme;
  const demande = (variantes = 1) => ({ modele: 'accueil', format: '16:9', variantes });

  it('OpenAI : quatrième image uniforme aux deux essais → 8 images comptées, lancement suivant refusé', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    e.VISUELS_FOURNISSEUR = 'openai';
    e.VISUELS_OPENAI_MODELE = 'modele-de-test';
    await regler(ed, 8);
    mode = 'uniforme-4e';
    const g = await lancer(ed, demande(4));
    expect(await executerGeneration(db, g.body.id)).toBe('echec');
    expect(appels).toHaveLength(8);
    expect(await consomme()).toBe(8);
    expect((await lancer(ed, demande())).body.code).toBe('VISUELS_BUDGET_EPUISE');
  });

  it('OpenAI : quatrième appel refusé (500) aux deux essais → 6 images comptées', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    e.VISUELS_FOURNISSEUR = 'openai';
    e.VISUELS_OPENAI_MODELE = 'modele-de-test';
    await regler(ed, 100);
    mode = 'erreur-4e';
    const g = await lancer(ed, demande(4));
    expect(await executerGeneration(db, g.body.id)).toBe('echec');
    expect(await consomme()).toBe(6);
  });

  it('délai dépassé : 2 images comptées ; serveur jamais joint : 0', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    e.VISUELS_FOURNISSEUR = 'sdcpp';
    await regler(ed, 100);
    mode = 'lent';
    const g = await lancer(ed, demande());
    expect(await executerGeneration(db, g.body.id, { delaiMs: 300 })).toBe('echec');
    expect(await consomme()).toBe(2);
    const ferme = createServer();
    await new Promise<void>((ok) => ferme.listen(0, '127.0.0.1', ok));
    e.SDCPP_URL = `http://127.0.0.1:${(ferme.address() as AddressInfo).port}`;
    await new Promise((ok) => ferme.close(ok));
    const h = await lancer(ed, demande());
    expect(await executerGeneration(db, h.body.id, { delaiMs: 5000 })).toBe('echec');
    expect(await consomme()).toBe(2);
  });

  it('plafond atteint après le premier essai : pas de second appel ; succès au second essai : deux essais comptés', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    e.VISUELS_FOURNISSEUR = 'sdcpp';
    await regler(ed, 1);
    mode = 'uniforme';
    const g = await lancer(ed, demande());
    expect(await executerGeneration(db, g.body.id)).toBe('echec');
    expect(appels).toHaveLength(1);
    expect((await lireGen(ed, g.body.id)).body.motif).toMatch(/uniforme.*budget mensuel atteint/);
    await regler(ed, 100);
    const h = await lancer(ed, demande());
    const execution = executerGeneration(db, h.body.id);
    while (appels.length < 2) await new Promise((ok) => setTimeout(ok, 2));
    mode = 'ok';
    expect(await execution).toBe('proposee');
    expect(appels).toHaveLength(3);
    expect(await consomme()).toBe(3);
  });

  it('tâche relancée après un arrêt : jamais plus de deux essais au total', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    e.VISUELS_FOURNISSEUR = 'sdcpp';
    await regler(ed, 100);
    const g = await lancer(ed, demande());
    await db.execute(sql`update visuel_generations set statut = 'en_cours', cout_estime = 2, parametres = parametres || '{"essais": 2}'`);
    expect(await executerGeneration(db, g.body.id)).toBe('echec');
    expect(appels).toHaveLength(0);
    expect(await consomme()).toBe(2);
  });

  it('deux lancements simultanés près du plafond : un seul passe', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await regler(ed, 1);
    const r = await Promise.all([lancer(ed, demande()), lancer(ed, demande())]);
    expect(r.map((x) => x.status).sort()).toEqual([202, 409]);
  });
});

describe('studio visuel : Redis arrêté et générations interrompues (A11-5, A11-2)', () => {
  it.each([
    ['refuse', () => Promise.reject(new Error('ECONNREFUSED'))],
    ['ne répond jamais', () => new Promise<void>(() => undefined)],
  ])('file qui %s : 503 en moins de 3 s, échec, budget inchangé', async (_n, planifier) => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await setSetting(db, 'visuels.budget', { plafondMensuel: 5, devise: 'USD', coutParImage: { factice: 1, sdcpp: 0, openai: null } }, ed.id);
    const debut = Date.now();
    await expect(lancerGeneration(db, ed.id, { modele: 'accueil', format: '1:1', variantes: 2 }, undefined, planifier)).rejects.toMatchObject({ status: 503, code: 'VISUELS_FILE_INDISPONIBLE' });
    expect(Date.now() - debut).toBeLessThan(3000);
    const [g] = await db.select().from(visuelGenerations);
    expect(g!.statut).toBe('echec');
    expect((await catalogue(db)).budget.consomme).toBe(0);
    // Redis revient et livre malgré tout la tâche : aucun appel
    expect(await executerGeneration(db, g!.id)).toBeNull();
  });

  it('Redis en panne : la limite horaire refuse (503) au lieu de laisser passer', async () => {
    const app = express();
    app.post('/', createVisuelsLimiter(20, () => Promise.reject(new Error('ECONNREFUSED'))), (_req, res) => void res.status(202).end());
    app.use(errorHandler);
    expect((await request(app).post('/')).status).toBe(503);
  });

  it('balayage : en attente sans tâche → remise en file une seule fois ; en cours abandonnée → échec, coût gardé ; tâche vivante ou récente → intacte', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await setSetting(db, 'visuels.budget', { plafondMensuel: 50, devise: 'USD', coutParImage: { factice: 1, sdcpp: 0, openai: null } }, ed.id);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await lancer(ed, { modele: 'accueil', format: '1:1', variantes: 1 })).body.id);
    const [attente, abandonnee, vivante, recente] = ids as [string, string, string, string];
    await db.execute(sql`update visuel_generations set updated_at = now() - interval '10 minutes' where id <> ${recente}`);
    await db.execute(sql`update visuel_generations set statut = 'en_cours', parametres = parametres || '{"essais": 1}' where id in (${abandonnee}, ${vivante})`);
    const file = new Set([vivante]);
    const relances: string[] = [];
    const faux = { enFile: async (id: string) => file.has(id), relancer: async (id: string) => void (relances.push(id), file.add(id)) };
    expect(await balayerGenerations(db, faux)).toEqual({ relancees: 1, abandonnees: 1 });
    expect(await balayerGenerations(db, faux)).toEqual({ relancees: 0, abandonnees: 0 });
    expect(relances).toEqual([attente]);
    const statuts = Object.fromEntries((await db.select().from(visuelGenerations)).map((g) => [g.id, g.statut]));
    expect(statuts).toEqual({ [attente]: 'en_attente', [abandonnee]: 'echec', [vivante]: 'en_cours', [recente]: 'en_attente' });
    expect((await catalogue(db)).budget.consomme).toBe(4);
  });
});
