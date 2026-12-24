import { Queue, Worker, type Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, users } from '../src/db/schema.js';
import { updateUser } from '../src/modules/admin-content/admin-accounts.service.js';
import { reconcilierEmails } from '../src/modules/emails/emails.reprise.js';
import { apresEchecEmail, traiterEmail } from '../src/modules/emails/emails.worker.js';
import { deliverMail, devOutbox, setMailTransport, type Mail } from '../src/shared/email/mailer.js';
import { fileEmails } from '../src/shared/jobs/queues.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';
import { jusqua, redisReserve } from './tools/processus.js';

/** E-mails en attente ou finis : ce que la file garde, et ce qui ne doit plus partir (controles/B3.md, F7 à F9). */
const MIN = 60_000;
let url: string;
let queue: Queue<Mail>;
beforeAll(async () => {
  url = await redisReserve(13);
  queue = new Queue('emails', { connection: { url } });
});
afterAll(() => queue.close());
beforeEach(async () => {
  await resetDb();
  await queue.obliterate({ force: true });
  devOutbox.length = 0;
});

const lire = async (id: string) => (await db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id)))[0]!;
const contenu = { subject: 'Sujet secret', html: '<p>Texte secret 482915</p>', text: 'Texte secret 482915' };
async function enFile(tag: string, o: { to?: string; delay?: number; ageMs?: number; priority?: string } = {}) {
  const to = o.to ?? 'salma@example.ma';
  const [l] = await db.insert(emailDeliveries).values({ template: tag, recipients: [to], subject: 'S', priority: o.priority ?? 'business', audience: 'user', payload: contenu, createdAt: new Date(Date.now() - (o.ageMs ?? 0)), ...(o.delay ? { status: 'deferred', deferredUntil: new Date(Date.now() + o.delay) } : {}) }).returning();
  const mail: Mail = { to, ...contenu, tag, deliveryId: l!.id };
  await queue.add('send', mail, { jobId: l!.id, attempts: 1, ...(o.delay ? { delay: o.delay } : {}) });
  return { id: l!.id, mail };
}
async function vider() {
  const w = new Worker<Mail>('emails', traiterEmail, { connection: { url, maxRetriesPerRequest: null } });
  const echecs: Promise<void>[] = [];
  w.on('failed', (job) => void (job && echecs.push(apresEchecEmail(job as Job<Mail>))));
  await jusqua('file vidée', async () => Object.values(await queue.getJobCounts('waiting', 'prioritized', 'active')).every((n) => n === 0), 20_000, 50);
  await w.close();
  await Promise.all(echecs);
}
const dansRedis = async () => JSON.stringify((await queue.getJobs(['completed', 'failed', 'waiting', 'delayed', 'prioritized'])).map((j) => j.data));

describe('contenu gardé dans Redis (F7)', () => {
  it('effacé dès l’envoi, et après un échec définitif', async () => {
    const envoye = await enFile('lead_ack');
    await vider();
    setMailTransport(() => Promise.reject(new Error('adresse refusée')));
    let refuse: Awaited<ReturnType<typeof enFile>>;
    try {
      refuse = await enFile('lead_ack', { to: 'refus@example.ma' });
      await vider();
    } finally {
      setMailTransport();
    }
    expect([await (await queue.getJob(envoye.id))!.getState(), await (await queue.getJob(refuse.id))!.getState()]).toEqual(['completed', 'failed']);
    expect(devOutbox[0]!.text).toContain('secret');
    const reste = await dansRedis();
    for (const mot of ['salma@example.ma', 'refus@example.ma', 'secret', '482915']) expect(reste).not.toContain(mot);
    // Le renvoi depuis l'admin vient du journal, pas de la file
    expect((await lire(refuse.id)).payload).toMatchObject({ subject: 'Sujet secret' });
  });

  it('tâches finies : 24 heures au plus', async () => {
    const { defaultJobOptions: o } = fileEmails.get() as unknown as { defaultJobOptions: Record<string, { age?: number }> };
    for (const k of ['removeOnComplete', 'removeOnFail']) expect(o[k]?.age).toBeLessThanOrEqual(24 * 3600);
    await fileEmails.fermer();
  });

  it('compte supprimé : la tâche reportée est retirée de la file, sans attendre sa date', async () => {
    const { id } = await enFile('search_alert', { delay: 20 * 24 * 60 * MIN });
    const autre = await enFile('search_alert', { to: 'autre@example.ma', delay: 20 * 24 * 60 * MIN });
    await db.update(emailDeliveries).set({ recipients: ['supprime-1@wisal.invalid'], payload: null }).where(eq(emailDeliveries.id, id));
    await reconcilierEmails(db, queue);
    expect(await queue.getJob(id)).toBeUndefined();
    expect(await dansRedis()).not.toContain('salma@example.ma');
    expect((await lire(id)).status).toBe('suppressed');
    expect(await queue.getJob(autre.id)).toBeTruthy();
  });
});

describe('code périmé (F8)', () => {
  it.each(['login_code', 'login_otp', 'verify_email', 'reset_password', 'staff_invite', 'account_invite'])('%s : jamais envoyé après sa validité', async (tag) => {
    const vieux = await enFile(tag, { ageMs: 3 * 3600_000 });
    const juste = await enFile(tag, { ageMs: 10 * MIN });
    const recent = await enFile(tag, { to: 'recent@example.ma', ageMs: MIN });
    await vider();
    expect(devOutbox.map((m) => m.to)).toEqual(['recent@example.ma']);
    expect((await lire(vieux.id)).lastError).toContain('périmé');
    expect([(await lire(vieux.id)).status, (await lire(juste.id)).status, (await lire(recent.id)).status]).toEqual(['failed', 'failed', 'sent']);
  });

  it('sans ligne au journal : la date portée par l’e-mail suffit', async () => {
    const mail: Mail = { to: 'a@example.ma', ...contenu, tag: 'login_code' };
    expect(await deliverMail({ ...mail, creeLe: Date.now() - 11 * MIN })).toEqual({ status: 'failed' });
    expect((await deliverMail({ ...mail, creeLe: Date.now() })).status).toBe('sent');
  });
});

describe('adresse changée par l’équipe pendant l’attente (F9)', () => {
  it('le suivi part à la nouvelle adresse ; codes et relances de l’ancienne sont annulés', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await registeredAgent({ email: 'ancienne@example.ma' });
    const [u] = await db.select().from(users).where(eq(users.email, 'ancienne@example.ma'));
    const o = { to: 'ancienne@example.ma' };
    const recu = await enFile('supply_order_confirmed', { ...o, priority: 'critical' });
    const suivi = await enFile('lead_ack', { ...o, delay: 60 * MIN });
    const code = await enFile('login_code', { ...o, priority: 'critical' });
    const relance = await enFile('search_alert', { ...o, priority: 'engagement', delay: 60 * MIN });
    const lettre = await enFile('newsletter_issue', { ...o, priority: 'marketing', delay: 60 * MIN });
    const tiers = await enFile('lead_ack', { to: 'tiers@example.ma' });
    devOutbox.length = 0;
    await updateUser(db, u!.id, { email: 'nouvelle@example.ma' }, boss.id);
    // L'ancienne adresse reçoit seulement l'avertissement du changement
    expect(devOutbox.map((m) => [m.to, m.tag])).toEqual([['ancienne@example.ma', 'account_email_changed']]);
    devOutbox.length = 0;
    await (await queue.getJob(suivi.id))!.promote();
    await (await queue.getJob(relance.id))!.promote();
    await vider();
    expect(devOutbox.map((m) => `${m.tag} ${m.to}`).sort()).toEqual(['lead_ack nouvelle@example.ma', 'lead_ack tiers@example.ma', 'supply_order_confirmed nouvelle@example.ma']);
    const etats = await Promise.all([recu, suivi, code, relance, lettre, tiers].map(async (x) => (await lire(x.id)).status));
    expect(etats).toEqual(['sent', 'sent', 'suppressed', 'suppressed', 'deferred', 'sent']);
    // La newsletter suit l'inscription, faite avec l'ancienne adresse : elle n'est pas transférée
    expect((await lire(lettre.id)).recipients).toEqual(['ancienne@example.ma']);
    expect((await lire(code.id)).payload).toBeNull();
  });
});
