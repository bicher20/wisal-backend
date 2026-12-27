import { eq, sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { academyRegistrations, academySessions, academyCourses, documents, emailDeliveries, jobApplications, leadRoutingRules, leads, notifications, savedSearches } from '../src/db/schema.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { TACHES, traiterTache } from '../src/worker.jobs.js';
import { account, DAY, makeListing } from './annonces.helpers.js';
import { flushOutbox, resetDb, staffAgent } from './helpers.js';

/**
 * Tâches répétées jouées deux fois ensemble (tâche reprise par BullMQ pendant que la première tourne encore, deux workers à la mise en ligne),
 * puis une troisième fois : chaque client ne reçoit qu'un message par fait, et rien n'est compté deux fois.
 */
beforeEach(resetDb);

it('alerte, relance de candidature, rappel de formation, délai dépassé, rappel daté : un seul message par destinataire', { timeout: 120_000 }, async () => {
  const ventes = await staffAgent('karim@wisal.ma', 'sales');
  await db.insert(leadRoutingRules).values({ rubric: 'finance', assigneeIds: [ventes.id] });
  const recruteur = await account('recruteur@example.ma');
  const client = await account('client@example.ma', { organizationName: 'Cabinet du client' });

  await client.post('/api/alerts', { rubric: 'immo', name: 'Casablanca', filters: { city: 'Casablanca' }, frequency: 'daily' }).expect(201);
  await db.update(savedSearches).set({ lastNotifiedAt: new Date(Date.now() - 2 * DAY) });
  await makeListing(recruteur.id, { title: 'Local tout neuf' });

  const offre = await makeListing(recruteur.id, { rubric: 'career', title: 'Assistante' });
  const [cv] = await db.insert(documents).values({ contextType: 'career_application', contextId: offre.id, storageKey: 'x', filename: 'cv.pdf', mime: 'application/pdf', sizeBytes: 1, sha256: 'x', uploadedById: client.id }).returning();
  await db.insert(jobApplications).values({ listingId: offre.id, candidateId: client.id, cvDocumentId: cv!.id, createdAt: new Date(Date.now() - 10 * DAY) });

  const [cours] = await db.insert(academyCourses).values({ slug: 'cours', title: 'Cours', summary: 'Résumé', description: 'Description', theme: 'implantologie', format: 'in_person', createdById: ventes.id, status: 'published', publishedAt: new Date() } as typeof academyCourses.$inferInsert).returning();
  const [session] = await db.insert(academySessions).values({ courseId: cours!.id, startsAt: new Date(Date.now() + DAY / 2), endsAt: new Date(Date.now() + DAY), city: 'Rabat', capacity: 5, price: 0, reminder7SentAt: new Date() } as typeof academySessions.$inferInsert).returning();
  await db.insert(academyRegistrations).values({ sessionId: session!.id, courseId: cours!.id, userId: client.id, status: 'confirmed' });

  await client.post('/api/leads', { rubric: 'finance', type: 'demande_financement', city: 'Casablanca', message: 'Fauteuil', data: {} }).expect(201);
  await db.update(leads).set({ slaDueAt: new Date(Date.now() - DAY), followUpAt: new Date(Date.now() - DAY), followUpNote: 'Rappeler' });
  await flushOutbox();
  devOutbox.length = 0;
  await db.delete(notifications);
  await db.delete(emailDeliveries);

  const noms = Object.keys(TACHES).filter((t) => !/vacuum|geo|automations/.test(t));
  for (const nom of noms) await Promise.all([traiterTache(db, nom, {}), traiterTache(db, nom, {})]);
  for (const nom of noms) await traiterTache(db, nom, {});
  for (const cadence of Object.keys(TACHES).filter((t) => t.startsWith('automations'))) await Promise.all([traiterTache(db, cadence, {}), traiterTache(db, cadence, {})]);

  const personnes = [recruteur.user.email, client.user.email];
  const recus = devOutbox.filter((m) => personnes.includes(m.to)).map((m) => `${m.to} ${m.tag}`).sort();
  // Les trois messages attendus sont bien partis, et aucun deux fois
  expect(recus).toEqual(expect.arrayContaining([`${client.user.email} search_alert`, `${recruteur.user.email} career_application_reminder`, `${client.user.email} academy_reminder_d1`]));
  expect(recus).toEqual([...new Set(recus)]);
  const avis = await db.select({ u: notifications.userId, t: notifications.type, n: sql<number>`count(*)::int` }).from(notifications).groupBy(notifications.userId, notifications.type);
  expect(avis).toEqual(expect.arrayContaining([expect.objectContaining({ u: ventes.id, t: 'lead.sla' }), expect.objectContaining({ u: ventes.id, t: 'lead.follow_up' })]));
  expect(avis.filter((a) => a.n > 1)).toEqual([]);

  // Une nouvelle annonce après l'alerte : la période suivante part normalement
  await db.update(savedSearches).set({ lastNotifiedAt: new Date(Date.now() - 2 * DAY) }).where(eq(savedSearches.userId, client.id));
  devOutbox.length = 0;
  await traiterTache(db, 'search-alerts', {});
  expect(devOutbox.filter((m) => m.tag === 'search_alert')).toHaveLength(1);
});
