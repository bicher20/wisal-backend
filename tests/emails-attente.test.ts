import { Queue, Worker, type Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { automationSends, emailDeliveries, staffNotifications, supplyOrders, users } from '../src/db/schema.js';
import { anonymizeAccount } from '../src/modules/account/account.service.js';
import { updateUser } from '../src/modules/admin-content/admin-accounts.service.js';
import { resendDelivery } from '../src/modules/emails/emails.service.js';
import { reconcilierEmails } from '../src/modules/emails/emails.reprise.js';
import { apresEchecEmail, traiterEmail } from '../src/modules/emails/emails.worker.js';
import { deliverMail, devOutbox, ProviderError, repriseApresPanne, setMailTransport, type Mail } from '../src/shared/email/mailer.js';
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
const CONTENU = { subject: 'Sujet secret', html: '<p>Texte secret 482915</p>', text: 'Texte secret 482915' };
async function enFile(tag: string, o: { to?: string; delay?: number; ageMs?: number; priority?: string; texte?: string } = {}) {
  const contenu = o.texte ? { ...CONTENU, text: o.texte } : CONTENU;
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
  it('compte supprimé : ses e-mails en attente quittent la file tout de suite, sans attendre la reprise (B5)', async () => {
    await registeredAgent({ email: 'partante@example.ma' });
    const [u] = await db.select().from(users).where(eq(users.email, 'partante@example.ma'));
    // La file de l'API elle-même, pas celle réservée à ces tests
    const file = fileEmails.get();
    const attendre = async (to: string) => {
      const { id, mail } = await enFile('lead_ack', { to, delay: 24 * 3600_000 });
      await file.add('send', mail, { jobId: id, delay: 24 * 3600_000 });
      return id;
    };
    const [id, autre] = [await attendre('partante@example.ma'), await attendre('reste@example.ma')];
    try {
      await anonymizeAccount(db, u!, u!.id);
      expect([await file.getJob(id), (await file.getJob(autre))?.id]).toEqual([undefined, autre]);
      expect((await lire(id)).status).toBe('suppressed');
    } finally {
      for (const j of [id, autre]) await (await file.getJob(j))?.remove();
    }
  });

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
    const mail: Mail = { to: 'a@example.ma', ...CONTENU, tag: 'login_code' };
    expect(await deliverMail({ ...mail, creeLe: Date.now() - 11 * MIN })).toEqual({ status: 'failed' });
    expect((await deliverMail({ ...mail, creeLe: Date.now() })).status).toBe('sent');
  });
});

/** Commande Fournitures, avec ou sans compte ; son e-mail cite le code. */
async function commande(code: string, email: string, userId: string | null) {
  await db.insert(supplyOrders).values({ code, userId, firstName: 'Salma', lastName: 'I', email, phone: '0661223344', address: '12 rue des Orangers', city: 'Casablanca', subtotalCents: 1000, totalCents: 1000, paymentMethod: 'cod', sellerName: 'Wisal' });
}
const compteDe = async (email: string) => {
  await registeredAgent({ email, organizationName: `Cabinet ${email}` });
  await db.delete(emailDeliveries);
  devOutbox.length = 0;
  return (await db.select().from(users).where(eq(users.email, email)))[0]!;
};
const invite = async (email = 'sara@wisal.ma') => staffAgent(email, 'super_admin');

describe('adresse corrigée : seuls les e-mails du compte suivent (S1)', () => {
  it('visiteur à la même adresse : ses e-mails restent à la sienne', async () => {
    const boss = await invite();
    const u = await compteDe('tiers@example.ma'); // adresse saisie par erreur : elle appartient à un visiteur
    const o = { to: 'tiers@example.ma' };
    await commande('S-VISITEUR1', 'tiers@example.ma', null);
    await commande('S-COMPTE001', 'tiers@example.ma', u.id);
    const du = {
      visiteur: [await enFile('guest_lead_ack', o), await enFile('supply_order_received', { ...o, texte: 'Commande S-VISITEUR1' }), await enFile('project_quote', o), await enFile('newsletter_confirm', o), await enFile('auto_supply_review', { ...o, priority: 'engagement' }), await enFile('modele_futur', o)],
      compte: [await enFile('lead_ack', o), await enFile('supply_order_received', { ...o, texte: 'Commande S-COMPTE001' })],
    };
    await updateUser(db, u.id, { email: 'nouvelle@example.ma' }, boss.id);
    devOutbox.length = 0;
    await vider();
    const recus = (to: string) => devOutbox.filter((m) => m.to === to).length;
    expect([recus('tiers@example.ma'), recus('nouvelle@example.ma')]).toEqual([6, 2]);
    for (const x of du.visiteur) expect((await lire(x.id)).recipients).toEqual(['tiers@example.ma']);
    for (const x of du.compte) expect((await lire(x.id)).recipients).toEqual(['nouvelle@example.ma']);
  });

  it('relance automatique : suit son compte, reconnu par le journal des automatisations', async () => {
    const boss = await invite();
    const u = await compteDe('tiers@example.ma');
    const relance = await enFile('auto_supply_reorder', { to: 'tiers@example.ma', priority: 'engagement', delay: 60 * MIN });
    await db.insert(automationSends).values({ ruleKey: 'supply_reorder', subjectKey: 'x', userId: u.id, status: 'sent', emailDeliveryId: relance.id });
    await updateUser(db, u.id, { email: 'nouvelle@example.ma' }, boss.id);
    expect((await lire(relance.id)).status).toBe('suppressed');
  });
});

describe('relance annulée (S2)', () => {
  it('quitte aussi Redis, avec l’adresse et le texte, même si le compte est supprimé ensuite', async () => {
    const boss = await invite();
    const u = await compteDe('ancienne@example.ma');
    const { id } = await enFile('search_alert', { to: 'ancienne@example.ma', priority: 'engagement', delay: 20 * 24 * 60 * MIN });
    await updateUser(db, u.id, { email: 'nouvelle@example.ma' }, boss.id);
    await reconcilierEmails(db, queue);
    expect(await queue.getJob(id)).toBeUndefined();
    expect(await dansRedis()).not.toContain('ancienne@example.ma');
    expect((await lire(id)).status).toBe('suppressed');
  });
});

describe('ancienne adresse du compte dans le journal (S5)', () => {
  const envoye = async (tag: string, to: string, priority = 'business') => {
    const x = await enFile(tag, { to, priority });
    await vider();
    return x.id;
  };

  it('renvoi depuis l’admin : à l’adresse actuelle du compte, jamais au nouveau titulaire de l’ancienne', async () => {
    const boss = await invite();
    const u = await compteDe('ancienne@example.ma');
    const suivi = await envoye('lead_ack', 'ancienne@example.ma');
    const relance = await envoye('search_alert', 'ancienne@example.ma', 'engagement');
    const visiteur = await envoye('guest_lead_ack', 'ancienne@example.ma');
    await updateUser(db, u.id, { email: 'etape@example.ma' }, boss.id);
    await updateUser(db, u.id, { email: 'actuelle@example.ma' }, boss.id);
    // L'ancienne adresse est reprise par quelqu'un d'autre, qui reçoit ses propres e-mails
    await registeredAgent({ email: 'ancienne@example.ma', organizationName: 'Autre cabinet' });
    const autre = await envoye('lead_ack', 'ancienne@example.ma');
    devOutbox.length = 0;
    expect(await resendDelivery(db, suivi, boss.id)).toMatchObject({ status: 'sent' });
    expect(devOutbox.map((m) => m.to)).toEqual(['actuelle@example.ma']);
    await expect(resendDelivery(db, relance, boss.id)).rejects.toMatchObject({ code: 'ADDRESS_CHANGED' });
    await resendDelivery(db, visiteur, boss.id);
    await resendDelivery(db, autre, boss.id);
    expect(devOutbox.map((m) => m.to)).toEqual(['actuelle@example.ma', 'ancienne@example.ma', 'ancienne@example.ma']);
  });

  it('compte supprimé : ses lignes à l’ancienne et à la nouvelle adresse sont anonymisées, celles des autres gardées', async () => {
    const boss = await invite();
    const u = await compteDe('ancienne@example.ma');
    const avant = await envoye('lead_ack', 'ancienne@example.ma');
    const visiteur = await envoye('guest_lead_ack', 'ancienne@example.ma');
    await updateUser(db, u.id, { email: 'actuelle@example.ma' }, boss.id);
    const apres = await envoye('lead_ack', 'actuelle@example.ma');
    await registeredAgent({ email: 'ancienne@example.ma', organizationName: 'Autre cabinet' });
    const autre = await envoye('lead_ack', 'ancienne@example.ma');
    const [actuel] = await db.select().from(users).where(eq(users.id, u.id));
    await anonymizeAccount(db, actuel!, boss.id);
    for (const id of [avant, apres]) expect(await lire(id)).toMatchObject({ recipients: [`supprime-${u.id}@wisal.invalid`], payload: null });
    for (const id of [visiteur, autre]) expect(await lire(id)).toMatchObject({ recipients: ['ancienne@example.ma'], payload: { subject: 'Sujet secret' } });
    // Un renvoi n'atteint plus personne
    await expect(resendDelivery(db, avant, boss.id)).rejects.toMatchObject({ code: 'NOT_RESENDABLE' });
  });
});

describe('invitation non partie à temps (S6)', () => {
  it('jamais arrivée dans la file (arrêt juste après l’écriture) : l’équipe est prévenue une fois ; un code de connexion ne prévient personne (B8-3)', async () => {
    await invite();
    const u = await compteDe('client@example.ma');
    const vieux = { recipients: ['client@example.ma'], subject: 'S', audience: 'user', userId: u.id, createdAt: new Date(Date.now() - 20 * MIN) };
    await db.insert(emailDeliveries).values([{ template: 'account_invite', ...vieux }, { template: 'login_code', ...vieux }]);
    await reconcilierEmails(db, queue);
    await reconcilierEmails(db, queue);
    const alertes = (await db.select().from(staffNotifications)).filter((n) => n.title.startsWith('Invitation'));
    expect(alertes.map((a) => a.payload)).toEqual([{ userId: u.id }]);
  });

  it('client : l’équipe est prévenue une fois, et la renvoie avec un code neuf', async () => {
    const boss = await invite();
    const u = await compteDe('client@example.ma');
    await enFile('account_invite', { to: 'client@example.ma', ageMs: 3 * 3600_000 });
    await vider();
    expect(devOutbox).toHaveLength(0);
    const alertes = (await db.select().from(staffNotifications)).filter((n) => n.title.startsWith('Invitation'));
    expect(alertes).toEqual([expect.objectContaining({ category: 'moderation_queue', link: '/utilisateurs', summary: expect.stringContaining(u.lastName), payload: { userId: u.id } })]);
    await boss.post(`/api/admin/accounts/users/${u.id}/invite`, {}).expect((r) => expect(r.status).toBeLessThan(300));
    expect(devOutbox.map((m) => m.tag)).toEqual(['account_invite']);
  });

  it('équipe : même alerte, renvoi par le super administrateur seulement ; un code de connexion périmé ne prévient personne', async () => {
    const boss = await invite();
    const lina = await staffAgent('lina@wisal.ma', 'editor');
    await db.delete(emailDeliveries);
    await enFile('staff_invite', { to: 'lina@wisal.ma', ageMs: 3 * 3600_000 });
    await enFile('login_code', { to: 'lina@wisal.ma', ageMs: 3 * 3600_000 });
    devOutbox.length = 0;
    await vider();
    const alertes = (await db.select().from(staffNotifications)).filter((n) => n.title.startsWith('Invitation'));
    expect(alertes).toEqual([expect.objectContaining({ category: 'system_alert', link: '/equipe', payload: { userId: lina.id } })]);
    expect((await lina.post(`/api/admin/staff/${lina.id}/invite`)).status).toBe(403);
    expect((await boss.post(`/api/admin/staff/${lina.id}/invite`)).status).toBe(204);
    expect(devOutbox.map((m) => [m.to, m.tag])).toEqual([['lina@wisal.ma', 'staff_invite']]);
    const client = await compteDe('client@example.ma');
    expect((await boss.post(`/api/admin/staff/${client.id}/invite`)).status).toBe(404);
  });
});

describe('adresse changée par l’équipe pendant l’attente (F9)', () => {
  it('le suivi part à la nouvelle adresse ; codes et relances de l’ancienne sont annulés', async () => {
    const boss = await staffAgent('sara@wisal.ma', 'super_admin');
    await registeredAgent({ email: 'ancienne@example.ma' });
    const [u] = await db.select().from(users).where(eq(users.email, 'ancienne@example.ma'));
    const o = { to: 'ancienne@example.ma' };
    await commande('S-COMPTE001', 'ancienne@example.ma', u!.id);
    const recu = await enFile('supply_order_confirmed', { ...o, priority: 'critical', texte: 'Commande S-COMPTE001' });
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

describe('panne plus longue que les cinq essais (lot « pannes », 26/12/2026)', () => {
  /** Rend tout de suite les tâches reportées, comme si leur date était passée. */
  const avancer = async () => {
    for (const j of await queue.getDelayed()) await j.promote();
    await vider();
  };

  it('messagerie en erreur, injoignable ou muette : reporté sans compter d’essai, puis envoyé une fois ; un refus reste un échec', async () => {
    const m = await enFile('lead_ack');
    let appels = 0;
    try {
      for (const [code, statut] of [['internal_server_error', 500], ['application_error', null], ['timeout', null], ['service_unavailable', 503]] as const) {
        setMailTransport(() => (appels++, Promise.reject(new ProviderError(code, 'panne', statut))));
        await avancer();
        const l = await lire(m.id);
        expect([l.status, l.attempts, l.deferredUntil!.getTime() > Date.now()]).toEqual(['deferred', 0, true]);
      }
      expect(appels).toBe(4);
      setMailTransport();
      await avancer();
      expect([(await lire(m.id)).status, devOutbox.length]).toEqual(['sent', 1]);
      const refuse = await enFile('lead_ack');
      setMailTransport(() => Promise.reject(new ProviderError('validation_error', 'adresse refusée', 422)));
      await vider();
      expect((await lire(refuse.id)).status).toBe('failed');
      // Plus de 23 heures : la messagerie oublie la clé d'unicité, l'échec devient visible
      const vieux = await enFile('lead_ack', { ageMs: 23.5 * 3600_000 });
      setMailTransport(() => Promise.reject(new ProviderError('internal_server_error', 'panne', 500)));
      await vider();
      expect((await lire(vieux.id)).status).toBe('failed');
    } finally {
      setMailTransport();
    }
  });

  it('base coupée : reporté, puis envoyé une fois', async () => {
    const m = await enFile('lead_ack');
    const coupee = vi.spyOn(db, 'select').mockImplementation(() => {
      throw Object.assign(new Error('terminating connection'), { code: '57P01' });
    });
    try {
      await vider();
    } finally {
      coupee.mockRestore();
    }
    expect([await (await queue.getJob(m.id))!.getState(), devOutbox.length]).toEqual(['delayed', 0]);
    await avancer();
    expect([(await lire(m.id)).status, devOutbox.length]).toEqual(['sent', 1]);
  });

  it('attente : dix secondes au début, cinq minutes au plus', () => {
    const t = Date.now();
    const s = (ageMin: number) => Math.floor((repriseApresPanne(t - ageMin * MIN, t).getTime() - t) / 1000);
    expect(s(0)).toBeGreaterThanOrEqual(10);
    expect(s(0)).toBeLessThanOrEqual(15);
    expect(s(10)).toBeGreaterThanOrEqual(120);
    expect(s(600)).toBeLessThanOrEqual(305);
  });
});
