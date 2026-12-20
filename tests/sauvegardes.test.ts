/**
 * #65 / #66 (agent SAUVEGARDES) : durée de la corbeille réglable, rétention réglable du journal d'audit en ajout seul,
 * VACUUM (ANALYZE) planifié.
 */
import { rm } from 'node:fs/promises';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { auditLogs, contentTrash } from '../src/db/schema.js';
import { purgeExpiredTrash } from '../src/modules/admin-content/admin-content.service.js';
import { purgeExpiredAudit, vacuumAnalyze } from '../src/modules/maintenance/maintenance.service.js';
import { getSetting, setSetting } from '../src/modules/settings/settings.service.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';
import { seedVocabulary } from './vocab.js';

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table content_trash restart identity cascade`);
});
afterAll(() => rm('./storage-test', { recursive: true, force: true }));

const DAY = 86400_000;
type Ag = Awaited<ReturnType<typeof staffAgent>>;
const put = (ag: Ag, url: string, body: object) => ag.a.put(url).set('X-CSRF-Token', ag.csrf).send(body);
const del = (ag: Ag, url: string, body: object = {}) => ag.a.delete(url).set('X-CSRF-Token', ag.csrf).send(body);

async function draftListing(mod: Ag) {
  await seedVocabulary();
  const practitioner = await registeredAgent();
  const me = await practitioner.get('/api/auth/me');
  const created = await mod.post('/api/admin/content/listings', {
    rubric: 'immo',
    ownerId: me.body.user?.id ?? me.body.id,
    data: {
      transaction: 'rent',
      category: 'medical_floor',
      title: 'Plateau médical de 120 m² idéal cabinet dentaire',
      description: 'Plateau lumineux au 2e étage avec ascenseur, arrivées d’eau prévues pour trois fauteuils, proche tramway.',
      city: 'Casablanca',
      district: 'Maârif',
      price: 18000,
      priceUnit: 'month',
      surfaceM2: 120,
      details: { floor: 2, elevator: true },
    },
  });
  expect(created.status).toBe(201);
  return created.body.id as string;
}

describe('Corbeille : durée réglable (#66)', () => {
  it('30 jours par défaut ; réglage par le super admin (borné 7–365) ; utilisé à la mise à la corbeille, dans le journal et les textes', async () => {
    expect(await getSetting(db, 'trash.retentionDays')).toBe(30);
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    const mod = await staffAgent('mod@wisal.ma', 'moderator');

    // Lecture pour les textes de l'admin : toute personne de l'équipe qui gère des contenus ; refusée aux clients
    expect((await mod.get('/api/admin/content/trash/retention')).body).toEqual({ days: 30 });
    const customer = await registeredAgent({ email: 'client@example.ma' });
    expect((await customer.get('/api/admin/content/trash/retention')).status).toBe(403);
    expect((await (await agent()).get('/api/admin/content/trash/retention')).status).toBe(401);

    // Réglage : super admin seulement, valeurs bornées
    expect((await put(mod, '/api/admin/settings/trash.retentionDays', { value: 10 })).status).toBe(403);
    expect((await put(admin, '/api/admin/settings/trash.retentionDays', { value: 3 })).status).toBe(400);
    expect((await put(admin, '/api/admin/settings/trash.retentionDays', { value: 400 })).status).toBe(400);
    expect((await put(admin, '/api/admin/settings/trash.retentionDays', { value: 10 })).body).toEqual({ key: 'trash.retentionDays', value: 10 });
    const schema = (await admin.get('/api/admin/settings/schema')).body.items.find((i: { key: string }) => i.key === 'trash.retentionDays');
    expect(schema).toMatchObject({ default: 30, schema: { minimum: 7, maximum: 365 } });

    // Mise à la corbeille : date d'effacement = maintenant + 10 jours ; journal et liste portent la valeur
    const id = await draftListing(mod);
    await del(mod, `/api/admin/content/listings/${id}`, { reason: 'Doublon' }).expect(200);
    const [t] = await db.select().from(contentTrash).where(eq(contentTrash.targetId, id));
    expect(Math.round((t!.purgeAfter.getTime() - Date.now()) / DAY)).toBe(10);
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'listing.trashed'), eq(auditLogs.targetId, id)));
    expect((log!.meta as { purgeInDays: number }).purgeInDays).toBe(10);
    const list = await mod.get('/api/admin/content/trash');
    expect(list.body.retentionDays).toBe(10);
    expect((await mod.get('/api/admin/content/trash/retention')).body).toEqual({ days: 10 });

    // Changer le réglage ne raccourcit pas un élément déjà dans la corbeille (pas d'effacement surprise)
    await setSetting(db, 'trash.retentionDays', 7, admin.id);
    expect(await purgeExpiredTrash(db, new Date(Date.now() + 8 * DAY))).toMatchObject({ purged: 0 });
    expect(await db.select().from(contentTrash)).toHaveLength(1);
    // … et il est effacé à sa date
    expect(await purgeExpiredTrash(db, new Date(Date.now() + 11 * DAY))).toMatchObject({ purged: 1 });
    expect(await db.select().from(contentTrash)).toHaveLength(0);
  });
});

describe('Journal d’audit : ajout seul et rétention réglable (#65)', () => {
  const ancien = (moisAvant: number, action = 'test.ancien') =>
    db.execute(sql`insert into audit_logs (action, created_at) values (${action}, now() - make_interval(months => ${moisAvant}))`);

  it('modification et suppression refusées par la base (hors purge) ; l’ajout reste possible', async () => {
    await ancien(1, 'test.verrou');
    await expect(db.execute(sql`update audit_logs set action = 'falsifie' where action = 'test.verrou'`)).rejects.toThrow();
    await expect(db.execute(sql`delete from audit_logs where action = 'test.verrou'`)).rejects.toThrow();
    // Même en transaction, sans l'annonce de purge
    await expect(db.transaction((tx) => tx.execute(sql`delete from audit_logs`))).rejects.toThrow();
    // L'annonce de purge n'autorise pas la modification
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('wisal.audit_purge', 'on', true)`);
        await tx.execute(sql`update audit_logs set action = 'falsifie'`);
      }),
    ).rejects.toThrow();
    // L'annonce est locale à la transaction : elle ne fuit pas sur la connexion suivante
    await db.transaction((tx) => tx.execute(sql`select set_config('wisal.audit_purge', 'on', true)`));
    await expect(db.execute(sql`delete from audit_logs`)).rejects.toThrow();
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'test.verrou'))).toHaveLength(1);
  });

  it('5 ans par défaut : seules les lignes plus anciennes sont purgées, et la purge est tracée', async () => {
    expect(await getSetting(db, 'audit.retentionMonths')).toBe(60);
    await ancien(61);
    await ancien(70);
    await ancien(59, 'test.recent');
    await ancien(1, 'test.recent');
    const r = await purgeExpiredAudit(db);
    expect(r.deleted).toBe(2);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'test.ancien'))).toHaveLength(0);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'test.recent'))).toHaveLength(2);
    const [trace] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'audit.purged'));
    expect(trace!.meta).toMatchObject({ deleted: 2 });
    // Rien à purger : pas de ligne de trace supplémentaire
    expect((await purgeExpiredAudit(db)).deleted).toBe(0);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'audit.purged'))).toHaveLength(1);
  });

  it('durée réglable par le super admin (12 à 120 mois), appliquée à la purge suivante', async () => {
    const admin = await staffAgent('sara@wisal.ma', 'super_admin');
    expect((await put(admin, '/api/admin/settings/audit.retentionMonths', { value: 6 })).status).toBe(400);
    expect((await put(admin, '/api/admin/settings/audit.retentionMonths', { value: 121 })).status).toBe(400);
    expect((await put(admin, '/api/admin/settings/audit.retentionMonths', { value: 24 })).status).toBe(200);
    await ancien(30);
    await ancien(20, 'test.recent');
    expect((await purgeExpiredAudit(db)).deleted).toBe(1);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'test.recent'))).toHaveLength(1);
    // Le changement de réglage lui-même est journalisé (et n'a pas été purgé)
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'settings.updated'), eq(auditLogs.targetId, 'audit.retentionMonths')))).toHaveLength(1);
  });

  it('purge par lots : plus de 5 000 lignes anciennes supprimées en une passe', async () => {
    await db.execute(sql`insert into audit_logs (action, created_at) select 'test.ancien', now() - interval '6 years' from generate_series(1, 5200)`);
    expect((await purgeExpiredAudit(db)).deleted).toBe(5200);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'test.ancien'))).toHaveLength(0);
  });
});

describe('Maintenance de la base (#65)', () => {
  it('VACUUM (ANALYZE) s’exécute hors transaction et met à jour les statistiques', async () => {
    await db.execute(sql`insert into audit_logs (action) select 'test.vacuum' from generate_series(1, 50)`);
    const r = await vacuumAnalyze(db);
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
    const [st] = (await db.execute<{ last: string | null }>(sql`select coalesce(last_analyze, last_autoanalyze)::text as last from pg_stat_user_tables where relname = 'audit_logs'`)).rows;
    expect(st!.last).not.toBeNull();
  });
});
