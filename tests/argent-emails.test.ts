/**
 * Vrai worker et vraie file, devant un faux Resend local (RESEND_BASE_URL) : cadence, bon destinataire, un seul envoi par ligne du
 * journal malgré les refus, les réponses coupées et l'arrêt brutal du worker ; demande faite pendant une panne de Redis.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, leads } from '../src/db/schema.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { optionsEnvoi } from '../src/shared/email/mailer.js';
import { closeQueues, fermerProducteur, getEmailQueue } from '../src/shared/jobs/queues.js';
import { resetDb } from './helpers.js';
import { jusqua, lancer, lancerApi, mandataireRedis, redisReserve, visiteur, type Processus } from './tools/processus.js';

type Appel = { a: number; cle: string; to: string; issue: 'ok' | 'panne' | 'cadence' | 'coupe' };
const appels: Appel[] = [];
let issue: (n: number) => Appel['issue'] = () => 'ok';
let latence = 50;
let resend: Server;
let url: string;
let file: Queue;
let worker: Processus | undefined;

beforeAll(async () => {
  url = await redisReserve(12);
  file = new Queue('emails', { connection: { url } });
  resend = createServer((req, res) => {
    let corps = '';
    req.on('data', (d: Buffer) => (corps += d.toString()));
    req.on('end', () => {
      const i = issue(appels.length);
      appels.push({ a: Date.now(), cle: String(req.headers['idempotency-key']), to: ([] as string[]).concat((JSON.parse(corps) as { to: string }).to)[0]!, issue: i });
      setTimeout(() => {
        if (i === 'coupe') return void req.socket.destroy(); // accepté, mais la réponse n'arrive jamais
        const [statut, json] = i === 'ok' ? [200, { id: `re_${appels.length}` }] : i === 'cadence' ? [429, { name: 'rate_limit_exceeded', message: 'Too many requests', statusCode: 429 }] : [500, { name: 'application_error', message: 'panne', statusCode: 500 }];
        res.writeHead(statut as number, { 'content-type': 'application/json' }).end(JSON.stringify(json));
      }, latence);
    });
  });
  await new Promise<void>((ok) => resend.listen(0, '127.0.0.1', ok));
});
afterAll(async () => {
  await file.close();
  await closeQueues();
  fermerProducteur();
  resend.closeAllConnections();
  await new Promise((ok) => resend.close(ok));
});
beforeEach(async () => {
  await resetDb();
  await file.obliterate({ force: true });
  await file.removeRateLimitKey();
  await setSetting(db, 'emails.quota', { proMode: true, dailyCap: 100_000, monthlyCap: 1_000_000, engagementDeferPct: 100, marketingDeferPct: 100, alertPct: 100 }, null as never);
  appels.length = 0;
  issue = () => 'ok';
  latence = 50;
});
afterEach(async () => {
  await worker?.arreter();
  worker = undefined;
});

const demarrer = (parSeconde: number) => (worker = lancer('src/worker.ts', { REDIS_URL: url, RESEND_API_KEY: 're_faux', RESEND_BASE_URL: `http://127.0.0.1:${(resend.address() as AddressInfo).port}`, EMAIL_RATE_PER_SECOND: String(parSeconde) }));
/** Reprises réglées pour la vraie file (cinq essais espacés). */
const reprises = getEmailQueue().opts.defaultJobOptions;
async function remplir(n: number) {
  const contenu = { subject: 'S', html: '<p>x</p>', text: 'x' };
  const lignes = await db.insert(emailDeliveries).values(Array.from({ length: n }, (_, i) => ({ template: 'lead_ack', recipients: [`compte${i}@essai.test`], subject: 'S', payload: contenu, priority: 'business' }))).returning();
  await file.addBulk(lignes.map((l) => ({ name: 'send', data: { ...contenu, to: l.recipients[0], tag: 'lead_ack', prepared: true, priority: 'business', audience: 'user', deliveryId: l.id }, opts: { ...reprises, ...optionsEnvoi('business', l.id) } })));
  return new Map(lignes.map((l) => [l.id, l.recipients[0]!]));
}
const envoyes = async () => (await db.select().from(emailDeliveries)).filter((l) => l.status === 'sent').length;
/** Chaque ligne acceptée par le fournisseur sous une seule clé, à son destinataire. */
function verifier(attendus: Map<string, string>) {
  for (const x of appels) expect(x.to, x.cle).toBe(attendus.get(x.cle));
  expect(new Set(appels.filter((x) => x.issue === 'ok').map((x) => x.cle)).size).toBe(attendus.size);
}

describe('cadence du vrai worker', () => {
  it.each([
    [2, 12, 50],
    [5, 40, 50],
    [5, 40, 900],
    [10, 60, 400],
  ])('réglage %i, %i e-mails, réponse en %i ms : moyenne tenue, un envoi par ligne, bon destinataire', async (parSeconde, n, ms) => {
    latence = ms;
    const attendus = await remplir(n);
    demarrer(parSeconde);
    await jusqua('tout envoyé', async () => (await envoyes()) === n, 90_000);
    verifier(attendus);
    expect(appels).toHaveLength(n);
    const debits = appels.map((x) => x.a);
    const duree = (debits.at(-1)! - debits[0]!) / 1000;
    const pointe = Math.max(...debits.map((d) => debits.filter((y) => y >= d && y < d + 1000).length));
    process.stdout.write(`MESURE reglage=${parSeconde} n=${n} latence=${ms} duree=${duree.toFixed(1)}s moyenne=${(n / duree).toFixed(2)}/s pointe=${pointe}/s\n`);
    expect(duree).toBeGreaterThanOrEqual(n / parSeconde - 1.2);
    expect(duree).toBeLessThan(n / parSeconde + 4);
    // Deux secondes de BullMQ peuvent se toucher (voir cadenceEmails) ; mesuré à l'arrivée chez le fournisseur
    expect(pointe).toBeLessThanOrEqual(2 * parSeconde);
  }, 120_000);
});

describe('échecs du fournisseur', () => {
  it('429, 500 et réponse coupée : tout finit envoyé, avec la même clé d’unicité à chaque essai', async () => {
    issue = (n) => (n < 12 ? (['panne', 'cadence', 'coupe'] as const)[n % 3]! : 'ok');
    const attendus = await remplir(12);
    demarrer(10);
    await jusqua('tout envoyé', async () => (await envoyes()) === 12, 130_000);
    verifier(attendus);
    const { rows } = await db.execute<{ count: number }>(sql`select count from email_usage where kind = 'day'`);
    expect(rows[0]!.count).toBe(12);
  }, 160_000);

  it('worker tué pendant les envois : rien de perdu ; ce qui repart garde sa clé', async () => {
    latence = 700;
    const attendus = await remplir(30);
    demarrer(5);
    await jusqua('envois en cours', () => appels.length >= 8, 60_000, 20);
    await worker!.arreter();
    demarrer(5);
    await jusqua('tout envoyé', async () => (await envoyes()) === 30, 120_000);
    verifier(attendus);
    process.stdout.write(`MESURE arrêt brutal : ${appels.length} appels pour 30 e-mails\n`);
    expect(appels.length).toBeLessThanOrEqual(35);
  }, 200_000);
});

describe('Redis en panne puis revenu', () => {
  it('demande enregistrée pendant la panne : ses e-mails partent au retour, une seule fois chacun', async () => {
    const dest = { enabled: true, recipients: ['a@wisal.ma', 'b@wisal.ma'] };
    await setSetting(db, 'notifications.team', { new_lead: dest, overdue_callback: dest, chat_message: dest, daily_summary: dest }, null as never);
    const mandataire = await mandataireRedis(url);
    const api = await lancerApi({ REDIS_URL: mandataire.url });
    try {
      const post = await visiteur(api.base);
      await mandataire.couper();
      const debut = Date.now();
      const r = await post('/api/leads', { rubric: 'transfer', type: 'cession_cabinet', name: 'Yasmine Alaoui', email: 'yasmine@example.ma', phone: '06 61 22 33 44', city: 'Rabat', message: 'Je souhaite céder mon cabinet.', data: {}, partnerConsent: false, source: {} });
      const duree = Date.now() - debut;
      expect(r.status).toBe(201);
      expect(duree).toBeLessThan(5000);
      process.stdout.write(`MESURE demande pendant la panne : ${duree} ms\n`);
      expect(await db.select().from(leads)).toHaveLength(1);
      expect(appels).toHaveLength(0);
      await mandataire.retablir();
      // La reprise laisse quinze minutes à une mise en file normale
      await db.execute(sql`update email_deliveries set created_at = created_at - interval '16 minutes'`);
      const q = new Queue('leads', { connection: { url } });
      demarrer(5);
      await jusqua('planifications en place', async () => (await q.getJobSchedulers(0, -1)).some((s) => s.name === 'emails-reconcile'), 60_000);
      await q.add('emails-reconcile', {});
      await q.add('emails-reconcile', {});
      await jusqua('e-mails envoyés', async () => (await envoyes()) === 3, 60_000);
      await q.close();
      expect(appels.map((x) => x.to).sort()).toEqual(['a@wisal.ma', 'b@wisal.ma', 'yasmine@example.ma']);
    } finally {
      await api.arreter();
      await mandataire.fermer();
    }
  }, 240_000);
});
