import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, leads, leadStages, listings, memberships, outbox, staffNotifications, users } from '../src/db/schema.js';
import { sendDailyDigest } from '../src/modules/leads/leads.jobs.js';
import { setSetting } from '../src/modules/settings/settings.service.js';
import { sendMail, setMailTransport } from '../src/shared/email/mailer.js';
import { debutDuJour } from '../src/shared/utils/businessHours.js';
import { registeredAgent, resetDb, staffAgent } from './helpers.js';
import { attendre, jusqua, lancerApi } from './tools/processus.js';

beforeEach(resetDb);
afterEach(() => setMailTransport());

/** Fait échouer toute écriture d'une table le temps d'une action. */
async function tableEnPanne(table: string, action: () => Promise<void>) {
  await db.execute(sql.raw(`create or replace function test_panne() returns trigger language plpgsql as $$ begin raise exception 'panne simulée'; end $$`));
  await db.execute(sql.raw(`create trigger test_panne before insert or update on ${table} for each row execute function test_panne()`));
  try {
    await action();
  } finally {
    await db.execute(sql.raw(`drop trigger test_panne on ${table}`));
  }
}

describe('e-mails : envoi et journal', () => {
  it('compteur en erreur après l’acceptation par le fournisseur : un seul envoi, statut « envoyé » (A09-8)', async () => {
    let appels = 0;
    setMailTransport(async () => {
      appels++;
      return { id: 'fournisseur-1' };
    });
    await tableEnPanne('email_usage', async () => {
      expect(await sendMail({ to: 'dr.salma@example.ma', subject: 'Reçu', html: '<p>Reçu</p>', text: 'Reçu', tag: 'lead_ack' })).toMatchObject({ status: 'sent' });
    });
    expect(appels).toBe(1);
    expect((await db.select().from(emailDeliveries))[0]).toMatchObject({ status: 'sent', providerId: 'fournisseur-1' });
  });

  it('journal de l’admin : filtre par dates, limite par défaut et recherche (A06-5, A07-9)', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    await db.delete(emailDeliveries);
    const jour = (d: string) => new Date(`2026-11-${d}T12:00:00Z`);
    await db.insert(emailDeliveries).values(['01', '10', '20'].map((d) => ({ template: `t${d}`, recipients: ['a@example.ma'], subject: 'S', createdAt: jour(d) })));
    const r = await admin.get('/api/admin/emails/deliveries?from=2026-11-05&to=2026-11-15');
    expect(r.status).toBe(200);
    expect(r.body.items.map((x: { template: string }) => x.template)).toEqual(['t10']);
    await db.insert(emailDeliveries).values(Array.from({ length: 40 }, () => ({ template: 'x', recipients: ['a@example.ma'], subject: 'S' })));
    const tous = await admin.get('/api/admin/emails/deliveries');
    expect(tous.body.items).toHaveLength(30);
    expect(tous.body.limit).toBe(30);
    const listes = await admin.get('/api/admin/emails/suppressions');
    expect(listes.status).toBe(200);
  });
});

describe('résumé quotidien : journée du Maroc (A06-14)', () => {
  it('une demande de 0 h 30 heure locale compte le bon jour', async () => {
    const [stage] = await db.select().from(leadStages).where(eq(leadStages.key, 'new'));
    const lead = (reference: string, createdAt: string) => ({ reference, rubric: 'immo' as const, type: 'contact_annonce', guestName: 'V', guestEmail: 'v@example.ma', data: {}, source: {}, stageId: stage!.id, slaDueAt: new Date(createdAt), createdAt: new Date(createdAt) });
    // Maroc à UTC+1 : le 10 juin local va du 9 à 23 h UTC au 10 à 23 h UTC
    await db.insert(leads).values([lead('VEILLE', '2026-06-09T22:30:00Z'), lead('MINUIT', '2026-06-09T23:05:00Z'), lead('MATIN', '2026-06-09T23:30:00Z'), lead('SOIR', '2026-06-10T22:30:00Z'), lead('LENDEMAIN', '2026-06-10T23:30:00Z')] as never);
    const dest = { enabled: true, recipients: ['equipe@wisal.ma'] };
    await setSetting(db, 'notifications.team', { new_lead: dest, overdue_callback: dest, chat_message: dest, daily_summary: dest }, null as never);
    await sendDailyDigest(db, new Date('2026-06-11T07:00:00Z'));
    const [resume] = await db.select().from(staffNotifications).where(eq(staffNotifications.category, 'daily_summary'));
    expect(resume!.payload).toMatchObject({ total: 3 });
    expect(resume!.title).toContain('10 juin 2026');
  });
});

describe('début du jour local', () => {
  it('chaque jour de 2026 commence à minuit au Maroc, changements d’heure compris', () => {
    const tz = 'Africa/Casablanca';
    const heure = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const durees = new Set<number>();
    for (let j = 0; j < 365; j++) {
      const midi = new Date(Date.UTC(2026, 0, 1 + j, 12));
      const debut = debutDuJour(midi, tz);
      expect(heure.format(debut), midi.toISOString()).toBe('00:00');
      expect(debutDuJour(new Date(midi.getTime() - 86_400_000), tz, 1)).toEqual(debut);
      durees.add((debutDuJour(midi, tz, 1).getTime() - debut.getTime()) / 3600_000);
    }
    expect([...durees].sort()).toEqual([23, 24, 25]);
  });
});

describe('droits et base : une seule transaction (A09-14)', () => {
  it('outbox en erreur : la structure de l’annonce n’est pas modifiée', async () => {
    const dr = await registeredAgent();
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const [u] = await db.select().from(users).where(eq(users.email, dr.user.email as string));
    const [m] = await db.select().from(memberships).where(eq(memberships.userId, u!.id));
    const data = { transaction: 'rent', category: 'medical_floor', title: 'Plateau médical de 120 m² idéal cabinet dentaire', description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.', city: 'Casablanca', district: 'Maârif', price: 18000, priceUnit: 'month', surfaceM2: 120, details: { floor: 2 } };
    const l = await admin.post('/api/admin/content/listings', { rubric: 'immo', ownerId: u!.id, data });
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    await db.update(listings).set({ organizationId: null }).where(eq(listings.id, l.body.id));
    const modifier = () => admin.a.patch(`/api/admin/content/listings/${l.body.id}`).set('X-CSRF-Token', admin.csrf).send({ data: { price: 18500 }, organizationId: m!.organizationId });
    await tableEnPanne('outbox', async () => {
      expect((await modifier()).status).toBe(500);
    });
    const organisation = async () => (await db.select().from(listings).where(eq(listings.id, l.body.id)))[0]!.organizationId;
    expect(await organisation()).toBeNull();
    await db.delete(outbox);
    expect((await modifier()).status).toBe(200);
    expect(await organisation()).toBe(m!.organizationId);
    expect(await db.select().from(outbox)).toHaveLength(1);
  });
});

describe('PostgreSQL coupe une connexion au repos (A09-5)', () => {
  it('le processus reste en vie et la requête suivante réussit', async () => {
    const u = new URL(process.env.DATABASE_URL!);
    u.searchParams.set('application_name', 'wisal-test-coupure');
    const api = await lancerApi({ DATABASE_URL: u.toString() });
    try {
      let coupees = 0;
      await jusqua('connexion au repos', async () => {
        coupees += (await db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'wisal-test-coupure' and state = 'idle'`)).rows.length;
        return coupees > 0;
      });
      await attendre(500);
      expect(api.sorti(), api.journal().slice(-1500)).toBeUndefined();
      expect((await fetch(`${api.base}/health`)).status).toBe(200);
    } finally {
      await api.arreter();
    }
  }, 120_000);
});
