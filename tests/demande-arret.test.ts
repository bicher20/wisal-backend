import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { emailDeliveries, leads, staffNotifications } from '../src/db/schema.js';
import { createLead } from '../src/modules/leads/leads.service.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { resetDb } from './helpers.js';

/** API tuée ou base coupée juste après l'enregistrement d'une demande (lot « pannes », 26/12/2026) : ni accusé ni alerte, pour toujours. */
beforeEach(() => resetDb());
afterEach(() => void vi.restoreAllMocks());
const visiteur = { name: 'Yasmine Alaoui', email: 'yasmine@example.ma', phone: '+212661223344' };
const demande = { rubric: 'transfer', type: 'cession_cabinet', message: 'Je souhaite céder mon cabinet.', data: {}, source: {}, partnerConsent: false } as Parameters<typeof createLead>[2];

it('arrêt entre la validation et les suites : accusé au journal, prêt à être repris, et demande dans les notifications de l’équipe', async () => {
  const vraie = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementationOnce(async (...a) => {
    await vraie(...a);
    throw new Error('arrêt simulé');
  });
  await expect(createLead(db, visiteur, demande)).rejects.toThrow('arrêt simulé');
  expect(await db.$count(leads)).toBe(1);
  expect(await db.select({ a: emailDeliveries.recipients, statut: emailDeliveries.status, contenu: emailDeliveries.payload }).from(emailDeliveries).where(eq(emailDeliveries.template, 'guest_lead_ack'))).toEqual([{ a: ['yasmine@example.ma'], statut: 'queued', contenu: expect.objectContaining({ subject: expect.any(String) }) }]);
  expect(await db.$count(staffNotifications, eq(staffNotifications.category, 'new_lead'))).toBe(1);
  expect(devOutbox).toEqual([]);
});

it('sans arrêt : un accusé, une notification', async () => {
  await createLead(db, visiteur, demande);
  expect(devOutbox.filter((m) => m.tag === 'guest_lead_ack').map((m) => m.to)).toEqual(['yasmine@example.ma']);
  expect((await db.select().from(emailDeliveries).where(eq(emailDeliveries.template, 'guest_lead_ack'))).map((l) => l.status)).toEqual(['sent']);
  expect(await db.$count(staffNotifications, eq(staffNotifications.category, 'new_lead'))).toBe(1);
});
