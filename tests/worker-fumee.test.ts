import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { Queue } from 'bullmq';
import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, listings, outbox, savedSearches, users } from '../src/db/schema.js';
import { enqueueTuples, PLATFORM } from '../src/modules/authz/authz.service.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';
import { attendre, jusqua, lancer, lancerApi, mandataireRedis, redisReserve, visiteur, type Mandataire, type Processus } from './tools/processus.js';

/**
 * Fumée du vrai worker (A14-2), seul test qui passe par les files : les autres utilisent les raccourcis de NODE_ENV=test.
 * Le worker et l'API sont lancés en développement (aucun e-mail réel), sur la base de test et une base Redis réservée.
 */
let redis: Mandataire;
let worker: Processus;
let api: Awaited<ReturnType<typeof lancerApi>>;
let file: Queue;

const temoin = () => path.join(worker.tmp, 'worker-sante');
const age = () => (existsSync(temoin()) ? Date.now() - statSync(temoin()).mtimeMs : Infinity);
const sante = async () => ((await (await fetch(`${api.base}/health/ready`)).json()) as { checks: Record<string, string> }).checks.worker;

/** Métier créé dans l'admin, alerte enregistrée dessus et annonce correspondante. */
async function alerteSurNouveauMetier() {
  const admin = await staffAgent('sara@wisal.ma', 'super_admin');
  const metier = await admin.post('/api/admin/taxonomy/schemes/career.profession/terms', { labelFr: 'Ergothérapeute de test', slug: 'ergo-test' });
  expect(metier.status, JSON.stringify(metier.body)).toBe(201);
  const candidat = await registeredAgent({ email: 'candidat@example.ma' });
  const alerte = await candidat.post('/api/alerts', { rubric: 'career', name: 'Ergothérapeutes', filters: { category: metier.body.code } });
  expect(alerte.status, JSON.stringify(alerte.body)).toBe(201);
  await db.update(savedSearches).set({ lastNotifiedAt: new Date(Date.now() - 48 * 3600_000) });
  const [u] = await db.select().from(users).where(eq(users.email, 'candidat@example.ma'));
  await db.insert(listings).values({ rubric: 'career', ownerId: u!.id, transaction: 'permanent', category: metier.body.code, title: 'Ergothérapeute à Rabat', slug: 'ergo-rabat', description: 'Poste en centre de rééducation.', city: 'Rabat', status: 'published', publishedAt: new Date(), expiresAt: new Date(Date.now() + 30 * 86_400_000), details: {} } as never);
}

beforeAll(async () => {
  await resetDb();
  const url = await redisReserve(15);
  redis = await mandataireRedis(url);
  await alerteSurNouveauMetier();
  worker = lancer('src/worker.ts', { REDIS_URL: redis.url });
  api = await lancerApi({ REDIS_URL: url });
  file = new Queue('leads', { connection: { url } });
  await jusqua('worker démarré', () => {
    if (worker.sorti() !== undefined) throw new Error(`Worker arrêté :\n${worker.journal().slice(-3000)}`);
    return worker.journal().includes('Worker Wisal démarré');
  }, 90_000);
}, 180_000);
afterAll(async () => {
  await file?.close();
  await Promise.all([worker?.arreter(), api?.arreter()]);
  await redis?.fermer();
});

describe('worker réel', () => {
  it('se déclare sain une fois ses boucles et ses files en marche (A09-4)', async () => {
    await jusqua('témoin écrit', () => age() < 20_000, 60_000);
    expect(await sante()).toBe('ok');
  }, 90_000);

  it('une demande faite par l’API donne des e-mails « envoyés » et des droits appliqués', async () => {
    const post = await visiteur(api.base);
    const res = await post('/api/leads', { rubric: 'transfer', type: 'cession_cabinet', name: 'Yasmine Alaoui', email: 'yasmine@example.ma', phone: '06 61 22 33 44', city: 'Rabat', message: 'Je souhaite céder mon cabinet.', data: {}, partnerConsent: false, source: {} });
    expect(res.status).toBe(201);
    await jusqua('accusé envoyé', async () => (await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'guest_lead_ack'))).some((d) => d.status === 'sent'), 15_000);
    await enqueueTuples(db, { writes: [{ user: 'user:fumee', relation: 'moderator', object: PLATFORM }] });
    await jusqua('outbox traitée', async () => (await db.select().from(outbox).orderBy(desc(outbox.id)).limit(1))[0]!.status === 'done', 15_000);
  });

  it('une alerte sur un métier créé dans l’admin est envoyée (A03-3)', async () => {
    const job = await file.add('search-alerts', {}, { attempts: 1 });
    await jusqua('tâche terminée', async () => ['completed', 'failed'].includes(await job.getState()));
    expect((await file.getJob(job.id!))!.failedReason).toBeUndefined();
    await jusqua('alerte envoyée', async () => (await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'search_alert'))).length === 1, 10_000);
  });

  it('chaque planification a un traitement ; un nom inconnu est un échec visible', async () => {
    const { BATTEMENT_JOB, TACHES } = await import('../src/worker.jobs.js');
    const noms = (await file.getJobSchedulers(0, -1)).map((s) => s.name);
    expect(noms.length).toBeGreaterThanOrEqual(20);
    expect(noms.filter((n) => n !== BATTEMENT_JOB && !Object.hasOwn(TACHES, n))).toEqual([]);
    const job = await file.add('tache-inconnue', {});
    await jusqua('échec', async () => (await job.getState()) === 'failed', 10_000);
  });

  it('Redis bloqué : le témoin n’est plus actualisé ; Redis revenu : le worker redevient sain sans redémarrage', async () => {
    redis.figer();
    await attendre(5000);
    const fige = statSync(temoin()).mtimeMs;
    await attendre(35_000);
    expect(worker.sorti()).toBeUndefined();
    expect(statSync(temoin()).mtimeMs).toBe(fige);
    await redis.retablir();
    await jusqua('témoin de nouveau actualisé', () => age() < 10_000, 60_000);
  }, 130_000);

  // Windows n'a pas de SIGTERM : l'arrêt borné y est couvert par tests/worker-sante.test.ts
  it.skipIf(process.platform === 'win32')('SIGTERM : arrêt propre, le témoin disparaît', async () => {
    worker.p.kill('SIGTERM');
    await jusqua('sortie', () => worker.sorti() !== undefined, 30_000);
    expect(worker.sorti()).toBe(0);
    expect(existsSync(temoin())).toBe(false);
    expect(await sante()).toBe('ko');
  }, 40_000);
});
