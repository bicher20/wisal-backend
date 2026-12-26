import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, type DbOrTx } from '../src/db/client.js';
import { academyCourses, academyRegistrations, emailDeliveries, leads, listings, memberships, notifications, organizations, payments, proProfiles, users } from '../src/db/schema.js';
import { anonymizeAccount } from '../src/modules/account/account.service.js';
import { updateListingByStaff } from '../src/modules/admin-content/admin-content.service.js';
import { touchPending } from '../src/modules/organizations/organizations.identity.js';
import { expireAbandonedPayments } from '../src/modules/payments/payments.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { account, makeListing } from './annonces.helpers.js';
import { flushOutbox, joinOrg, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { during } from './simultane.js';

/** Défauts nés de la réunion des lots du 26/12/2026, trouvés par une relecture indépendante : chacun échouait avant correction. */
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table payment_events, payments restart identity cascade`);
});
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const code = (e: unknown): string | undefined => { for (let x = e as { code?: string; cause?: unknown } | undefined; x; x = x.cause as never) if (x.code) return x.code; return undefined; };

async function inscriptionPayee() {
  const org = await registeredAgent({ email: 'contact@implanto-academy.ma', accountType: 'training_org', organizationName: 'Implanto Academy' });
  await flushOutbox();
  const orgId = (await org.get('/api/academy/manage/organizations')).body.items[0].id as string;
  const c = await org.post('/api/academy/manage/courses', { title: 'Chirurgie guidée en implantologie', summary: 'Planifier et poser des implants avec un guide chirurgical, du scanner à la pose.', description: 'Une journée pratique pour maîtriser la chirurgie guidée : planification numérique, conception du guide, protocole opératoire et cas cliniques.', objectives: ['Planifier un cas simple'], theme: 'implantologie', audiences: ['dentist'], format: 'in_person', durationHours: 7, organizationId: orgId });
  const s = await org.post(`/api/academy/manage/courses/${c.body.id}/sessions`, { startsAt: inDays(10), endsAt: inDays(10.3), city: 'Casablanca', venue: 'Hôtel', capacity: 3, price: 1500 });
  await db.update(academyCourses).set({ status: 'published', publishedAt: new Date() }).where(eq(academyCourses.id, c.body.id));
  const dr = await registeredAgent({ email: 'dr.participant@example.ma', organizationName: 'Cabinet P' });
  await flushOutbox();
  const r = await dr.post(`/api/academy/sessions/${s.body.id}/register`, { message: 'Bonjour' });
  expect(r.status).toBe(201);
  await db.update(payments).set({ status: 'paid', paidAt: new Date(Date.now() - 20 * 60_000), providerTransId: 'T1' }).where(eq(payments.reference, r.body.payment.reference));
  await db.update(academyRegistrations).set({ status: 'confirmed', paidOnline: true, paymentDueAt: null }).where(eq(academyRegistrations.id, r.body.id));
  await db.execute(sql`delete from email_deliveries`);
  devOutbox.length = 0;
  return r.body.id as string;
}

describe('Academy : arrêt au milieu des suites', () => {
  it('demande et inscription liées dans la même transaction : la reprise ne crée jamais une seconde demande', async () => {
    const id = await inscriptionPayee();
    await db.delete(notifications);
    // Écriture du lien refusée par la base : ni demande, ni avis à l'organisme
    await db.execute(sql`create function essai_refus() returns trigger language plpgsql as $$ begin raise exception 'arrêt simulé'; end $$`);
    await db.execute(sql`create trigger essai_refus before update of lead_id on academy_registrations for each row execute function essai_refus()`);
    try {
      await expireAbandonedPayments(db);
      expect(await db.select().from(leads).where(eq(leads.type, 'inscription_formation'))).toHaveLength(0);
    } finally {
      await db.execute(sql`drop trigger essai_refus on academy_registrations`);
      await db.execute(sql`drop function essai_refus()`);
    }
    for (let i = 0; i < 3; i++) await expireAbandonedPayments(db);
    const demandes = await db.select().from(leads).where(eq(leads.type, 'inscription_formation'));
    expect(demandes).toHaveLength(1);
    expect((await db.select().from(academyRegistrations).where(eq(academyRegistrations.id, id)))[0]!.leadId).toBe(demandes[0]!.id);
    expect((await db.select().from(notifications)).filter((n) => n.type === 'academy.registration')).toHaveLength(1);
    expect(devOutbox.filter((m) => m.tag === 'academy_registration')).toHaveLength(1);
    expect(devOutbox.filter((m) => m.tag === 'academy_organizer_registration')).toHaveLength(1);
  });
  it('arrêt après la demande, avant les e-mails : participant et organisme prévenus une fois', async () => {
    await inscriptionPayee();
    await expireAbandonedPayments(db);
    await db.execute(sql`delete from email_deliveries`);
    devOutbox.length = 0;
    for (let i = 0; i < 2; i++) await expireAbandonedPayments(db);
    for (const tag of ['academy_registration', 'academy_organizer_registration']) expect(devOutbox.filter((m) => m.tag === tag), tag).toHaveLength(1);
    expect(await db.select().from(leads).where(eq(leads.type, 'inscription_formation'))).toHaveLength(1);
  });
});

describe('Academy : mise en ligne et liste d’attente', () => {
  it('payée et annoncée par la version précédente (e-mails sans clé) : rien n’est renvoyé', async () => {
    await inscriptionPayee();
    await expireAbandonedPayments(db);
    await db.execute(sql`update email_deliveries set id = gen_random_uuid()`);
    devOutbox.length = 0;
    await expireAbandonedPayments(db);
    expect(devOutbox).toHaveLength(0);
  });

  it('place obtenue depuis la liste d’attente puis payée : la demande suit, l’organisme est prévenu une fois, aucune seconde demande', async () => {
    await inscriptionPayee();
    await expireAbandonedPayments(db);
    // État d'avant le paiement : demande créée à l'entrée en liste d'attente, sans e-mail de confirmation
    await db.execute(sql`update leads set data = data || '{"registrationStatus":"waitlisted","paidOnline":false}'::jsonb`);
    await db.execute(sql`delete from email_deliveries`);
    await db.delete(notifications);
    for (let i = 0; i < 2; i++) await expireAbandonedPayments(db);
    const demandes = await db.select().from(leads).where(eq(leads.type, 'inscription_formation'));
    expect(demandes).toHaveLength(1);
    expect(demandes[0]!.data).toMatchObject({ registrationStatus: 'confirmed', paidOnline: true });
    expect((await db.select().from(notifications)).filter((n) => n.type === 'academy.registration')).toHaveLength(1);
  });
});

describe('Départ, file en retard', () => {
  it('la personne partie ne supprime pas l’annonce reprise par la structure', async () => {
    const amal = await account('amal@example.ma');
    const karim = await account('karim@example.ma', { organizationName: 'Ancien' });
    await db.delete(memberships).where(eq(memberships.userId, karim.id));
    const orgId = (await amal.get('/api/auth/me')).body.organizations[0].id as string;
    await joinOrg(orgId, 'karim@example.ma', 'admin');
    const r = await karim.post('/api/career/my-jobs', { organizationId: orgId, transaction: 'cdi', category: 'dental_assistant', title: 'Assistante dentaire confirmée', description: 'Cabinet moderne à Maârif recherche une assistante dentaire : accueil, aide au fauteuil, stérilisation, gestion des rendez-vous.', city: 'Casablanca', price: 5000, details: { experienceLevel: 'experienced', schedule: 'full_time' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await flushOutbox();
    await amal.send('delete', `/api/account/organizations/${orgId}/members/${karim.id}`).expect(204);
    // La file n'a encore rien transmis à OpenFGA
    expect((await db.select().from(listings).where(eq(listings.id, r.body.id)))[0]!.ownerId).toBe(amal.id);
    const modif = (await karim.send('patch', `/api/career/my-jobs/${r.body.id}`, { price: 1 })).status;
    const suppr = (await karim.send('delete', `/api/career/my-jobs/${r.body.id}`)).status;
    const reste = (await db.select().from(listings).where(eq(listings.id, r.body.id))).length;
    expect({ modif, suppr, reste }).toEqual({ modif: 403, suppr: 403, reste: 1 });
  });
});

describe('Ordre des verrous', () => {
  it('équipe qui rattache une annonce (annonce puis adhésion) contre suppression du compte', async () => {
    const amal = await account('amal@example.ma');
    const karim = await account('karim@example.ma', { organizationName: 'Ancien' });
    await db.delete(memberships).where(eq(memberships.userId, karim.id));
    const orgId = (await amal.get('/api/auth/me')).body.organizations[0].id as string;
    await joinOrg(orgId, 'karim@example.ma', 'admin');
    const l = await makeListing(karim.id);
    const [u] = await db.select().from(users).where(eq(users.id, karim.id));
    const [e] = await db.select().from(users).where(eq(users.email, 'amal@example.ma'));
    const enAttente = async (n: number) => {
      for (let i = 0; i < 200; i++) {
        const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        if (rows[0]!.n >= n) return;
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    // Une troisième transaction tient l'annonce : l'équipe attend, puis la suppression, dans cet ordre
    let equipe: Promise<string | undefined> | undefined;
    let suppression: Promise<string | undefined> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(listings).where(eq(listings.id, l.id)).for('update');
      equipe = updateListingByStaff(db, l.id, {}, orgId, e!.id).then(() => 'ok', code);
      await enAttente(1);
      suppression = anonymizeAccount(db, u!, karim.id).then(() => 'ok', code);
      await enAttente(2);
    });
    expect([await equipe, await suppression]).toEqual(['ok', 'ok']);
  });

  it('deux comptes sans structure commune, qui se sont écrit, supprimés au même instant', async () => {
    const vus: unknown[] = [];
    for (let i = 0; i < 12; i++) {
      const a = await account(`aicha${i}@example.ma`, { firstName: 'Aicha', lastName: `Benali${'x'.repeat(i + 1)}` });
      const b = await account(`brahim${i}@example.ma`, { firstName: 'Brahim', lastName: `Tazi${'y'.repeat(i + 1)}` });
      const [ua] = await db.select().from(users).where(eq(users.id, a.id));
      const [ub] = await db.select().from(users).where(eq(users.id, b.id));
      const mail = (to: typeof ua, de: typeof ua) => ({ template: 'career_application_new', recipients: [to!.email], subject: 'Candidature', status: 'sent' as const, userId: to!.id, payload: { subject: 'Candidature', html: `<p>${de!.firstName} ${de!.lastName}</p>`, text: `${de!.firstName} ${de!.lastName}` } });
      await db.insert(emailDeliveries).values([mail(ua, ub), mail(ub, ua)]);
      vus.push(...(await Promise.all([anonymizeAccount(db, ua!, a.id).then(() => 'ok', code), anonymizeAccount(db, ub!, b.id).then(() => 'ok', code)])));
    }
    expect(vus).not.toContain('40P01');
  }, 120_000);
});

describe('Ordre des verrous, structure et fiche', () => {
  it('structure renommée par l’équipe (structure puis fiche) contre suppression du compte de son seul membre (fiche puis structure)', async () => {
    const z = await account('agence@example.ma', { accountType: 'agency', organizationName: 'Atelier Zellige' });
    const orgId = (await z.get('/api/auth/me')).body.organizations[0].id as string;
    await db.update(organizations).set({ verificationStatus: 'pending' }).where(eq(organizations.id, orgId));
    await db.insert(proProfiles).values({ organizationId: orgId, slug: 'atelier-zellige', headline: 'Atelier', rubrics: ['design'], status: 'published' } as never);
    const [u] = await db.select().from(users).where(eq(users.id, z.id));
    let suppression: Promise<string | undefined> | undefined;
    const equipe = await db.transaction(async (tx) => {
      await tx.select().from(organizations).where(eq(organizations.id, orgId)).for('update');
      suppression = anonymizeAccount(db, u!, z.id).then(() => 'ok', code);
      for (let i = 0; i < 200; i++) {
        const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        if (rows[0]!.n) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await touchPending(tx, 'organizationId', orgId);
    }).then(() => 'ok', (e: unknown) => code(e) ?? String(e));
    expect([equipe, await suppression]).not.toContain('40P01');
  });
});

describe('Compte supprimé pendant un geste de l’équipe', () => {
  const effacer = (id: string) => (tx: DbOrTx) => tx.update(users).set({ email: `supprime-${id}@wisal.invalid`, firstName: 'Compte', lastName: 'supprimé', phone: '', status: 'disabled', deletionRequestedAt: new Date() }).where(eq(users.id, id));
  it('fiche enregistrée : les données effacées ne reviennent pas', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const z = await account('zoubida@example.ma');
    const r = await during(effacer(z.id), () => mod.a.patch(`/api/admin/accounts/users/${z.id}`).set('X-CSRF-Token', mod.csrf).send({ email: 'zoubida@example.ma', firstName: 'Zoubida', lastName: 'Marqueur', phone: '06 12 99 88 77' }).then((x) => x));
    const [u] = await db.select().from(users).where(eq(users.id, z.id));
    expect({ status: r.status, email: u!.email, nom: u!.lastName }).toEqual({ status: 409, email: `supprime-${z.id}@wisal.invalid`, nom: 'supprimé' });
  });
  it('réactivation : le compte supprimé reste désactivé', async () => {
    const mod = await staffAgent('nadia@wisal.ma', 'moderator');
    const z = await account('zoubida@example.ma');
    const r = await during(effacer(z.id), () => mod.post(`/api/admin/accounts/users/${z.id}/status`, { status: 'active' }));
    const [u] = await db.select().from(users).where(eq(users.id, z.id));
    expect({ code: r.status, status: u!.status }).toEqual({ code: 409, status: 'disabled' });
  });
});
