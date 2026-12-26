import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { documents, jobApplications, savedSearches, users } from '../src/db/schema.js';
import { runAlerts } from '../src/modules/alerts/alerts.service.js';
import { runApplicationReminders } from '../src/modules/career/career.service.js';
import { devOutbox, setMailTransport } from '../src/shared/email/mailer.js';
import { logger } from '../src/shared/utils/logger.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
const alerts = () => devOutbox.filter((m) => m.tag === 'search_alert');
const ago = (days: number) => new Date(Date.now() - days * DAY);
const POLYGON = { type: 'Polygon', coordinates: [[[-7.7, 33.5], [-7.5, 33.5], [-7.5, 33.6], [-7.7, 33.6], [-7.7, 33.5]]] };

describe('alertes de recherche', () => {
  it('une alerte illisible n’empêche pas les suivantes : erreur journalisée, alerte gardée pour le prochain passage (A01-6)', async () => {
    const u = await account('dr@example.ma');
    const o = await account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });
    await makeListing(o.id);
    const [bad] = await db.insert(savedSearches).values({ userId: u.id, rubric: 'immo', name: 'Catégorie archivée', filters: { category: 'categorie-archivee' }, lastNotifiedAt: ago(2) }).returning();
    await db.insert(savedSearches).values({ userId: u.id, rubric: 'immo', name: 'Valide', filters: { city: 'Casablanca' }, lastNotifiedAt: ago(2) });
    const log = vi.spyOn(logger, 'error');
    devOutbox.length = 0;
    expect(await runAlerts(db)).toBe(1);
    expect(alerts()[0]!.subject).toContain('Valide');
    expect(log.mock.calls.some(([o]) => (o as { alertId?: string }).alertId === bad!.id)).toBe(true);
    log.mockRestore();
    const [still] = await db.select().from(savedSearches).where(eq(savedSearches.id, bad!.id));
    expect(still!.lastNotifiedAt).toEqual(bad!.lastNotifiedAt);
  });

  it('zone de carte et contour dessiné : enregistrés tels que saisis, relus, y compris les alertes déjà transformées en base', async () => {
    const u = await account('dr@example.ma');
    const o = await account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });
    const bbox = '-7.7,33.5,-7.5,33.6';
    const polygon = JSON.stringify(POLYGON);
    // Réponse perdue puis nouvel essai de la même clé d'envoi : une seule alerte
    const creer = () => u.a.post('/api/alerts').set('X-CSRF-Token', u.csrf).set('Idempotency-Key', 'essai-alerte-zone-1').send({ rubric: 'immo', name: 'Zone', filters: { bbox, maxPrice: '20000' } });
    const a = await creer();
    expect((await creer()).body.id).toBe(a.body.id);
    expect((await u.get('/api/alerts')).body.items).toHaveLength(1);
    expect(a.status).toBe(201);
    expect(a.body.filters).toEqual({ bbox, maxPrice: 20_000 });
    expect((await u.post('/api/alerts', { rubric: 'immo', name: 'Contour', filters: { polygon } })).body.filters).toEqual({ polygon });
    expect((await u.post('/api/alerts', { rubric: 'immo', name: 'Zone fausse', filters: { bbox: 'x' } })).status).toBe(400);
    await db.insert(savedSearches).values([
      { userId: u.id, rubric: 'immo', name: 'Ancienne zone', filters: { bbox: { minLng: -7.7, minLat: 33.5, maxLng: -7.5, maxLat: 33.6 } } },
      { userId: u.id, rubric: 'immo', name: 'Ancien contour', filters: { polygon: POLYGON } },
      { userId: u.id, rubric: 'immo', name: 'Ailleurs', filters: { bbox: '-6,34,-5.9,34.1' } },
    ]);
    await db.update(savedSearches).set({ lastNotifiedAt: ago(2) });
    await makeListing(o.id, { lat: 33.55, lng: -7.6, locationSource: 'pin_confirmed' });
    devOutbox.length = 0;
    expect(await runAlerts(db)).toBe(4);
    expect(alerts().map((m) => /« (.*) »/.exec(m.subject)![1]).sort()).toEqual(['Ancien contour', 'Ancienne zone', 'Contour', 'Zone']);
  });

  it('hebdomadaire en pause ou compte suspendu : aucun e-mail ; active : envoyée (A03-6)', async () => {
    const u = await account('dr@example.ma');
    const o = await account('proprio@example.ma', { accountType: 'owner', organizationName: undefined });
    await makeListing(o.id);
    const values = { userId: u.id, rubric: 'immo' as const, name: 'Hebdo', filters: {}, frequency: 'weekly' as const, lastNotifiedAt: ago(8) };
    const [a] = await db.insert(savedSearches).values({ ...values, active: false }).returning();
    expect(await runAlerts(db)).toBe(0);
    await db.update(savedSearches).set({ active: true });
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, u.id));
    expect(await runAlerts(db)).toBe(0);
    await db.update(users).set({ status: 'active' }).where(eq(users.id, u.id));
    await db.update(savedSearches).set({ lastNotifiedAt: ago(5) }).where(eq(savedSearches.id, a!.id));
    expect(await runAlerts(db)).toBe(0);
    await db.update(savedSearches).set({ lastNotifiedAt: ago(8) }).where(eq(savedSearches.id, a!.id));
    expect(await runAlerts(db)).toBe(1);
  });
});

describe('relance des recruteurs', () => {
  it('un envoi en échec n’empêche pas les suivants : erreur journalisée sans adresse, relance gardée pour le prochain passage', async () => {
    const cand = await account('candidate@example.ma', { accountType: 'candidate', organizationName: undefined });
    for (const email of ['cabinet-a@example.ma', 'cabinet-b@example.ma']) {
      const job = await makeListing((await account(email)).id, { rubric: 'career' });
      const [doc] = await db.insert(documents).values({ contextType: 'career_application', contextId: job.id, storageKey: 'x', filename: 'cv.pdf', mime: 'application/pdf', sizeBytes: 1, sha256: 'x', uploadedById: cand.id }).returning();
      await db.insert(jobApplications).values({ listingId: job.id, candidateId: cand.id, cvDocumentId: doc!.id, createdAt: ago(10) });
    }
    const log = vi.spyOn(logger, 'error');
    devOutbox.length = 0;
    let refused = false;
    setMailTransport(async (m) => {
      if (!refused) {
        refused = true;
        throw new Error('envoi refusé');
      }
      devOutbox.push(m);
      return { id: null };
    });
    try {
      expect(await runApplicationReminders(db)).toBe(1);
      const reminders = () => devOutbox.filter((m) => m.tag === 'career_application_reminder');
      expect(reminders()).toHaveLength(1);
      const failed = log.mock.calls.filter(([, m]) => m === 'Relance de candidatures non envoyée');
      expect(failed).toHaveLength(1);
      expect(JSON.stringify(failed[0]![0])).not.toContain('@example.ma');
      expect((await db.select().from(jobApplications)).filter((a) => a.reminderSentAt)).toHaveLength(1);
      // Passage suivant : seule la relance manquée part
      expect(await runApplicationReminders(db)).toBe(1);
      expect(new Set(reminders().map((m) => m.to)).size).toBe(2);
    } finally {
      setMailTransport();
      log.mockRestore();
    }
  });
});
