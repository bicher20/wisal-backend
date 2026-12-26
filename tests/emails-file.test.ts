import { Queue, Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries } from '../src/db/schema.js';
import { reconcilierEmails } from '../src/modules/emails/emails.reprise.js';
import { deliverMail, devOutbox, optionsEnvoi, sendMail } from '../src/shared/email/mailer.js';
import { envObjet } from '../src/config/env.schema.js';
import { cadenceEmails } from '../src/shared/jobs/queues.js';
import { resetDb } from './helpers.js';
import { jusqua, redisReserve } from './tools/processus.js';

/** File des e-mails sur un vrai Redis : ordre de passage et rapprochement avec le journal. */
let url: string;
let queue: Queue;
beforeAll(async () => {
  url = await redisReserve(13);
  queue = new Queue('emails', { connection: { url } });
});
afterAll(() => queue.close());
beforeEach(async () => {
  await resetDb();
  await queue.obliterate({ force: true });
  // `obliterate` laisse le compteur de cadence : la seconde ouverte par un test entamerait celle du suivant
  await queue.removeRateLimitKey();
});

/** Traite la file avec `traiter`, jusqu'à ce qu'elle soit vide. */
async function vider(traiter: (nom: string) => unknown) {
  const w = new Worker('emails', async (job) => traiter(String(job.data.deliveryId ?? job.data.n)), { connection: { url, maxRetriesPerRequest: null }, concurrency: 1 });
  await jusqua('file vidée', async () => Object.values(await queue.getJobCounts('waiting', 'prioritized', 'active')).every((n) => n === 0), 20_000, 50);
  await w.close();
}

describe('ordre de passage (A09-6)', () => {
  it('un code et un reçu passent avant 50 e-mails marketing déjà en attente', async () => {
    for (let i = 0; i < 50; i++) await queue.add('send', { n: `newsletter-${i}` }, optionsEnvoi('marketing'));
    await queue.add('send', { n: 'resume' }, optionsEnvoi('engagement'));
    await queue.add('send', { n: 'lead' }, optionsEnvoi('business'));
    await queue.add('send', { n: 'code' }, optionsEnvoi('critical'));
    const ordre: string[] = [];
    await vider((n) => ordre.push(n));
    expect(ordre.slice(0, 4)).toEqual(['code', 'lead', 'resume', 'newsletter-0']);
    expect(ordre).toHaveLength(53);
  });
});

describe('cadence (PERF)', () => {
  it.each([1, 5, 10])('%i par seconde : autant d’envois à la fois, le suivant seulement une seconde après le premier', async (parSeconde) => {
    await queue.addBulk(Array.from({ length: parSeconde * 2 }, (_, n) => ({ name: 'send', data: { n } })));
    const debuts: number[] = [];
    let ouvrir = () => {};
    const porte = new Promise<void>((ok) => (ouvrir = ok));
    const w = new Worker('emails', async () => { debuts.push(Date.now()); await porte; }, { connection: { url, maxRetriesPerRequest: null }, ...cadenceEmails(parSeconde) });
    try {
      // Tous les envois d'une seconde partent sans attendre la fin du premier
      await jusqua('une seconde d’envois en cours', () => debuts.length === parSeconde, 20_000, 10);
      ouvrir();
      await jusqua('tous les envois', () => debuts.length === parSeconde * 2, 20_000, 10);
      expect(debuts[parSeconde]! - debuts[0]!).toBeGreaterThanOrEqual(900);
    } finally {
      ouvrir();
      await w.close();
    }
  });

  it('réglage : 5 par défaut ou vide, de 1 à 10', () => {
    const lire = (v?: string) => envObjet.shape.EMAIL_RATE_PER_SECOND.safeParse(v);
    expect([lire(), lire(''), lire('1'), lire('10')].map((r) => r.data)).toEqual([5, 5, 1, 10]);
    for (const v of ['0', '11', '2.5', 'vite']) expect(lire(v).success, v).toBe(false);
  });
});

describe('rapprochement du journal et de la file (A09-9)', () => {
  const h = 3600_000;
  const contenu = { subject: 'S', html: '<p>x</p>', text: 'x' };
  const ligne = async (v: Partial<typeof emailDeliveries.$inferInsert>, ageMs = h) => {
    const [l] = await db.insert(emailDeliveries).values({ template: 'lead_ack', recipients: ['a@example.ma'], subject: 'S', payload: contenu, createdAt: new Date(Date.now() - ageMs), ...v }).returning();
    return l!.id;
  };
  const lire = async (id: string) => (await db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id)))[0]!;

  it('tâche perdue : remise en file une seule fois, avec son contenu et sa priorité', async () => {
    const id = await ligne({ priority: 'business' });
    expect(await reconcilierEmails(db, queue)).toEqual({ remis: 1, repares: 0, echecs: 0 });
    expect(await reconcilierEmails(db, queue)).toEqual({ remis: 0, repares: 0, echecs: 0 });
    const veille = await ligne({}, 22 * h);
    await reconcilierEmails(db, queue);
    expect(await queue.getJob(veille)).toBeTruthy();
    const job = await queue.getJob(id);
    expect(job!.data).toMatchObject({ to: 'a@example.ma', subject: 'S', deliveryId: id, prepared: true });
    expect(job!.opts.priority).toBe(2);
  });

  it('code à usage unique ou e-mail trop ancien : échec visible, jamais envoyé', async () => {
    const code = await ligne({ template: 'login_otp', payload: null });
    const vieux = await ligne({}, 25 * h); // clé d'unicité de Resend oubliée après 24 heures : un second envoi serait possible
    const recent = await ligne({}, 60_000);
    expect(await reconcilierEmails(db, queue)).toEqual({ remis: 0, repares: 0, echecs: 2 });
    expect([(await lire(code)).status, (await lire(vieux)).status, (await lire(recent)).status]).toEqual(['failed', 'failed', 'queued']);
    expect(await queue.getJobCounts('waiting', 'prioritized', 'delayed')).toEqual({ waiting: 0, prioritized: 0, delayed: 0 });
  });

  it('tâche finie mais journal non mis à jour : le vrai résultat est repris', async () => {
    const envoye = await ligne({});
    const echoue = await ligne({});
    await queue.add('send', { deliveryId: envoye }, { jobId: envoye });
    await queue.add('send', { deliveryId: echoue }, { jobId: echoue });
    await vider((id) => {
      if (id === echoue) throw new Error('adresse refusée');
      return { status: 'sent', providerId: 're_1' };
    });
    await reconcilierEmails(db, queue);
    expect(await lire(envoye)).toMatchObject({ status: 'sent', providerId: 're_1' });
    expect(await lire(echoue)).toMatchObject({ status: 'failed', lastError: 'adresse refusée' });
  });

  it('report échu dont la tâche a disparu : remis en file', async () => {
    const id = await ligne({ status: 'deferred', deferredUntil: new Date(Date.now() - h) }, 100 * h);
    await reconcilierEmails(db, queue);
    expect(await queue.getJob(id)).toBeTruthy();
  });

  it('compte supprimé pendant l’attente : la tâche restée dans la file n’écrit plus à la personne', async () => {
    const id = await ligne({ recipients: ['supprime-1@wisal.invalid'], payload: null });
    devOutbox.length = 0;
    expect(await deliverMail({ to: 'a@example.ma', subject: 'S', html: '<p>x</p>', text: 'x', tag: 'lead_ack', deliveryId: id })).toEqual({ status: 'suppressed' });
    expect(devOutbox).toHaveLength(0);
    expect((await lire(id)).status).toBe('suppressed');
  });

  it('plus de lignes qu’une page : toutes sont traitées', async () => {
    await db.insert(emailDeliveries).values(Array.from({ length: 450 }, () => ({ template: 'x', recipients: ['a@example.ma'], subject: 'S', payload: null, createdAt: new Date(Date.now() - h) })));
    expect((await reconcilierEmails(db, queue)).echecs).toBe(450);
  });
});

describe('envoi unique par destinataire d’une tâche reprise (A09-11)', () => {
  it('même clé : un seul e-mail et une seule ligne ; autre clé : un autre e-mail', async () => {
    const mail = { to: 'inscrit@example.ma', subject: 'Rappel', html: '<p>x</p>', text: 'x', tag: 'academy_reminder' };
    devOutbox.length = 0;
    await Promise.all([sendMail({ ...mail, cle: 'rappel:j7:s1:u1' }), sendMail({ ...mail, cle: 'rappel:j7:s1:u1' })]);
    await sendMail({ ...mail, cle: 'rappel:j7:s1:u1' });
    await sendMail({ ...mail, cle: 'rappel:j1:s1:u1' });
    expect(devOutbox).toHaveLength(2);
    expect(await db.select().from(emailDeliveries)).toHaveLength(2);
  });
});
